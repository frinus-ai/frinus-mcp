/**
 * Tests for the skill template catalog tools (skill_template_list / _install).
 *
 * Run with: npm test  (node --import tsx --test)
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { dispatchTool } from "../src/tools/handlers.js";
import type { ToolHandlerDeps, ToolResult } from "../src/types/index.js";

const TEMPLATES = [
  { id: "11111111-1111-1111-1111-111111111111", slug: "exportar-conhecimento-entre-contas", name: "Exportar conhecimento", category: "conhecimento", description: "Gera pacote de transferência", is_public: true },
  { id: "22222222-2222-2222-2222-222222222222", slug: "importar-conhecimento-entre-contas", name: "Importar conhecimento", category: "conhecimento", description: "Importa pacote", is_public: true },
  { id: "33333333-3333-3333-3333-333333333333", slug: "roteirizar-video-curto", name: "Roteirizar vídeo", category: "video", description: "Roteiro", is_public: true },
];

function deps(opts: { installed?: string[]; onInstall?: (id: string, slug?: string) => void; onAssign?: (a: string, s: string, p?: string) => void } = {}): ToolHandlerDeps {
  return {
    cpClient: {
      async listSkillTemplates() { return { items: TEMPLATES, total: TEMPLATES.length }; },
      async installSkillTemplate(id: string, slug?: string) {
        opts.onInstall?.(id, slug);
        const t = TEMPLATES.find((x) => x.id === id)!;
        return { skill_id: "skill-new", slug: slug ?? t.slug, template_id: id };
      },
    },
    memoryClient: {
      async listSkills() { return (opts.installed ?? []).map((slug) => ({ slug })); },
      async assignSkill(agentId: string, skillId: string, perm?: string) {
        opts.onAssign?.(agentId, skillId, perm);
        return { agent_id: agentId, skill_name: "x", permission: perm ?? "execute" };
      },
    },
    agentClient: {},
    capture: {},
    resolvedUserId: null,
    resolvedUserEmail: null,
    cpUrl: "http://cp",
  } as unknown as ToolHandlerDeps;
}

const textOf = (r: ToolResult) => r.content.map((c) => c.text).join("\n");

test("skill_template_list groups by category and marks installed", async () => {
  const res = await dispatchTool("skill_template_list", {}, deps({ installed: ["roteirizar-video-curto"] }));
  const out = textOf(res);
  assert.match(out, /Found 3 skill templates/);
  assert.match(out, /## conhecimento/);
  assert.match(out, /## video/);
  assert.match(out, /`roteirizar-video-curto`\) ✓ instalada/);
  assert.doesNotMatch(out, /`exportar-conhecimento-entre-contas`\) ✓/);
});

test("skill_template_list filters by query", async () => {
  const out = textOf(await dispatchTool("skill_template_list", { query: "CONHECIMENTO" }, deps()));
  assert.match(out, /Found 2 skill templates/);
  assert.doesNotMatch(out, /roteirizar/);
});

test("skill_template_install resolves slug and assigns when asked", async () => {
  let installed: string | null = null;
  let assigned: string[] = [];
  const res = await dispatchTool(
    "skill_template_install",
    { template: "exportar-conhecimento-entre-contas", assign_to_agent_id: "agent-1" },
    deps({ onInstall: (id) => { installed = id; }, onAssign: (a, s) => { assigned = [a, s]; } }),
  );
  assert.equal(installed, TEMPLATES[0].id);
  assert.deepEqual(assigned, ["agent-1", "skill-new"]);
  assert.match(textOf(res), /Atribuída ao agente agent-1/);
});

test("skill_template_install without assign warns it is not in any catalog", async () => {
  const res = await dispatchTool("skill_template_install", { template: TEMPLATES[1].id }, deps());
  assert.match(textOf(res), /não está atribuída/);
});

test("skill_template_install with unknown slug errors", async () => {
  const res = await dispatchTool("skill_template_install", { template: "nao-existe" }, deps());
  assert.equal(res.isError, true);
  assert.match(textOf(res), /não encontrado/);
});
