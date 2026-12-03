/**
 * Tests that task_create forwards `universe_id` and `metadata` to the Memory
 * Engine. The backend's TaskCreateRequest (memory/src/api/routers/tasks.py)
 * already accepts both, but the MCP previously dropped them — so a project's
 * root task could not be anchored to a universe (needed for other members to
 * see and resume it). brief/papel/external_ref stay inside input_data.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.FRINUS_NOTIFICATIONS = "off";

import { dispatchTool } from "../src/tools/handlers.js";
import type { ToolHandlerDeps } from "../src/types/index.js";

function makeDeps(): { deps: ToolHandlerDeps; calls: any[] } {
  const calls: any[] = [];
  const deps = {
    memoryClient: {
      createTask: async (data: any) => {
        calls.push(data);
        return {
          id: "task-1",
          title: data.title,
          status: "pending",
          priority: data.priority ?? 5,
          universe_id: data.universe_id,
          parent_task_id: data.parent_task_id,
          created_at: "2026-12-03T00:00:00Z",
        };
      },
    },
  } as unknown as ToolHandlerDeps;
  return { deps, calls };
}

test("task_create forwards universe_id and metadata to the backend", async () => {
  const { deps, calls } = makeDeps();
  const res = await dispatchTool(
    "task_create",
    {
      title: "Projeto X",
      universe_id: "uni-123",
      metadata: { project: "x" },
      input_data: { brief: "fazer X", papel: "executor", external_ref: "LEG-60" },
    },
    deps,
  );
  assert.ok(!res.isError);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].universe_id, "uni-123");
  assert.deepEqual(calls[0].metadata, { project: "x" });
  // brief/papel/external_ref stay inside input_data.
  assert.equal(calls[0].input_data.brief, "fazer X");
  assert.equal(calls[0].input_data.papel, "executor");
  assert.equal(calls[0].input_data.external_ref, "LEG-60");
  // universe echoed back in the rendered output.
  assert.match(res.content[0].text, /Universe: uni-123/);
});

test("task_create without universe_id/metadata still works (backward compatible)", async () => {
  const { deps, calls } = makeDeps();
  const res = await dispatchTool("task_create", { title: "Simples" }, deps);
  assert.ok(!res.isError);
  assert.equal(calls[0].universe_id, undefined);
  assert.equal(calls[0].metadata, undefined);
  assert.match(res.content[0].text, /Task created: task-1/);
});
