import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const testRoot = import.meta.dirname;

function testSources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === "fixtures" || entry.name === "snapshots" ? [] : testSources(path);
    return /\.[cm]?[jt]s$/.test(entry.name) ? [path] : [];
  });
}

/** A statement that builds a path under the OS temp directory from Math.random instead of mkdtemp. */
const RANDOM_TEMP_PATH = /tmpdir\(\)[^;]*Math\.random\(/;

describe("test temporary directories", () => {
  it("are created with mkdtemp, never named with Math.random", () => {
    const offenders = testSources(testRoot).flatMap((file) =>
      readFileSync(file, "utf8")
        .split(";")
        .filter((statement) => RANDOM_TEMP_PATH.test(statement))
        .map((statement) => `${relative(testRoot, file)}: ${statement.trim().split("\n")[0]}`),
    );
    expect(offenders).toEqual([]);
  });

  it("recognizes a Math.random temp path split across lines", () => {
    // Split literals keep this file from matching its own scan.
    const tempDir = "tmp" + "dir()";
    const random = "Math." + "random()";
    expect(RANDOM_TEMP_PATH.test(`join(\n  ${tempDir},\n  \`x-\${${random}}\`,\n)`)).toBe(true);
    expect(RANDOM_TEMP_PATH.test(`mkdtempSync(join(${tempDir}, "x-"))`)).toBe(false);
  });
});
