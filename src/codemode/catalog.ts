/**
 * Code Mode — catalog of the Frinus tools as compact TypeScript signatures.
 *
 * Instead of shipping ~97 JSON schemas (~20k tokens) to the model, Code Mode
 * exposes a search tool that returns only the signatures that match the query.
 */
import { Tool } from "@modelcontextprotocol/sdk/types.js";
import { DATA_TOOLS, dataSignature } from "./data.js";

/** Tools that stay as direct MCP tools in code mode (boot contract). */
export const CODE_MODE_DIRECT_TOOLS = new Set(["agent_bootstrap", "agent_reorient"]);

function tsType(schema: any): string {
  if (!schema || typeof schema !== "object") return "unknown";
  if (Array.isArray(schema.enum)) return schema.enum.map((v: unknown) => JSON.stringify(v)).join(" | ");
  switch (schema.type) {
    case "string": return "string";
    case "integer":
    case "number": return "number";
    case "boolean": return "boolean";
    case "array": return `${tsType(schema.items)}[]`;
    case "object": {
      if (!schema.properties) return "Record<string, unknown>";
      return objectType(schema);
    }
    default: return "unknown";
  }
}

function objectType(schema: any): string {
  const req = new Set<string>(schema.required || []);
  const props = Object.entries(schema.properties || {}).map(
    ([k, v]) => `${k}${req.has(k) ? "" : "?"}: ${tsType(v)}`,
  );
  return `{ ${props.join("; ")} }`;
}

/** First paragraph of the description, capped — enough for the model to choose. */
function summary(desc: string | undefined, max = 220): string {
  const first = (desc || "").trim().split(/\n\s*\n/)[0].replace(/\s+/g, " ");
  return first.length > max ? `${first.slice(0, max - 1)}…` : first;
}

export function signature(tool: Tool, detailed = false): string {
  const args = objectType(tool.inputSchema);
  const doc = detailed ? (tool.description || "").trim() : summary(tool.description);
  return `/** ${doc.replace(/\*\//g, "*\\/")} */\nfrinus.${tool.name}(args: ${args}): Promise<string>`;
}

/** Simple keyword ranking over name + description. */
export function searchCatalog(tools: Tool[], query: string, limit = 8, detailed = false): string {
  const terms = query.toLowerCase().split(/[\s,_]+/).filter((t) => t.length > 1);
  const scored = tools
    .filter((t) => !CODE_MODE_DIRECT_TOOLS.has(t.name))
    .map((t) => {
      const name = t.name.toLowerCase();
      const desc = (t.description || "").toLowerCase();
      let score = 0;
      for (const term of terms) {
        if (name === term) score += 20;
        else if (name.includes(term)) score += 8;
        if (desc.includes(term)) score += 1;
      }
      return { t, score };
    })
    .filter((x) => x.score > 0 || terms.length === 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
  // Structured twins (frinus.data.*) of the matched tools, listed first: they are
  // what batch analyses should use (real fields such as created_at, no parsing).
  const allowed = new Set(tools.map((t) => t.name));
  const data = Object.keys(DATA_TOOLS).filter(
    (n) => allowed.has(n) && (scored.some((x) => x.t.name === n) || terms.some((t) => n.includes(t))),
  );
  if (scored.length === 0 && data.length === 0) {
    return `No tool matched "${query}". Available: ${tools.map((t) => t.name).join(", ")}`;
  }
  const parts = [];
  if (data.length) {
    parts.push("// STRUCTURED (raw JSON, prefer for counting/sorting/filtering):\n" + data.map(dataSignature).join("\n\n"));
  }
  if (scored.length) parts.push("// TEXT (formatted output):\n" + scored.map((x) => signature(x.t, detailed)).join("\n\n"));
  return parts.join("\n\n");
}

export function toolIndex(tools: Tool[]): string {
  return tools.filter((t) => !CODE_MODE_DIRECT_TOOLS.has(t.name)).map((t) => t.name).join(", ");
}
