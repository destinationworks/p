import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { brotliDecompressSync } from "node:zlib";

test("runtime upgrades preflight dependencies and targets, then retain recoverable private backups", (t) => {
  const home = mkdtempSync(join(tmpdir(), "agent-memory-runtime-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const lib = join(home, ".local/lib/agent-memory-policy");
  const extension = join(lib, "p-extension/index.ts");
  const hook = join(lib, "lifecycle-hook.js");
  const rollback = join(home, ".config/agent-memory-policy/rollback");
  const profile = join(home, ".config/agent-memory-policy/orust-client.json");
  const previousProfile = JSON.stringify({ node: "/old/node", hook: "/old/hook", preserve: "custom" });
  const installer = fileURLToPath(new URL("./install-local.py", import.meta.url));
  const install = () => spawnSync("python3", ["-I", installer, "runtime"], {
    encoding: "utf8", timeout: 15_000, env: { ...process.env, HOME: home },
  });
  mkdirSync(join(lib, "p-extension"), { recursive: true, mode: 0o700 });
  writeFileSync(hook, "prior lifecycle hook", { mode: 0o600 });
  const missing = install();
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /TypeBox/);
  assert.equal(readFileSync(hook, "utf8"), "prior lifecycle hook");
  writeFileSync(profile, previousProfile, { mode: 0o600 });
  mkdirSync(join(home, ".p/install/current/node_modules/typebox"), { recursive: true });
  symlinkSync(hook, extension);
  const priorFiles = readdirSync(lib, { recursive: true }).sort();
  assert.deepEqual(readdirSync(rollback), []);
  const unsafe = install();
  assert.notEqual(unsafe.status, 0);
  assert.match(unsafe.stderr, /symlink/);
  assert.deepEqual(readdirSync(lib, { recursive: true }).sort(), priorFiles);
  assert.deepEqual(readdirSync(rollback), []);
  assert.equal(readFileSync(profile, "utf8"), previousProfile);
  assert.equal(readFileSync(hook, "utf8"), "prior lifecycle hook");
  rmSync(extension);
  writeFileSync(extension, "prior extension", { mode: 0o600 });
  const result = install();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(readFileSync(profile)), {
    node: spawnSync("which", ["node"], { encoding: "utf8" }).stdout.trim(), hook, preserve: "custom",
  });
  for (const [target, source] of [[hook, "lifecycle-hook.js"], [extension, "p-extension.ts"],
    [join(lib, "query-stop-words.js"), "query-stop-words.js"]]) {
    assert.deepEqual(readFileSync(target), readFileSync(new URL(source, import.meta.url)));
  }
  const retained = readdirSync(rollback).sort();
  assert.deepEqual(retained.map(name => {
    const path = join(rollback, name);
    assert.equal(statSync(path).mode & 0o777, 0o600);
    return brotliDecompressSync(readFileSync(path)).toString();
  }).sort(), ["prior extension", "prior lifecycle hook", previousProfile].sort());
  assert.equal(install().status, 0);
  assert.deepEqual(readdirSync(rollback).sort(), retained);
});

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

test("claude-stop installs one scoped Stop hook and preserves existing settings", (t) => {
  const home = mkdtempSync(join(tmpdir(), "agent-memory-claude-stop-"));
  chmodSync(home, 0o700);
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const claude = join(home, ".claude");
  const rollback = join(home, ".config/agent-memory-policy/rollback");
  mkdirSync(claude, { mode: 0o700 });
  mkdirSync(rollback, { recursive: true, mode: 0o700 });
  const settings = join(claude, "settings.json");
  writeFileSync(settings, JSON.stringify({
    theme: "dark",
    hooks: {
      UserPromptSubmit: [{ hooks: [{ type: "command", command: "preserve prompt hook" }] }],
      Stop: [{ hooks: [{ type: "command", command: "preserve stop hook", timeout: 9 }] }],
    },
  }), { mode: 0o600 });
  const installer = fileURLToPath(new URL("./install-local.py", import.meta.url));
  const install = () => spawnSync("python3", ["-I", installer, "claude-stop"], {
    encoding: "utf8", timeout: 10_000,
    env: { ...process.env, HOME: home },
  });

  const first = install();
  assert.equal(first.status, 0, first.stderr);
  const initial = JSON.parse(readFileSync(settings, "utf8"));
  assert.equal(initial.theme, "dark");
  assert.deepEqual(initial.hooks.UserPromptSubmit, [
    { hooks: [{ type: "command", command: "preserve prompt hook" }] },
  ]);
  assert.equal(initial.hooks.Stop.length, 2);
  assert.deepEqual(initial.hooks.Stop[0], {
    hooks: [{ type: "command", command: "preserve stop hook", timeout: 9 }],
  });
  const managed = initial.hooks.Stop[1].hooks[0];
  assert.equal(managed.type, "command");
  const parsed = spawnSync("python3", ["-c", "import json,shlex,sys; print(json.dumps(shlex.split(sys.stdin.read())))"], {
    encoding: "utf8", input: managed.command, timeout: 10_000,
  });
  assert.equal(parsed.status, 0, parsed.stderr);
  assert.deepEqual(JSON.parse(parsed.stdout), [
    spawnSync("which", ["node"], { encoding: "utf8" }).stdout.trim(),
    join(home, ".local/lib/agent-memory-policy/lifecycle-hook.js"),
    "claude",
  ]);
  assert.equal(managed.timeout, 35);

  initial.hooks.Stop[1].hooks[0].onFailure = "block";
  initial.hooks.Stop[1].hooks[0].timeout = 42;
  writeFileSync(settings, JSON.stringify(initial), { mode: 0o600 });
  const second = install();
  assert.equal(second.status, 0, second.stderr);
  const repeated = JSON.parse(readFileSync(settings, "utf8"));
  assert.equal(repeated.hooks.Stop.length, 2);
  assert.deepEqual(repeated.hooks.Stop[0], initial.hooks.Stop[0]);
  assert.equal(repeated.hooks.Stop[1].hooks.length, 1);
  assert.equal(repeated.hooks.Stop[1].hooks[0].timeout, 42);
  assert.equal(Object.hasOwn(repeated.hooks.Stop[1].hooks[0], "onFailure"), false);
});
