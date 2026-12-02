import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { discoverFilesWithOptions, discoverFilesWithOptionsAsync, loadGitignore } from "../src/discover.ts";
import {
  eventLoopOrder,
  removeTemporaryRepositories,
  temporaryRepository,
  writeRepositoryFile,
} from "./freshness-fixtures.ts";

afterEach(() => removeTemporaryRepositories());

const GITIGNORE = ["ignored-dir/", "/anchored/", "nested/skip/", "# comment", "*.log", "{a,b}/", "foo(1)/", ""].join(
  "\n",
);

function mixedRepository(): string {
  const root = temporaryRepository();
  writeRepositoryFile(root, ".gitignore", GITIGNORE);
  writeRepositoryFile(root, "src/keep.ts", "export const keep = true;");
  writeRepositoryFile(root, "src/deep/also.py", "print('kept')");
  writeRepositoryFile(root, "ignored-dir/lost.ts", "export const lost = true;");
  writeRepositoryFile(root, "src/ignored-dir/lost-too.ts", "export const lost = true;");
  writeRepositoryFile(root, "anchored/lost.ts", "export const lost = true;");
  writeRepositoryFile(root, "src/anchored/kept.ts", "export const kept = true;");
  writeRepositoryFile(root, "nested/skip/lost.ts", "export const lost = true;");
  writeRepositoryFile(root, "nested/keep.ts", "export const kept = true;");
  // Gitignore matches braces and parentheses literally; globs would read `{a,b}` as a or b and `(1)` as a group.
  writeRepositoryFile(root, "{a,b}/lost.ts", "export const lost = true;");
  writeRepositoryFile(root, "a/kept.ts", "export const kept = true;");
  writeRepositoryFile(root, "b/kept.ts", "export const kept = true;");
  writeRepositoryFile(root, "foo(1)/lost.ts", "export const lost = true;");
  writeRepositoryFile(root, "foo1/kept.ts", "export const kept = true;");
  writeRepositoryFile(root, "debug.log", "log line");
  writeRepositoryFile(root, ".env", "SECRET=1");
  writeRepositoryFile(root, "binary.dat", Buffer.from([0, 1, 2, 3]));
  writeRepositoryFile(root, "large.ts", "x".repeat(2048));
  writeRepositoryFile(root, "blank.ts", "   \n");
  const outside = temporaryRepository();
  writeRepositoryFile(outside, "secret.ts", "export const outside = true;");
  fs.symlinkSync(path.join(outside, "secret.ts"), path.join(root, "src/outside-file.ts"));
  expect(fs.lstatSync(path.join(root, "src/outside-file.ts")).isSymbolicLink()).toBe(true);
  return root;
}

const EXPECTED_FILES = [
  "a/kept.ts",
  "b/kept.ts",
  "foo1/kept.ts",
  "nested/keep.ts",
  "src/anchored/kept.ts",
  "src/deep/also.py",
  "src/keep.ts",
];

describe("asynchronous file discovery", () => {
  it("returns exactly the files the synchronous discovery returns", async () => {
    const root = mixedRepository();
    const options = { maxFileSize: 1024 };

    const asynchronous = await discoverFilesWithOptionsAsync(root, options);

    expect(asynchronous).toEqual(discoverFilesWithOptions(root, options));
    expect(asynchronous.map((file) => path.relative(root, file))).toEqual(EXPECTED_FILES);
  });

  it("applies deny globs the same way", async () => {
    const root = mixedRepository();
    const options = { maxFileSize: 1024, denyGlobs: ["src/deep/**"] };

    const asynchronous = await discoverFilesWithOptionsAsync(root, options);

    expect(asynchronous).toEqual(discoverFilesWithOptions(root, options));
    expect(asynchronous.map((file) => path.relative(root, file))).not.toContain("src/deep/also.py");
  });

  it("keeps loadGitignore on the same root .gitignore rules", () => {
    const root = mixedRepository();

    const rules = loadGitignore(root);

    expect(rules.ignores("ignored-dir/lost.ts")).toBe(true);
    expect(rules.ignores("{a,b}/lost.ts")).toBe(true);
    expect(rules.ignores("a/kept.ts")).toBe(false);
  });

  it.skipIf(process.getuid?.() === 0)("skips a file it cannot open, in both variants", async () => {
    const root = temporaryRepository();
    writeRepositoryFile(root, "src/readable.ts", "export const readable = true;");
    writeRepositoryFile(root, "src/unreadable.ts", "export const unreadable = true;");
    fs.chmodSync(path.join(root, "src/unreadable.ts"), 0o000);
    expect(() => fs.openSync(path.join(root, "src/unreadable.ts"), "r")).toThrow(/EACCES/);
    const options = { maxFileSize: 1024 };

    const asynchronous = await discoverFilesWithOptionsAsync(root, options);

    expect(asynchronous.map((file) => path.relative(root, file))).toEqual(["src/readable.ts"]);
    expect(discoverFilesWithOptions(root, options)).toEqual(asynchronous);
  });

  it("yields to the event loop before it finishes", async () => {
    const root = mixedRepository();

    const order = await eventLoopOrder(() => discoverFilesWithOptionsAsync(root, { maxFileSize: 1024 }));

    expect(order).toEqual(["event loop turn", "work finished"]);
  });

  it("rejects when the repository root does not exist", async () => {
    const missing = path.join(os.tmpdir(), `p-freshness-missing-${process.pid}-${Date.now()}`);

    await expect(discoverFilesWithOptionsAsync(missing, { maxFileSize: 1024 })).rejects.toThrow(/ENOENT/);
  });
});
