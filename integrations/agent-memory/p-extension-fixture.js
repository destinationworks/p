import assert from "node:assert/strict";
import agentMemory from "./p-extension.ts";

const handlers = new Map();
agentMemory({
  on(name, handler) { handlers.set(name, handler); },
  registerCommand() {},
  registerTool() {},
});
let warnings = 0;
const ctx = {
  cwd: process.cwd(),
  sessionManager: { getSessionId: () => "synthetic-session" },
  ui: { notify() { warnings++; throw new Error("synthetic UI failure"); } },
};
const input = (text) => handlers.get("input")({ text }, ctx);
const start = () => handlers.get("before_agent_start")({ systemPrompt: "base" }, ctx);
assert.deepEqual(await input("online"), { action: "continue" });
assert.deepEqual(await start(), { systemPrompt: "base\n\nsynthetic fact" });
assert.equal(await start(), undefined);
assert.deepEqual(await input("online"), { action: "continue" });
assert.deepEqual(await input("offline"), { action: "continue" });
assert.equal(warnings, 1);
assert.equal(await start(), undefined);
process.stdout.write("verified");
