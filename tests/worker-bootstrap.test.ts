/**
 * Tests for agent_bootstrap mode="worker": the reduced, token-minimal
 * bootstrap for a delegated helper (Modo Projeto nativo). It must:
 *  - forward { task_id, mode } to the Agent Service;
 *  - render a COMPACT contract (org, user, task universe, role) + the task
 *    brief + the return-format convention;
 *  - OMIT the heavy sections (long system prompt dump under "## System Prompt",
 *    recent memories, skills catalogue, delegate digest, tree);
 *  - skip the org notifications + delegated-sleep polls entirely;
 *  - still arm the session + reorient cadence (shared with full mode).
 *
 * Driven through `dispatchTool` with fake clients — no network.
 */
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

process.env.FRINUS_NOTIFICATIONS = "off";
process.env.FRINUS_SLEEP_WORK = "off";

import { dispatchTool } from "../src/tools/handlers.js";
import { __resetBootState, getSessionId, getReorientConfig } from "../src/tools/boot-state.js";
import type { ToolHandlerDeps } from "../src/types/index.js";

const AGENT_ID = "11111111-1111-1111-1111-111111111111";
const TASK_ID = "99999999-9999-9999-9999-999999999999";

function makeWorkerPayload(overrides: Record<string, unknown> = {}) {
  return {
    identity: {
      id: AGENT_ID,
      name: "Backend Node.js Specialist",
      specialization: "NestJS / TypeScript",
      org_id: "22222222-2222-2222-2222-222222222222",
      org_name: "RDX Security",
      universe_id: "33333333-3333-3333-3333-333333333333",
    },
    persona_version: "abc123",
    config: { reorient_every_n: 10, reorient_on_context_pct: 70 },
    // In worker mode the backend's system_prompt is the SHORT role contract.
    system_prompt: "Papel: executor. Implemente o card com TypeScript strict.",
    task: {
      id: TASK_ID,
      universe_id: "44444444-4444-4444-4444-444444444444",
      input_data: {
        brief: "Adicionar o parâmetro universe_id ao task_create do MCP.",
        papel: "executor",
        external_ref: "LEG-60",
      },
    },
    ...overrides,
  };
}

function makeDeps(payload: Record<string, unknown>): { deps: ToolHandlerDeps; calls: any[] } {
  const calls: any[] = [];
  const deps = {
    agentClient: {
      bootstrapAgent: async (id: string, opts?: any) => {
        calls.push({ id, opts });
        return payload;
      },
    },
    memoryClient: {
      startSession: async (_data: any) => ({ session_id: "worker-session-1" }),
      // Must NOT be called in worker mode; throw if it is.
      getSleepWorkPending: async () => {
        throw new Error("sleep-work poll must be skipped in worker mode");
      },
    },
    cpClient: {
      getNotificationInbox: async () => {
        throw new Error("notifications poll must be skipped in worker mode");
      },
    },
    capture: { sessionId: "auto" },
    resolvedUserEmail: "renato.diniz@rdxsec.com.br",
    resolvedUserId: "user-uuid-9",
    cpUrl: "http://cp.test",
  } as unknown as ToolHandlerDeps;
  return { deps, calls };
}

beforeEach(() => __resetBootState());

test("worker mode forwards { task_id, mode } to the Agent Service", async () => {
  const { deps, calls } = makeDeps(makeWorkerPayload());
  await dispatchTool("agent_bootstrap", { agent_id: AGENT_ID, task_id: TASK_ID, mode: "worker" }, deps);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].id, AGENT_ID);
  assert.equal(calls[0].opts.mode, "worker");
  assert.equal(calls[0].opts.task_id, TASK_ID);
});

test("worker mode renders a compact contract with brief, papel, task_id and return format", async () => {
  const { deps } = makeDeps(makeWorkerPayload());
  const res = await dispatchTool("agent_bootstrap", { agent_id: AGENT_ID, task_id: TASK_ID, mode: "worker" }, deps);
  assert.ok(!res.isError, "worker bootstrap must not error");
  const text = res.content[0].text;

  assert.match(text, /Agent Bootstrap \(worker\)/, "worker header present");
  assert.match(text, /Contrato de Boot \(worker/, "worker contract present");
  assert.match(text, /RDX Security/, "org name present");
  assert.match(text, /grave memórias SOMENTE nesta org/i, "org write-scope warning present");
  assert.match(text, /Papel neste card: executor/, "papel surfaced");
  // Task universe wins over the agent's own universe for memory anchoring.
  assert.match(text, /44444444-4444-4444-4444-444444444444/, "task universe present");
  assert.match(text, new RegExp(TASK_ID), "task_id present");
  assert.match(text, /LEG-60/, "external_ref present");
  assert.match(text, /universe_id ao task_create/, "brief body present");
  assert.match(text, /<task_brief>/, "brief delimited as data");
  // Return-format convention.
  assert.match(text, /STATUS:/, "return format STATUS present");
  assert.match(text, /PENDÊNCIAS:/, "return format PENDENCIAS present");
  assert.match(text, /task_update\(status="running"\)/, "status flow documented");
});

test("worker mode OMITS the heavy full-bootstrap sections", async () => {
  const { deps } = makeDeps(
    makeWorkerPayload({
      runtime: {
        recent_memories: [{ id: "m1", content: "não deve aparecer", type: "semantic" }],
        skills: [{ name: "deploy-prod", slug: "deploy-prod", description: "runbook" }],
        delegate_digest: { count: 3, summary: "3 especialistas" },
        hierarchy_map: ["Universo > Conceito"],
      },
    }),
  );
  const res = await dispatchTool("agent_bootstrap", { agent_id: AGENT_ID, task_id: TASK_ID, mode: "worker" }, deps);
  const text = res.content[0].text;

  assert.doesNotMatch(text, /## System Prompt/, "no long system-prompt dump heading");
  assert.doesNotMatch(text, /## Runtime Context/, "no runtime context section");
  assert.doesNotMatch(text, /### Skills/, "no skills catalogue");
  assert.doesNotMatch(text, /### Recent Memories/, "no recent memories");
  assert.doesNotMatch(text, /### Delegate Targets/, "no delegate digest");
  assert.doesNotMatch(text, /### Árvore/, "no hierarchy map");
  assert.doesNotMatch(text, /não deve aparecer/, "recent memory content absent");
});

test("worker mode still arms session and reorient cadence", async () => {
  const { deps } = makeDeps(makeWorkerPayload());
  await dispatchTool("agent_bootstrap", { agent_id: AGENT_ID, task_id: TASK_ID, mode: "worker" }, deps);
  assert.equal(getSessionId(), "worker-session-1", "session armed in worker mode");
  assert.equal(getReorientConfig().reorientEveryN, 10, "reorient cadence armed");
});

test("full mode (no mode arg) is unaffected and does NOT send a worker body", async () => {
  const { deps, calls } = makeDeps(
    makeWorkerPayload({
      runtime: { working_memory: [], recent_memories: [], skills: [] },
    }),
  );
  const res = await dispatchTool("agent_bootstrap", { agent_id: AGENT_ID }, deps);
  const text = res.content[0].text;
  assert.doesNotMatch(text, /\(worker\)/, "full header, not worker");
  assert.match(text, /## System Prompt/, "full mode keeps the system prompt section");
  // No task_id and no explicit mode -> client called without a body payload.
  assert.equal(calls[0].opts.mode, "full");
  assert.equal(calls[0].opts.task_id, undefined);
});

test("worker rendering is honored when the server echoes mode even if the arg said full", async () => {
  const { deps } = makeDeps(makeWorkerPayload({ mode: "worker" }));
  const res = await dispatchTool("agent_bootstrap", { agent_id: AGENT_ID, task_id: TASK_ID }, deps);
  assert.match(res.content[0].text, /Agent Bootstrap \(worker\)/, "server echo triggers worker render");
});
