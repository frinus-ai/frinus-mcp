/**
 * Tests that task_list forwards the Modo Projeto filters (kind/slug/root_only)
 * to the Memory Engine and surfaces the kind/slug marker in its listing, so a
 * project mother-task is locatable among dozens of running tasks without
 * opening each one (the SC org routinely has dozens running at once).
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.FRINUS_NOTIFICATIONS = "off";

import { dispatchTool } from "../src/tools/handlers.js";
import type { ToolHandlerDeps } from "../src/types/index.js";

function makeDeps(tasks: any[]): { deps: ToolHandlerDeps; calls: any[] } {
  const calls: any[] = [];
  const deps = {
    memoryClient: {
      listTasks: async (data: any) => {
        calls.push(data);
        return { tasks, total: tasks.length };
      },
    },
  } as unknown as ToolHandlerDeps;
  return { deps, calls };
}

test("task_list forwards kind/slug/root_only to the backend", async () => {
  const { deps, calls } = makeDeps([]);
  const res = await dispatchTool(
    "task_list",
    { status: "running", kind: "projeto", slug: "locacao", root_only: true },
    deps,
  );
  assert.ok(!res.isError);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].kind, "projeto");
  assert.equal(calls[0].slug, "locacao");
  assert.equal(calls[0].root_only, true);
  assert.equal(calls[0].status, "running");
});

test("task_list shows the [kind:slug] marker and universe for project tasks", async () => {
  const { deps } = makeDeps([
    {
      id: "task-1",
      title: "Projeto Locacao",
      status: "running",
      priority: 5,
      universe_id: "uni-123",
      input_data: { kind: "projeto", slug: "locacao" },
    },
  ]);
  const res = await dispatchTool("task_list", { kind: "projeto" }, deps);
  assert.ok(!res.isError);
  const text = res.content[0].text;
  assert.match(text, /\[projeto:locacao\]/);
  assert.match(text, /universe:uni-123/);
});

test("task_list without input_data renders no marker (backward compatible)", async () => {
  const { deps } = makeDeps([
    { id: "t-2", title: "Tarefa avulsa", status: "pending", priority: 5 },
  ]);
  const res = await dispatchTool("task_list", {}, deps);
  assert.ok(!res.isError);
  const text = res.content[0].text;
  assert.doesNotMatch(text, /\[.*:.*\]/);
  assert.match(text, /Tarefa avulsa/);
});
