/**
 * Regression test for the `(id: undefined)` bug in agent_reorient.
 *
 * The Memory Engine's reorient payload (_memory_brief) sends `type` (not
 * `memory_type`) and currently NO `id` at all, so the old renderer printed a
 * literal "(id: undefined)" and a constant "[memory]" label for every Relevant
 * Memory / Recent High-Importance entry. The fix: accept both type keys and
 * only print the id when the server actually sends one.
 */
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

process.env.FRINUS_NOTIFICATIONS = "off";

import { dispatchTool } from "../src/tools/handlers.js";
import { __resetBootState } from "../src/tools/boot-state.js";
import type { ToolHandlerDeps } from "../src/types/index.js";

const AGENT_ID = "11111111-1111-1111-1111-111111111111";

function makeDeps(payload: Record<string, unknown>): ToolHandlerDeps {
  return {
    memoryClient: { reorientAgent: async () => payload },
  } as unknown as ToolHandlerDeps;
}

beforeEach(() => __resetBootState());

test("id-less memories (current backend shape) never render '(id: undefined)'", async () => {
  const deps = makeDeps({
    identity: { id: AGENT_ID, name: "FRINUS" },
    relevant_memories: [{ type: "semantic", content: "Decisão: Modo Projeto nativo." }],
    recent_high_importance: [{ type: "episodic", importance: 0.9, content: "Córtex v0.2.11 publicada." }],
  });
  const res = await dispatchTool("agent_reorient", { agent_id: AGENT_ID }, deps);
  assert.ok(!res.isError);
  const text = res.content[0].text;

  assert.doesNotMatch(text, /id: undefined/, "no literal undefined id");
  // Real type label taken from `type`, not the constant "[memory]".
  assert.match(text, /\[semantic\]/, "relevant memory type label");
  assert.match(text, /\[episodic\]/, "recent high-importance type label");
  assert.doesNotMatch(text, /\[memory\]/, "no constant [memory] label");
  assert.match(text, /importance: 0\.90/, "importance surfaced");
});

test("id is rendered when the backend does send one", async () => {
  const deps = makeDeps({
    identity: { id: AGENT_ID, name: "FRINUS" },
    relevant_memories: [{ id: "mem-abc", type: "semantic", content: "Fato." }],
    recent_high_importance: [{ id: "mem-xyz", memory_type: "semantic", importance: 0.85, content: "Outro." }],
  });
  const res = await dispatchTool("agent_reorient", { agent_id: AGENT_ID }, deps);
  const text = res.content[0].text;
  assert.match(text, /\(id: mem-abc\)/, "relevant memory id surfaced");
  assert.match(text, /\(id: mem-xyz\)/, "recent high-importance id surfaced");
});
