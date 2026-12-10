import { test } from "node:test";
import assert from "node:assert/strict";
import { TOOLS } from "../src/tools/definitions.js";
import { codeModeKind, codeModeTools, hybridDirectNames } from "../src/codemode/tools.js";
import { searchCatalog } from "../src/codemode/catalog.js";
import { executeCode } from "../src/codemode/executor.js";
import { DATA_TOOLS, isReadTool } from "../src/codemode/data.js";

const names = (tools: { name: string }[]) => tools.map((t) => t.name);

test("codeModeKind reads FRINUS_MCP_CODE_MODE", () => {
  const prev = process.env.FRINUS_MCP_CODE_MODE;
  try {
    process.env.FRINUS_MCP_CODE_MODE = "hybrid";
    assert.equal(codeModeKind(), "hybrid");
    process.env.FRINUS_MCP_CODE_MODE = "1";
    assert.equal(codeModeKind(), "code");
    process.env.FRINUS_MCP_CODE_MODE = "";
    assert.equal(codeModeKind(), "off");
  } finally {
    process.env.FRINUS_MCP_CODE_MODE = prev;
  }
});

test("hybrid ListTools = direct tools + frinus_search/frinus_execute with routing guide", () => {
  const tools = codeModeTools(TOOLS, "hybrid");
  const n = names(tools);
  for (const d of ["memory_search", "search_with_attention", "universe_list", "training_stats", "task_get", "agent_bootstrap"]) {
    assert.ok(n.includes(d), `missing direct ${d}`);
  }
  assert.ok(n.includes("frinus_search") && n.includes("frinus_execute"));
  assert.ok(!n.includes("task_list"), "task_list is batch-only in hybrid");
  const exec = tools.find((t) => t.name === "frinus_execute")!;
  assert.match(exec.description!, /1 to 3 simple lookups/);
  assert.match(exec.description!, /frinus\.data/);
  // classic code mode keeps only the boot tools direct
  assert.deepEqual(names(codeModeTools(TOOLS, "code")).sort(), ["agent_bootstrap", "agent_reorient", "frinus_execute", "frinus_search"]);
});

test("FRINUS_MCP_HYBRID_DIRECT overrides the direct set but keeps the boot contract", () => {
  const prev = process.env.FRINUS_MCP_HYBRID_DIRECT;
  try {
    process.env.FRINUS_MCP_HYBRID_DIRECT = "memory_search";
    const s = hybridDirectNames();
    assert.ok(s.has("memory_search") && s.has("agent_bootstrap") && !s.has("universe_list"));
  } finally {
    if (prev === undefined) delete process.env.FRINUS_MCP_HYBRID_DIRECT;
    else process.env.FRINUS_MCP_HYBRID_DIRECT = prev;
  }
});

test("frinus_search lists the structured frinus.data signature with its fields", () => {
  const out = searchCatalog(TOOLS, "task list");
  assert.match(out, /frinus\.data\.task_list/);
  assert.match(out, /created_at/);
  assert.match(out, /assigned_agent_id/);
});

test("read tools get the high ceiling, writes do not", () => {
  assert.ok(isReadTool("task_list") && isReadTool("memory_search") && isReadTool("training_gaps"));
  assert.ok(!isReadTool("memory_store") && !isReadTool("task_update") && !isReadTool("memory_delete"));
});

test("frinus.data.* returns raw JSON inside the sandbox; text tools still return text", async () => {
  const known = new Set(["task_list", "memory_search"]);
  const { result, stats } = await executeCode(
    `async () => {
      const r = await frinus.data.task_list({ all: true });
      const txt = await frinus.memory_search({ query_text: "x" });
      return { total: r.total, first: r.tasks[0].created_at, txtType: typeof txt };
    }`,
    {
      knownTools: known,
      callTool: async () => ({ content: [{ type: "text", text: "Found memories" }] }),
      callData: async (name) => {
        assert.equal(name, "task_list");
        return { total: 1, tasks: [{ id: "t1", created_at: "2026-01-01T00:00:00Z" }] };
      },
    },
  );
  assert.equal(result.isError, false, result.content[0].text);
  const v = JSON.parse(result.content[0].text.split("\n\n[code mode")[0]);
  assert.deepEqual(v, { total: 1, first: "2026-01-01T00:00:00Z", txtType: "string" });
  assert.deepEqual(stats.calls.map((c) => c.name), ["data.task_list", "memory_search"]);
});

test("frinus.data respects the allowlist and unknown structured tools", async () => {
  const { result } = await executeCode(
    `async () => {
      const out = [];
      try { await frinus.data.task_list({}); } catch (e) { out.push(String(e.message)); }
      try { await frinus.data.memory_store({}); } catch (e) { out.push(String(e.message)); }
      return out;
    }`,
    {
      knownTools: new Set(["memory_store"]),
      callTool: async () => ({ content: [{ type: "text", text: "" }] }),
      callData: async () => { throw new Error("should not be called"); },
    },
  );
  const text = result.content[0].text;
  assert.match(text, /non-callable tool in code mode: task_list/);
  assert.match(text, /frinus\.data\.memory_store does not exist/);
});

test("read ceiling allows more than 50 calls per run", async () => {
  const { result, stats } = await executeCode(
    `async () => { for (let i = 0; i < 120; i++) await frinus.data.task_get({ task_id: String(i) }); return "ok"; }`,
    {
      knownTools: new Set(["task_get"]),
      callTool: async () => ({ content: [{ type: "text", text: "" }] }),
      callData: async (_n, a) => ({ id: a.task_id }),
    },
  );
  assert.equal(result.isError, false, result.content[0].text);
  assert.equal(stats.calls.length, 120);
});

test("DATA_TOOLS covers the 8 structured tools", () => {
  assert.deepEqual(Object.keys(DATA_TOOLS).sort(), [
    "agent_list", "concept_list", "memory_search", "search_with_attention",
    "task_get", "task_list", "training_recent", "universe_list",
  ]);
});
