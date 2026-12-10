/**
 * Code Mode executor: forks a permission-restricted Node child per run and
 * answers its `frinus.<tool>()` calls through the regular tool dispatcher.
 * Only the value the code returns (plus console output) goes back to the model —
 * intermediate tool results never enter the context window.
 */
import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { ToolResult } from "../types/index.js";
import { CODE_MODE_DIRECT_TOOLS } from "./catalog.js";
import { DATA_TOOLS, isReadTool } from "./data.js";

const CHILD = path.join(path.dirname(fileURLToPath(import.meta.url)), "sandbox-child.cjs");
const MAX_OUTPUT_CHARS = 24_000;
/** Per-run ceilings: reads are cheap and batch analyses need many; writes stay low. */
const MAX_READ_CALLS = 200;
const MAX_WRITE_CALLS = 50;
/** Load guard: at most this many frinus.* calls in flight per run; the rest wait in a FIFO queue. */
export const MAX_CONCURRENT_CALLS = 4;

export interface ExecuteOptions {
  timeoutMs?: number;
  /** Runs a real tool. Must include error handling / capture as the host sees fit. */
  callTool: (name: string, args: Record<string, unknown>) => Promise<ToolResult>;
  /** Runs frinus.data.<name>: returns raw JSON (throws on API error). */
  callData?: (name: string, args: Record<string, unknown>) => Promise<unknown>;
  knownTools: Set<string>;
}

export interface ExecuteStats {
  calls: { name: string; resultChars: number }[];
  outputChars: number;
  ms: number;
}

export async function executeCode(code: string, opts: ExecuteOptions): Promise<{ result: ToolResult; stats: ExecuteStats }> {
  const started = Date.now();
  const calls: ExecuteStats["calls"] = [];
  let reads = 0;
  let writes = 0;
  let inFlight = 0;
  const queue: (() => void)[] = [];
  const acquire = () =>
    inFlight < MAX_CONCURRENT_CALLS
      ? (inFlight++, Promise.resolve())
      : new Promise<void>((r) => queue.push(r));
  const release = () => {
    const next = queue.shift();
    if (next) next(); // slot passes straight to the next waiter
    else inFlight--;
  };
  const timeoutMs = Math.min(Math.max(opts.timeoutMs ?? 30_000, 1_000), 120_000);

  const child = fork(CHILD, [], {
    execArgv: ["--permission", `--allow-fs-read=${CHILD}`, "--max-old-space-size=128"],
    env: {},
    stdio: ["ignore", "ignore", "pipe", "ipc"],
  });
  let stderr = "";
  child.stderr?.on("data", (d) => { stderr += String(d).slice(0, 2000); });

  const outcome = await new Promise<{ ok: boolean; value?: unknown; error?: string; logs?: string[] }>((resolve) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolve({ ok: false, error: `Timeout after ${timeoutMs}ms` });
    }, timeoutMs);

    child.on("message", async (msg: any) => {
      if (msg.type === "call") {
        const name = String(msg.name);
        const read = isReadTool(name);
        const label = msg.data ? `data.${name}` : name;
        const reply = (text: string, isError: boolean, json?: unknown) => {
          calls.push({ name: label, resultChars: text.length });
          if (child.connected) child.send({ type: "result", id: msg.id, text, isError, json });
        };
        if ((read ? reads : writes) >= (read ? MAX_READ_CALLS : MAX_WRITE_CALLS)) {
          return reply(`Call limit reached (${read ? MAX_READ_CALLS + " reads" : MAX_WRITE_CALLS + " writes"} per run)`, true);
        }
        if (!opts.knownTools.has(name) || CODE_MODE_DIRECT_TOOLS.has(name)) {
          return reply(`Unknown or non-callable tool in code mode: ${name}`, true);
        }
        if (read) reads++; else writes++;
        await acquire();
        try {
          if (msg.data) {
            if (!DATA_TOOLS[name] || !opts.callData) {
              return reply(`frinus.data.${name} does not exist. Structured: ${Object.keys(DATA_TOOLS).join(", ")}`, true);
            }
            try {
              const json = await opts.callData(name, msg.args || {});
              return reply(JSON.stringify(json ?? null), false, json ?? null);
            } catch (err: any) {
              const detail = err?.response?.data?.detail;
              const m = typeof detail === "string" ? detail : detail ? JSON.stringify(detail) : err?.message;
              return reply(`Error: ${m || String(err)}`, true);
            }
          }
          const res = await opts.callTool(name, msg.args || {});
          return reply((res.content || []).map((c) => c.text).join("\n"), !!res.isError);
        } finally {
          release();
        }
      } else if (msg.type === "done") {
        clearTimeout(timer);
        resolve(msg);
        child.kill();
      }
    });
    child.send({ type: "run", code });

    child.on("exit", (codeNum) => {
      clearTimeout(timer);
      resolve({ ok: false, error: `Sandbox exited (code ${codeNum}). ${stderr}`.trim() });
    });
  });

  let text = "";
  if (outcome.logs?.length) text += `console:\n${outcome.logs.join("\n")}\n\n`;
  if (outcome.ok) {
    const v = outcome.value;
    text += typeof v === "string" ? v : JSON.stringify(v, null, 2);
  } else {
    text += `Error: ${outcome.error}`;
  }
  if (text.length > MAX_OUTPUT_CHARS) text = `${text.slice(0, MAX_OUTPUT_CHARS)}\n--- TRUNCATED (${text.length} chars) ---`;
  text += `\n\n[code mode: ${calls.length} tool call(s), ${calls.reduce((s, c) => s + c.resultChars, 0)} chars kept out of context]`;

  return {
    result: { content: [{ type: "text", text }], isError: !outcome.ok },
    stats: { calls, outputChars: text.length, ms: Date.now() - started },
  };
}
