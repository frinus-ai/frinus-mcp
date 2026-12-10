/**
 * Code Mode — structured data layer: `frinus.data.<tool>(args)` inside frinus_execute.
 *
 * The regular tools return text formatted for a human/model (no dates, no machine
 * fields), which pushes code into regex parsing and N+1 lookups. Here each entry
 * maps a tool to the client method behind it and returns the raw API JSON, so code
 * can filter, count and sort on real fields. The same allowlist as the text tools
 * applies (FRINUS_MCP_CODE_MODE_ALLOW).
 */
import { getResolvedTenantOrgId } from "../client/memory-client.js";
import type { ToolHandlerDeps } from "../types/index.js";

type Args = Record<string, any>;

/** Load guard (prod is single-node): ceiling for task_list all:true and pause between pages. */
export const TASK_LIST_ALL_MAX = 3000;
export const TASK_LIST_PAGE_PAUSE_MS = 150;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface DataTool {
  /** Raw JSON from the API. */
  run: (args: Args, deps: ToolHandlerDeps) => Promise<unknown>;
  /** TS signature of the args. */
  args: string;
  /** Shape of the returned value, shown by frinus_search. */
  returns: string;
  doc: string;
}

/** Drops heavy/internal fields (embeddings) from memory rows. */
function leanMemory(m: any): any {
  if (!m || typeof m !== "object") return m;
  const { embedding, embedding_vector, ...rest } = m;
  return rest;
}

const TASK_FIELDS =
  "{ id, title, description, status, priority, assigned_agent_id, parent_task_id, universe_id, " +
  "created_by_agent_id, created_by_email, input_data, output_data, error_message, created_at, " +
  "updated_at, started_at, completed_at }";
const MEMORY_FIELDS =
  "{ id, memory_type, scope, content, importance, agent_id, universe_id, concept_id, context_path, " +
  "metadata, created_at }";

export const DATA_TOOLS: Record<string, DataTool> = {
  task_list: {
    args: "{ status?: string; assigned_agent_id?: string; parent_task_id?: string; kind?: string; slug?: string; root_only?: boolean; limit?: number; offset?: number; all?: boolean }",
    returns: `{ total: number; fetched: number; truncated: boolean; tasks: ${TASK_FIELDS}[] }`,
    doc: "Raw task list. limit max 200 per page; all=true pages through every task (up to 3000, paced). Use `total` for counts, never tasks.length when truncated.",
    async run(a, { memoryClient }) {
      const base = {
        status: a.status, assigned_agent_id: a.assigned_agent_id, parent_task_id: a.parent_task_id,
        kind: a.kind, slug: a.slug, root_only: a.root_only,
      };
      if (!a.all) {
        const page: any = await memoryClient.listTasks({ ...base, limit: a.limit, offset: a.offset });
        const rows = page?.tasks || [];
        const total = page?.total ?? rows.length;
        return { total, fetched: rows.length, truncated: (a.offset || 0) + rows.length < total, tasks: rows };
      }
      const tasks: any[] = [];
      let total = 0;
      for (let offset = 0; offset < TASK_LIST_ALL_MAX; offset += 200) {
        if (offset > 0) await sleep(TASK_LIST_PAGE_PAUSE_MS);
        const page = await memoryClient.listTasks({ ...base, limit: 200, offset });
        total = page?.total ?? total;
        const rows = page?.tasks || [];
        tasks.push(...rows);
        if (rows.length < 200 || tasks.length >= total) break;
      }
      total = total || tasks.length;
      return { total, fetched: tasks.length, truncated: tasks.length < total, tasks };
    },
  },
  task_get: {
    args: "{ task_id: string }",
    returns: TASK_FIELDS,
    doc: "One task with all fields.",
    run: (a, { memoryClient }) => memoryClient.getTask(a.task_id),
  },
  memory_search: {
    args: "{ query_text: string; limit?: number; memory_types?: string[]; agent_id?: string }",
    returns: `(${MEMORY_FIELDS} & { similarity: number })[]`,
    doc: "Semantic search, raw rows (full content, no truncation).",
    async run(a, { memoryClient }) {
      const r = await memoryClient.searchMemories({
        query_text: a.query_text, limit: a.limit, memory_types: a.memory_types, agent_id: a.agent_id,
      });
      return (Array.isArray(r) ? r : []).map(leanMemory);
    },
  },
  search_with_attention: {
    args: "{ query_text: string; task_type?: string; limit?: number; agent_id?: string }",
    returns: `{ task_type_used: string; weights_used: object; memories: (${MEMORY_FIELDS} & { attention_score: number; base_similarity: number })[] }`,
    doc: "Attention-weighted search, raw rows (full content).",
    async run(a, { memoryClient, resolvedUserId }) {
      const r: any = await memoryClient.searchWithAttention({
        query_text: a.query_text, task_type: a.task_type, limit: a.limit,
        agent_id: a.agent_id || undefined, user_id: a.user_id || resolvedUserId || undefined,
      });
      return r && Array.isArray(r.memories) ? { ...r, memories: r.memories.map(leanMemory) } : r;
    },
  },
  universe_list: {
    args: "{}",
    returns: "{ id, name, slug, description, is_default, created_at }[]",
    doc: "Universes of the org.",
    async run(_a, { cpClient }) {
      const orgId = getResolvedTenantOrgId();
      if (!orgId) throw new Error("No organization context");
      const r: any = await cpClient.listUniverses(orgId);
      return Array.isArray(r) ? r : (r?.universes || r?.items || []);
    },
  },
  concept_list: {
    args: "{ universe_id: string }",
    returns: "{ concept_id, name, description, ... }[]",
    doc: "Concepts (L0) of a universe.",
    async run(a, { memoryClient }) {
      const r: any = await memoryClient.listUniverseConcepts(a.universe_id);
      return Array.isArray(r) ? r : (r?.concepts || r?.items || []);
    },
  },
  agent_list: {
    args: "{ org_id?: string }",
    returns: "{ id, name, slug, status, universe_id, is_orchestrator, is_team_lead, specialization, ... }[]",
    doc: "Agents of the org (use to map assigned_agent_id → name).",
    async run(a, { agentClient }) {
      const r: any = await agentClient.listAgents(a.org_id);
      const rows = Array.isArray(r) ? r : (r?.agents || r?.items || []);
      // system_prompt is huge and useless for aggregation.
      return rows.map(({ system_prompt, persona, ...rest }: any) => rest);
    },
  },
  training_recent: {
    args: "{ limit?: number }",
    returns: "object (raw /training/recent payload)",
    doc: "Recently learned memories, raw.",
    run: (a, { memoryClient }) => memoryClient.trainingRecent({ limit: a.limit }),
  },
};

export function dataSignature(name: string): string {
  const d = DATA_TOOLS[name];
  return `/** ${d.doc} Returns: ${d.returns} */\nfrinus.data.${name}(args: ${d.args}): Promise<object>`;
}

/** Read-only tools: get the higher per-run call ceiling (writes keep the low one). */
export function isReadTool(name: string): boolean {
  if (name in DATA_TOOLS || name === "search_with_attention") return true;
  return /_(list|get|search|find|stats|gaps|recent|hierarchy|tree|context)$/.test(name);
}
