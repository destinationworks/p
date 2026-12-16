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
    if (request.prompt === "offline") process.exit(1);
    if (request.prompt !== "online" && request.prompt !== "empty") process.exit(1);
    process.stdout.write(JSON.stringify({
      ok: true, context: request.prompt === "empty" ? "" : "synthetic fact",
    }));
  `);
  const child = spawnSync(process.execPath, [fileURLToPath(new URL("./p-extension-fixture.js", import.meta.url))], {
    cwd: home, env: { HOME: home, USERPROFILE: home }, encoding: "utf8", timeout: 120000,
  });
  assert.equal(child.error, undefined);
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stdout, "verified");
});
