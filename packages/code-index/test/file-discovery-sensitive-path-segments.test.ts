import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { discoverFilesWithOptions } from "../src/discover.ts";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function discoveredRelativePaths(relativeFiles: string[]): string[] {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "p-disc-sensitive-segments-"));
  tempDirs.push(dir);
  for (const relativeFile of relativeFiles) {
    const target = path.join(dir, relativeFile);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, "export const value = 1;\n");
  }
  return discoverFilesWithOptions(dir, { maxFileSize: 1_000_000 })
    .map((file) => path.relative(dir, file).split(path.sep).join("/"))
    .sort();
}

describe("file discovery sensitive path segments", () => {
  it("excludes sensitive directories at any depth, case-insensitively", () => {
    const control = "plain/config.ts";
    const sensitive = [
      ".ssh/config.ts",
      "deep/nested/.ssh/known_hosts.ts",
      "Secrets/token.ts",
      "app/CREDENTIALS/service.ts",
      "a/.SSH/key.ts",
    ];
    expect(discoveredRelativePaths([control, ...sensitive])).toEqual([control]);
  });

  it("matches whole path segments only", () => {
    const kept = [
      "mysecrets/a.ts",
      "secrets-old/b.ts",
      "not.ssh/c.ts",
      "credentialsx/d.ts",
      "docs/ssh/e.ts",
      "src/secrets.ts",
      "src/credentials.ts",
    ];
    expect(discoveredRelativePaths(kept)).toEqual([...kept].sort());
  });

  it("treats a file named like a sensitive directory as sensitive", () => {
    expect(discoveredRelativePaths(["plain/ok.ts", "config/secrets", "config/credentials"])).toEqual(["plain/ok.ts"]);
  });

  it("matches sensitive file names, key extensions and .env variants case-insensitively", () => {
    const control = "plain/ok.ts";
    const sensitive = [
      "ID_RSA",
      "keys/id_ed25519",
      "Credentials.JSON",
      "service-account.json",
      ".NPMRC",
      "cert.PEM",
      "signing.KEY",
      ".ENV",
      ".Env.local",
      ".env.production",
    ];
    const sample = [".env.EXAMPLE", ".ENV.Sample", ".env.template"];
    expect(discoveredRelativePaths([control, ...sensitive, ...sample])).toEqual([control, ...sample].sort());
  });
});
