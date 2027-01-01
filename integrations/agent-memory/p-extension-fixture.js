import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import agentMemory from "./p-extension.ts";

const handlers = new Map();
const commands = new Map();
const tools = new Map();
agentMemory({
  on(name, handler) { handlers.set(name, handler); },
  registerCommand(name, command) { commands.set(name, command); },
  registerTool(tool) { tools.set(tool.name, tool); },
});
let warnings = 0;
let uiThrows = true;
const notifications = [];
let session = "synthetic-session";
const ctx = {
  cwd: process.cwd(),
  sessionManager: { getSessionId: () => session },
  ui: { notify(message, level) {
    warnings++;
    if (uiThrows) throw new Error("synthetic UI failure");
    notifications.push({ message, level });
  } },
};
const input = (text) => handlers.get("input")({ text }, ctx);
assert.doesNotThrow(() => handlers.get("input")({ text: "online", streamingBehavior: "stream" }, ctx));
assert.equal(warnings, 1);
assert.equal(existsSync("turns"), false);
const start = () => handlers.get("before_agent_start")({ systemPrompt: "base" }, ctx);
assert.deepEqual(await input("online"), { action: "continue" });
assert.deepEqual(await start(), { systemPrompt: "base\n\nsynthetic fact" });
assert.equal(await start(), undefined);
assert.deepEqual(await input("online"), { action: "continue" });
session = "different-session";
assert.equal(await start(), undefined);
session = "synthetic-session";
assert.equal(await start(), undefined);
assert.deepEqual(await input("empty"), { action: "continue" });
assert.equal(await start(), undefined);
assert.equal(warnings, 1);
assert.deepEqual(await input("offline"), { action: "continue" });
assert.equal(warnings, 2);
assert.equal(await start(), undefined);

uiThrows = false;
await commands.get("agentmemory-status").handler("", ctx);
assert.deepEqual(notifications.at(-1), { message: "Agent Memory connected. Project mode: health", level: "info" });
process.env.SYNTHETIC_MEMORY_FAIL = "health";
uiThrows = true;
let statusThrew = false;
try {
  await commands.get("agentmemory-status").handler("", ctx);
} catch {
  statusThrew = true;
}
assert.equal(statusThrew, false);
assert.equal(notifications.length, 1);
delete process.env.SYNTHETIC_MEMORY_FAIL;

const toolInputs = [
  ["memory_health", {}],
  ["memory_search", { query: "quartz" }],
  ["memory_save", { content: "A synthetic durable fact." }],
  ["memory_forget", { memoryId: "synthetic-memory-id" }],
];
for (const [name, params] of toolInputs) {
  const tool = tools.get(name);
  assert.ok(tool, name);
  const result = await tool.execute("synthetic-call", params, undefined, () => {}, ctx);
  assert.deepEqual(result.details, { ok: true });
  assert.deepEqual(JSON.parse(result.content[0].text), { mode: name.slice("memory_".length), request: params });
  process.env.SYNTHETIC_MEMORY_FAIL = name.slice("memory_".length);
  const failed = await tool.execute("synthetic-call", params, undefined, () => {}, ctx);
  assert.deepEqual(failed.details, { ok: false });
  assert.match(failed.content[0].text, /could not verify/u);
  delete process.env.SYNTHETIC_MEMORY_FAIL;
}

const marker = "AGENT_MEMORY_LEARNING " + "a".repeat(32);
const line = marker + " Verify the fixture before using it.";
const finish = (stopReason = "stop", response = "body\n" + line) => handlers.get("agent_end")({ messages: [
  { role: "assistant", stopReason, content: [{ type: "thinking", thinking: "private" }, { type: "text", text: response }] },
] }, ctx);
const finishWithToolCall = () => handlers.get("agent_end")({ messages: [
  { role: "assistant", stopReason: "stop", content: [
    { type: "text", text: line }, { type: "toolCall", id: "synthetic-call", name: "lookup", arguments: {} },
  ] },
] }, ctx);
assert.deepEqual(await input("learning"), { action: "continue" });
assert.match((await start()).systemPrompt, /AGENT_MEMORY_LEARNING/);
await finishWithToolCall();
assert.equal(existsSync("writes"), false);
assert.deepEqual(await input("learning"), { action: "continue" });
assert.match((await start()).systemPrompt, /AGENT_MEMORY_LEARNING/);
assert.doesNotThrow(() => finish("stop", "body\n" + line + " FAIL_HELPER"));
assert.equal(existsSync("writes"), false);
for (const mode of ["error", "changed", "stop"]) {
  assert.deepEqual(await input("learning"), { action: "continue" });
  assert.match((await start()).systemPrompt, /AGENT_MEMORY_LEARNING/);
  if (mode === "changed") session = "different-session";
  await finish(mode === "error" ? "error" : "stop");
  session = "synthetic-session";
  await finish();
}
const ids = readFileSync("turns", "utf8").trim().split("\n");
assert.equal(new Set(ids).size, 5);
assert.deepEqual(JSON.parse(readFileSync("writes", "utf8")), {
  hook_event_name: "Stop", stop_hook_active: false, session_id: session, turn_id: ids[4], cwd: ctx.cwd,
  last_assistant_message: line,
});
process.stdout.write("verified");
