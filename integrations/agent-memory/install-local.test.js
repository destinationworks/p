import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

test("Claude upgrades remove only the managed blocking flag and remain idempotent", () => {
  const installer = fileURLToPath(new URL("./install-local.py", import.meta.url));
  const result = spawnSync("python3", ["-I", "-B", "-c", `
import json, runpy, sys
add = runpy.run_path(sys.argv[1])["add_hook"]
config = {}
add(config, "claude", 35)
handlers = config["hooks"]["UserPromptSubmit"][0]["hooks"]
other = {"type": "command", "command": "unrelated", "onFailure": "block"}
handlers.insert(0, other)
handlers[1].update(onFailure="block", timeout=42)
add(config, "claude", 35)
add(config, "claude", 35)
print(json.dumps(config))
`, installer], { encoding: "utf8", timeout: 10000 });
  assert.equal(result.status, 0, result.stderr);
  const rules = JSON.parse(result.stdout).hooks.UserPromptSubmit;
  assert.equal(rules.length, 1);
  assert.equal(rules[0].hooks.length, 2);
  const [other, managed] = rules[0].hooks;
  assert.deepEqual(other, { type: "command", command: "unrelated", onFailure: "block" });
  assert.match(managed.command, /lifecycle-hook\.js['"]? claude$/u);
  assert.equal(managed.timeout, 42);
  assert.equal(Object.hasOwn(managed, "onFailure"), false);
});
