/** Code Mode MCP surface: what ListTools returns when FRINUS_MCP_CODE_MODE=1. */
import { Tool } from "@modelcontextprotocol/sdk/types.js";
import { CODE_MODE_DIRECT_TOOLS, toolIndex } from "./catalog.js";

export type CodeModeKind = "off" | "code" | "hybrid";

/** The sandbox needs the stable `node --permission` flag (Node 22+). */
export const MIN_NODE_MAJOR = 22;
let warnedOldNode = false;

export function codeModeKind(nodeVersion: string = process.versions.node): CodeModeKind {
  const v = String(process.env.FRINUS_MCP_CODE_MODE || "").toLowerCase();
  const kind: CodeModeKind = v === "hybrid" ? "hybrid" : ["1", "true", "code"].includes(v) ? "code" : "off";
  if (kind === "off") return kind;
  const major = parseInt(String(nodeVersion).replace(/^v/, "").split(".")[0], 10);
  if (!Number.isFinite(major) || major < MIN_NODE_MAJOR) {
    if (!warnedOldNode) {
      warnedOldNode = true;
      process.stderr.write(`[CodeMode] Node <${MIN_NODE_MAJOR}: code mode desativado (Node ${nodeVersion})\n`);
    }
    return "off";
  }
  return kind;
}

export function isCodeMode(): boolean {
  return codeModeKind() !== "off";
}

/** Hybrid: tools that stay DIRECT (simple 1-3 call lookups). Override: FRINUS_MCP_HYBRID_DIRECT=a,b,c */
export const DEFAULT_HYBRID_DIRECT = [
  "agent_bootstrap", "agent_reorient", "memory_search", "search_with_attention", "memory_get",
  "hierarchy_find", "universe_list", "training_stats", "training_gaps", "training_recent", "task_get",
  "memory_store", "task_create", "task_update",
];

export function hybridDirectNames(): Set<string> {
  const env = String(process.env.FRINUS_MCP_HYBRID_DIRECT || "").split(",").map((x) => x.trim()).filter(Boolean);
  const names = new Set(env.length ? env : DEFAULT_HYBRID_DIRECT);
  for (const t of CODE_MODE_DIRECT_TOOLS) names.add(t); // boot contract always direct
  return names;
}

const HYBRID_GUIDE =
  "ROUTING: 1 to 3 simple lookups → call the DIRECT tools. Aggregation, counting, grouping, sorting, " +
  "ranking, de-duplication or scanning many items (e.g. all tasks, every universe's concepts, several " +
  "searches merged, concepts of EVERY universe, tasks by status/agent) → ONE frinus_execute with frinus.data.* " +
  "(raw JSON). Never loop over direct tools for a scan: concept_list, task_list and agent_list exist ONLY inside frinus_execute. ";

export function codeModeTools(all: Tool[], kind: CodeModeKind = "code"): Tool[] {
  const directNames = kind === "hybrid" ? hybridDirectNames() : CODE_MODE_DIRECT_TOOLS;
  const guide = kind === "hybrid" ? HYBRID_GUIDE : "";
  const hint = "\n\n[hybrid] For aggregation or scans over many items use frinus_execute (frinus.data.*), not repeated calls to this tool.";
  const direct = all
    .filter((t) => directNames.has(t.name))
    .map((t) => (kind === "hybrid" && !CODE_MODE_DIRECT_TOOLS.has(t.name) ? { ...t, description: (t.description || "") + hint } : t));
  return [
    ...direct,
    {
      name: "frinus_search",
      description:
        guide + "Find Frinus API functions to use inside frinus_execute. Returns TypeScript signatures " +
        "(frinus.<name>(args): Promise<string>) ranked by keyword. Set detailed=true for full docs " +
        "(do this before writes such as memory_store or task_create).\n\nAll functions: " + toolIndex(all),
      inputSchema: {
        type: "object",
        properties: {
          query: { type: "string", description: "Keywords, e.g. 'memory search store' or 'task'" },
          limit: { type: "integer", description: "Max signatures (default 8)" },
          detailed: { type: "boolean", description: "Include the full description of each function" },
        },
        required: ["query"],
      },
    },
    {
      name: "frinus_execute",
      description:
        guide + "Run JavaScript against the Frinus API in an isolated sandbox. `code` must be an async arrow " +
        "function, e.g. `async () => { const r = await frinus.memory_search({query_text: 'x', limit: 5}); " +
        "return r.split('\\n').slice(0, 10).join('\\n'); }`. Every frinus.<tool>(args) resolves to the " +
        "tool's text output (rejects on error). frinus.data.<tool>(args) resolves to the RAW JSON of the API " +
        "(real fields: id, status, created_at, assigned_agent_id…) for task_list (all:true pages everything), " +
        "task_get, memory_search, search_with_attention, universe_list, concept_list, agent_list, training_recent: " +
        "prefer it for counting/sorting/filtering. Up to 200 read calls per run. Chain calls, loop, filter and aggregate in code: ONLY the " +
        "returned value and console.log output come back, so return just what you need. No fs, network " +
        "modules, require or env. Discover signatures with frinus_search first.",
      inputSchema: {
        type: "object",
        properties: {
          code: { type: "string", description: "async () => { ... } — the return value is the result" },
          timeout_ms: { type: "integer", description: "Default 30000, max 120000" },
        },
        required: ["code"],
      },
    },
  ];
}
