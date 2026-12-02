/**
 * Tests for the organization-member tools (member_invite / member_list).
 *
 * Covered:
 *   - universe name resolution (case-insensitive / trimmed)
 *   - unknown universe name → error listing not-found + available
 *   - warning when no universe is granted
 *   - mapping of each HTTP error (403, 409, 422, 429)
 *   - token / invite_url NEVER leak into the output, even if the CP returns them
 *   - member_list renders universes by name
 *
 * Run with: npm test  (node --import tsx --test)
 */
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";

import { dispatchTool } from "../src/tools/handlers.js";
import {
  setResolvedTenantOrgId,
} from "../src/client/memory-client.js";
import type {
  CpClientInterface,
  ToolHandlerDeps,
  ToolResult,
} from "../src/types/index.js";

const ORG = "org-abc";

// A fixed universe catalogue the stub returns from listUniverses.
const UNIVERSES = [
  { id: "u-sec", name: "Segurança", slug: "seguranca" },
  { id: "u-ops", name: "Operações", slug: "operacoes" },
];

/** Build an axios-like error with a response status + detail. */
function httpError(status: number, detail?: unknown): any {
  const err: any = new Error(`Request failed with status code ${status}`);
  err.response = { status, data: detail === undefined ? {} : { detail } };
  return err;
}

interface CpStubOpts {
  universes?: any;
  onInvite?: (orgId: string, data: any) => void;
  inviteResult?: any;
  inviteThrows?: unknown;
  members?: any;
  onListMembers?: (orgId: string, opts: any) => void;
}

function cpStub(opts: CpStubOpts): CpClientInterface {
  return {
    async listUniverses(_orgId: string): Promise<any> {
      return opts.universes ?? UNIVERSES;
    },
    async inviteMember(orgId: string, data: any): Promise<any> {
      opts.onInvite?.(orgId, data);
      if (opts.inviteThrows) throw opts.inviteThrows;
      return opts.inviteResult ?? {
        token: null,
        invite_url: null,
        email: data.email,
        role: data.role,
        universe_ids: data.universe_ids,
        expires_in_seconds: 43200,
        email_sent: true,
      };
    },
    async listMembers(orgId: string, o: any): Promise<any> {
      opts.onListMembers?.(orgId, o);
      return opts.members ?? { items: [], total: 0 };
    },
  } as unknown as CpClientInterface;
}

function deps(cpClient: CpClientInterface): ToolHandlerDeps {
  return {
    cpClient,
    memoryClient: {},
    agentClient: {},
    capture: {},
    resolvedUserId: null,
    resolvedUserEmail: null,
    cpUrl: "http://cp",
  } as unknown as ToolHandlerDeps;
}

function textOf(result: ToolResult): string {
  return result.content.map((c) => c.text).join("\n");
}

beforeEach(() => {
  setResolvedTenantOrgId(ORG);
});
afterEach(() => {
  setResolvedTenantOrgId(null);
});

// ---------------------------------------------------------------------------
// member_invite — happy path & universe resolution
// ---------------------------------------------------------------------------

test("member_invite resolves universe names case-insensitively and trimmed", async () => {
  let sent: any = null;
  const cp = cpStub({ onInvite: (_o, d) => { sent = d; } });
  const res = await dispatchTool(
    "member_invite",
    { email: "jane@example.com", role: "trainer", universe_names: ["  segurança ", "OPERAÇÕES"] },
    deps(cp),
  );
  assert.equal(res.isError, undefined);
  // The resolved IDs are what the CP receives.
  assert.deepEqual(sent.universe_ids, ["u-sec", "u-ops"]);
  assert.equal(sent.role, "trainer");
  assert.equal(sent.email, "jane@example.com");
  const text = textOf(res);
  assert.match(text, /Segurança/);
  assert.match(text, /Operações/);
  assert.match(text, /E-mail enviado: sim/);
  assert.match(text, /Validade: 12 horas/);
});

test("member_invite rejects unknown universe name listing not-found + available", async () => {
  let invited = false;
  const cp = cpStub({ onInvite: () => { invited = true; } });
  const res = await dispatchTool(
    "member_invite",
    { email: "jane@example.com", role: "consumer", universe_names: ["Marketing", "Segurança"] },
    deps(cp),
  );
  assert.equal(res.isError, true);
  assert.equal(invited, false, "no invite must be sent when a name is unknown");
  const text = textOf(res);
  assert.match(text, /não encontrado/i);
  assert.match(text, /Marketing/);
  // available list shown
  assert.match(text, /Segurança/);
  assert.match(text, /Operações/);
});

test("member_invite with no universe still invites but warns about zero memories", async () => {
  let sent: any = null;
  const cp = cpStub({
    onInvite: (_o, d) => { sent = d; },
    inviteResult: {
      token: null, invite_url: null, email: "x@y.com", role: "consumer",
      universe_ids: [], expires_in_seconds: 43200, email_sent: true,
    },
  });
  const res = await dispatchTool(
    "member_invite",
    { email: "x@y.com", role: "consumer" },
    deps(cp),
  );
  assert.equal(res.isError, undefined);
  assert.deepEqual(sent.universe_ids, []);
  const text = textOf(res);
  assert.match(text, /zero memórias/i);
  assert.match(text, /Universos concedidos: nenhum/);
});

test("member_invite accepts advanced universe_ids and maps them to names", async () => {
  let sent: any = null;
  const cp = cpStub({ onInvite: (_o, d) => { sent = d; } });
  const res = await dispatchTool(
    "member_invite",
    { email: "jane@example.com", role: "trainer", universe_ids: ["u-ops"] },
    deps(cp),
  );
  assert.equal(res.isError, undefined);
  assert.deepEqual(sent.universe_ids, ["u-ops"]);
  assert.match(textOf(res), /Operações/);
});

test("member_invite requires a valid role", async () => {
  const cp = cpStub({});
  const missing = await dispatchTool("member_invite", { email: "a@b.com" }, deps(cp));
  assert.equal(missing.isError, true);
  assert.match(textOf(missing), /role/i);

  const bad = await dispatchTool("member_invite", { email: "a@b.com", role: "owner" }, deps(cp));
  assert.equal(bad.isError, true);
  assert.match(textOf(bad), /trainer/);
});

// ---------------------------------------------------------------------------
// member_invite — SECURITY: token / invite_url must never appear
// ---------------------------------------------------------------------------

test("member_invite NEVER echoes token/invite_url even if the CP returns them", async () => {
  const SECRET_TOKEN = "super-secret-bearer-token-xyz";
  const SECRET_URL = "https://frinus.rdxsec.com.br/invite/accept?token=" + SECRET_TOKEN;
  const cp = cpStub({
    inviteResult: {
      token: SECRET_TOKEN,
      invite_url: SECRET_URL,
      email: "jane@example.com",
      role: "trainer",
      universe_ids: ["u-sec"],
      expires_in_seconds: 43200,
      email_sent: false,
    },
  });
  const res = await dispatchTool(
    "member_invite",
    { email: "jane@example.com", role: "trainer", universe_names: ["Segurança"] },
    deps(cp),
  );
  const text = textOf(res);
  assert.doesNotMatch(text, new RegExp(SECRET_TOKEN), "token must not leak");
  assert.doesNotMatch(text, /invite\/accept\?token=/, "invite_url must not leak");
  // email_sent:false must guide the user to the Members screen
  assert.match(text, /E-mail enviado: não/);
  assert.match(text, /Membros/);
});

// ---------------------------------------------------------------------------
// member_invite — HTTP error mapping (PT-BR)
// ---------------------------------------------------------------------------

test("member_invite maps 403 to an owner-only message", async () => {
  const cp = cpStub({ inviteThrows: httpError(403, "forbidden") });
  const res = await dispatchTool(
    "member_invite",
    { email: "a@b.com", role: "trainer", universe_names: ["Segurança"] },
    deps(cp),
  );
  assert.equal(res.isError, true);
  assert.match(textOf(res), /403/);
  assert.match(textOf(res), /owner/i);
});

test("member_invite maps 409 to already-a-member", async () => {
  const cp = cpStub({ inviteThrows: httpError(409, "User is already a member") });
  const res = await dispatchTool(
    "member_invite",
    { email: "a@b.com", role: "trainer" },
    deps(cp),
  );
  assert.equal(res.isError, true);
  assert.match(textOf(res), /já é membro/i);
  assert.match(textOf(res), /409/);
});

test("member_invite maps 422 to invalid universe with detail", async () => {
  const cp = cpStub({ inviteThrows: httpError(422, "Invalid universe id: u-x") });
  const res = await dispatchTool(
    "member_invite",
    { email: "a@b.com", role: "trainer", universe_ids: ["u-sec"] },
    deps(cp),
  );
  assert.equal(res.isError, true);
  const text = textOf(res);
  assert.match(text, /422/);
  assert.match(text, /dados inválidos \(e-mail, papel ou universo\)/i);
  assert.match(text, /u-x/);
});

test("member_invite maps 429 to invite rate-limit", async () => {
  const cp = cpStub({ inviteThrows: httpError(429) });
  const res = await dispatchTool(
    "member_invite",
    { email: "a@b.com", role: "trainer" },
    deps(cp),
  );
  assert.equal(res.isError, true);
  const text = textOf(res);
  assert.match(text, /429/);
  assert.match(text, /3 convites/);
});

test("member_invite errors cleanly without org context", async () => {
  setResolvedTenantOrgId(null);
  const cp = cpStub({});
  const res = await dispatchTool("member_invite", { email: "a@b.com", role: "trainer" }, deps(cp));
  assert.equal(res.isError, true);
  assert.match(textOf(res), /organiza/i);
});

// ---------------------------------------------------------------------------
// member_list
// ---------------------------------------------------------------------------

test("member_list renders members with universes by name", async () => {
  const cp = cpStub({
    members: {
      items: [
        {
          id: "m1", name: "Jane Doe", email: "jane@example.com",
          role: "trainer", status: "active", universe_ids: ["u-sec", "u-ops"],
        },
        {
          id: "m2", name: "John Roe", email: "john@example.com",
          role: "consumer", status: "active", universe_ids: [],
        },
      ],
      total: 2,
    },
  });
  const res = await dispatchTool("member_list", {}, deps(cp));
  assert.equal(res.isError, undefined);
  const text = textOf(res);
  assert.match(text, /Jane Doe/);
  assert.match(text, /jane@example.com/);
  assert.match(text, /Segurança/);
  assert.match(text, /Operações/);
  assert.match(text, /John Roe/);
  assert.match(text, /Universos: nenhum/);
  assert.match(text, /2 de 2/);
});

test("member_list forwards limit/offset to the CP", async () => {
  let seen: any = null;
  const cp = cpStub({ onListMembers: (_o, o) => { seen = o; }, members: { items: [], total: 0 } });
  const res = await dispatchTool("member_list", { limit: 10, offset: 5 }, deps(cp));
  assert.deepEqual(seen, { limit: 10, offset: 5 });
  assert.match(textOf(res), /Nenhum membro/i);
});
