import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

test("P omits empty and stale contexts while continuing after helper and warning failures", (t) => {
  const home = mkdtempSync(join(tmpdir(), "memory-extension-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const lib = join(home, ".local/lib/agent-memory-policy");
  mkdirSync(lib, { recursive: true });
  writeFileSync(join(lib, "lifecycle-hook.js"), `
    const request = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
    const fs = require("node:fs");
    if (request.hook_event_name === "Stop") {
      if (request.last_assistant_message?.includes("FAIL_HELPER")) process.exit(1);
      fs.appendFileSync("writes", JSON.stringify(request) + "\\n");
      process.stdout.write("{}");
      process.exit(0);
    }
    if (request.prompt === "learning") {
      fs.appendFileSync("turns", request.turn_id + "\\n");
      process.stdout.write(JSON.stringify({ok:true,context:"AGENT_MEMORY_LEARNING " + "a".repeat(32) + " <note>"}));
      process.exit(0);
    }
    if (request.prompt === "offline") process.exit(1);
    if (request.prompt !== "online" && request.prompt !== "empty") process.exit(1);
    process.stdout.write(JSON.stringify({
      ok: true, context: request.prompt === "empty" ? "" : "synthetic fact",
    }));
  `);
  writeFileSync(join(lib, "memory-cli.js"), `
    const request = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
    const mode = process.argv[2];
    if (process.env.SYNTHETIC_MEMORY_FAIL === mode) process.exit(1);
    process.stdout.write(JSON.stringify({ mode, request }));
  `);
  const child = spawnSync(process.execPath, [fileURLToPath(new URL("./p-extension-fixture.js", import.meta.url))], {
    cwd: home, env: { HOME: home, USERPROFILE: home }, encoding: "utf8", timeout: 270000,
  });
  assert.equal(child.error, undefined);
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stdout, "verified");
});
