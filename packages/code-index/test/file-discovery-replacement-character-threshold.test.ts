import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { discoverFilesWithOptions } from "../src/discover.ts";

const INVALID_UTF8_BYTE = 0xff;
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function discoveredBasenames(files: Record<string, Buffer | string>): string[] {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "p-disc-replacement-"));
  tempDirs.push(dir);
  for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), content);
  return discoverFilesWithOptions(dir, { maxFileSize: 1_000_000 })
    .map((file) => path.basename(file))
    .sort();
}

function textWithInvalidBytes(asciiLength: number, invalidBytes: number): Buffer {
  return Buffer.concat([Buffer.from("a".repeat(asciiLength)), Buffer.alloc(invalidBytes, INVALID_UTF8_BYTE)]);
}

describe("file discovery replacement-character threshold", () => {
  it("accepts clean text and rejects whitespace-only or NUL-containing previews", () => {
    expect(
      discoveredBasenames({
        "clean.txt": "export const a = 1;\n",
        "blank.txt": " \n\t\n",
        "binary.txt": Buffer.from([0x61, 0x00, 0x62]),
      }),
    ).toEqual(["clean.txt"]);
  });

  it("tolerates a single undecodable byte in a tiny file but not two", () => {
    expect(
      discoveredBasenames({
        "one.txt": textWithInvalidBytes(5, 1),
        "two.txt": textWithInvalidBytes(5, 2),
      }),
    ).toEqual(["one.txt"]);
  });

  it("allows replacement characters up to exactly 1% of the decoded preview and rejects one more", () => {
    // 990 ASCII characters + 10 replacement characters = 1000 characters, limit 10.
    // 990 + 11 = 1001 characters, limit 10.01, so 11 replacement characters are rejected.
    expect(
      discoveredBasenames({
        "at-limit.txt": textWithInvalidBytes(990, 10),
        "over-limit.txt": textWithInvalidBytes(990, 11),
      }),
    ).toEqual(["at-limit.txt"]);
  });

  it("counts a literal U+FFFD in valid UTF-8 the same as a decoding failure", () => {
    const literal = (count: number) => Buffer.from(`${"a".repeat(5)}${"�".repeat(count)}`, "utf8");
    expect(discoveredBasenames({ "one-literal.txt": literal(1), "two-literal.txt": literal(2) })).toEqual([
      "one-literal.txt",
    ]);
  });

  it("does not count valid multi-byte characters as replacement characters", () => {
    expect(discoveredBasenames({ "unicode.txt": "日本語 café \u{1f642}\n".repeat(50) })).toEqual(["unicode.txt"]);
  });

  it("only inspects the first 4096 bytes of a large file", () => {
    expect(
      discoveredBasenames({
        "late-garbage.txt": Buffer.concat([Buffer.from("a".repeat(4096)), Buffer.alloc(500, INVALID_UTF8_BYTE)]),
        "early-garbage.txt": Buffer.concat([Buffer.alloc(500, INVALID_UTF8_BYTE), Buffer.from("a".repeat(4096))]),
      }),
    ).toEqual(["late-garbage.txt"]);
  });
});
