import { test } from "node:test";
import assert from "node:assert/strict";
import { codeModeKind } from "../src/codemode/tools.js";
import { executeCode, MAX_CONCURRENT_CALLS } from "../src/codemode/executor.js";
import { DATA_TOOLS, TASK_LIST_ALL_MAX, TASK_LIST_PAGE_PAUSE_MS } from "../src/codemode/data.js";

function withEnv(v: string, fn: () => void) {
  const prev = process.env.FRINUS_MCP_CODE_MODE;
  try {
    process.env.FRINUS_MCP_CODE_MODE = v;
    fn();
  } finally {
    if (prev === undefined) delete process.env.FRINUS_MCP_CODE_MODE;
    else process.env.FRINUS_MCP_CODE_MODE = prev;
  }
}

test("code mode turns itself off on Node < 22 (traditional mode, warning on stderr)", () => {
  const writes: string[] = [];
  const orig = process.stderr.write.bind(process.stderr);
  (process.stderr as any).write = (c: any) => { writes.push(String(c)); return true; };
  try {
    withEnv("hybrid", () => {
      assert.equal(codeModeKind("20.18.0"), "off");
      assert.equal(codeModeKind("18.19.1"), "off");
      assert.equal(codeModeKind("22.0.0"), "hybrid");
      assert.equal(codeModeKind("24.1.0"), "hybrid");
    });
    withEnv("1", () => assert.equal(codeModeKind("20.0.0"), "off"));
    withEnv("", () => assert.equal(codeModeKind("18.0.0"), "off"));
  } finally {
    (process.stderr as any).write = orig;
  }
  assert.ok(writes.some((w) => w.includes("[CodeMode] Node <22: code mode desativado")), writes.join("|"));
});

test("executor keeps at most 4 frinus.* calls in flight per run", async () => {
  assert.equal(MAX_CONCURRENT_CALLS, 4);
  let inFlight = 0;
  let peak = 0;
  const { result, stats } = await executeCode(
    `async () => {
      const ids = Array.from({ length: 20 }, (_, i) => String(i));
      const rows = await Promise.all(ids.map((id) => frinus.data.task_get({ task_id: id })));
      return rows.map((r) => r.id).join(",");
    }`,
    {
      knownTools: new Set(["task_get"]),
      callTool: async () => ({ content: [{ type: "text", text: "" }] }),
      callData: async (_n, a) => {
        inFlight++;
        peak = Math.max(peak, inFlight);
        await new Promise((r) => setTimeout(r, 20));
        inFlight--;
        return { id: a.task_id };
      },
    },
  );
  assert.equal(result.isError, false, result.content[0].text);
  assert.match(result.content[0].text, /^0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19/);
  assert.equal(stats.calls.length, 20);
  assert.equal(peak, MAX_CONCURRENT_CALLS);
});

test("task_list all:true stops at 3000 and pauses between pages", async () => {
  assert.equal(TASK_LIST_ALL_MAX, 3000);
  assert.equal(TASK_LIST_PAGE_PAUSE_MS, 150);
  const offsets: number[] = [];
  const times: number[] = [];
  const memoryClient = {
    listTasks: async ({ offset }: any) => {
      offsets.push(offset);
      times.push(Date.now());
      return { total: 10_000, tasks: Array.from({ length: 200 }, (_, i) => ({ id: `${offset + i}` })) };
    },
  };
  const r: any = await DATA_TOOLS.task_list.run({ all: true }, { memoryClient } as any);
  assert.equal(r.fetched, 3000);
  assert.equal(r.total, 10_000);
  assert.equal(r.truncated, true);
  assert.equal(offsets.length, 15);
  assert.equal(offsets.at(-1), 2800);
  for (let i = 1; i < times.length; i++) assert.ok(times[i] - times[i - 1] >= 140, `gap ${i}`);
});
