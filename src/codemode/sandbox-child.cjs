/**
 * Code Mode sandbox child. Runs under `node --permission` (no fs beyond this
 * file, no child_process, no worker threads) with an EMPTY environment, so it
 * holds no credentials. The only capability is `frinus.<tool>(args)`, which is
 * an IPC call back to the MCP host, where auth and the real handlers live.
 */
"use strict";
const vm = require("node:vm");

// Hardening for code that escapes the vm context into this child: the permission
// model already blocks fs/child_process/workers; here we also remove the easy
// paths to network modules. (Node 22 has no --allow-net; see docs for limits.)
const send = process.send.bind(process);
for (const k of ["fetch", "WebSocket", "EventSource", "XMLHttpRequest"]) {
  try { delete globalThis[k]; } catch { /* ignore */ }
}
for (const k of ["getBuiltinModule", "binding", "_linkedBinding", "dlopen", "mainModule"]) {
  try { Object.defineProperty(process, k, { value: undefined, configurable: false, writable: false }); } catch { /* ignore */ }
}
try { require.cache = Object.create(null); } catch { /* ignore */ }

let seq = 0;
const pending = new Map();
const logs = [];

function callTool(name, args, data) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    send({ type: "call", id, name, args: args ?? {}, data: !!data });
  });
}

process.on("message", async (msg) => {
  if (msg.type === "result") {
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    if (msg.isError) p.reject(new Error(msg.text));
    else p.resolve(msg.json !== undefined ? msg.json : msg.text);
    return;
  }
  if (msg.type !== "run") return;

  // frinus.data.<tool>(args) -> raw API JSON (structured); frinus.<tool>(args) -> text.
  const data = new Proxy(Object.create(null), {
    get: (_t, prop) => (typeof prop === "string" ? (args) => callTool(prop, args, true) : undefined),
  });
  const frinus = new Proxy(Object.create(null), {
    get: (_t, prop) => {
      if (prop === "data") return data;
      return typeof prop === "string" ? (args) => callTool(prop, args, false) : undefined;
    },
  });
  const fmt = (a) => (typeof a === "string" ? a : JSON.stringify(a));
  const console_ = {
    log: (...a) => logs.push(a.map(fmt).join(" ")),
    error: (...a) => logs.push("[error] " + a.map(fmt).join(" ")),
  };
  const context = vm.createContext(
    { frinus, console: console_ },
    { codeGeneration: { strings: false, wasm: false } },
  );
  try {
    const src = `(${msg.code})`;
    const fn = vm.runInContext(src, context, { timeout: 1000, filename: "frinus-code.js" });
    if (typeof fn !== "function") throw new Error("code must be an async arrow function: async () => { ... }");
    const value = await fn();
    send({ type: "done", ok: true, value: value === undefined ? null : value, logs });
  } catch (err) {
    send({ type: "done", ok: false, error: String((err && err.stack) || err), logs });
  }
});
