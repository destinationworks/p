import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writePrivateAuthFile } from "../src/utils/private-auth-file.ts";

describe.skipIf(process.platform === "win32")("writePrivateAuthFile", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "p-ai-auth-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("creates the credentials file readable by the owner only", () => {
    const path = join(dir, "auth.json");
    writePrivateAuthFile(path, { anthropic: { type: "oauth", access: "a" } });

    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ anthropic: { type: "oauth", access: "a" } });
  });

  it("tightens an existing world-readable credentials file", () => {
    const path = join(dir, "auth.json");
    writeFileSync(path, "{}", { mode: 0o644 });

    writePrivateAuthFile(path, {});

    expect(statSync(path).mode & 0o777).toBe(0o600);
  });
});
