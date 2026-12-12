import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanUpDirectoryTreeFixtures,
  createTree,
  errorWithCode,
  watchTree,
  writeUntilReported,
} from "./helpers/directory-tree-watcher-fixture.ts";
import { FakeWatchRecorder } from "./helpers/fake-directory-watch-recorder.ts";

afterEach(cleanUpDirectoryTreeFixtures);

describe("DirectoryTreeWatcher initial scan", () => {
  it("watches each non-ignored directory once and never files, ignored trees, or symlinked directories", () => {
    const root = createTree();
    fs.symlinkSync(path.join(root, "src"), path.join(root, "linked"), "dir");
    expect(fs.lstatSync(path.join(root, "linked")).isSymbolicLink()).toBe(true);
    const recorder = new FakeWatchRecorder();

    watchTree(root, () => {}, recorder.watchDirectory);

    expect(recorder.watchers.map((watcher) => watcher.directory).sort()).toEqual(
      [root, path.join(root, "docs"), path.join(root, "src"), path.join(root, "src", "nested")].sort(),
    );
  });

  it("reports root-relative paths for real changes in nested directories", async () => {
    const root = createTree();
    const events: Array<string | null> = [];
    watchTree(root, (_eventType, filename) => events.push(filename));

    await writeUntilReported(path.join(root, "src", "nested", "c.ts"), events, path.join("src", "nested", "c.ts"));
  });

  it("forwards events that carry no filename", () => {
    const root = createTree();
    const recorder = new FakeWatchRecorder();
    const listener = vi.fn();
    watchTree(root, listener, recorder.watchDirectory);

    recorder.watcherFor(path.join(root, "src")).listener("rename", null);

    expect(listener).toHaveBeenCalledWith("rename", null);
  });

  it("skips subdirectories that vanish or cannot be read during the scan", () => {
    const root = createTree();
    const recorder = new FakeWatchRecorder();
    recorder.failure = (directory) =>
      directory === path.join(root, "src", "nested") ? errorWithCode("EACCES") : undefined;

    watchTree(
      root,
      () => {},
      (directory, listener) => {
        // Removed after the watch was requested, so listing it fails.
        if (directory === path.join(root, "docs")) fs.rmSync(directory, { recursive: true });
        return recorder.watchDirectory(directory, listener);
      },
    );

    expect(recorder.open()).toEqual([root, path.join(root, "src")].sort());
  });

  it("keeps watching the rest of the tree when a real subdirectory is unreadable", async (context) => {
    const root = createTree();
    const locked = path.join(root, "locked");
    fs.mkdirSync(path.join(locked, "inner"), { recursive: true });
    fs.chmodSync(locked, 0o000);
    try {
      let readable = true;
      try {
        fs.readdirSync(locked);
      } catch {
        readable = false;
      }
      // Root (CAP_DAC_OVERRIDE) reads a mode-000 directory, so the failure this test needs cannot occur.
      if (readable) context.skip("the test user can read a mode-000 directory");
      const events: Array<string | null> = [];

      watchTree(root, (_eventType, filename) => events.push(filename));

      await writeUntilReported(path.join(root, "docs", "guide.md"), events, path.join("docs", "guide.md"));
    } finally {
      fs.chmodSync(locked, 0o700);
    }
  });

  it("throws when the root itself cannot be watched or read", () => {
    const missing = path.join(createTree(), "missing");
    expect(() => watchTree(missing)).toThrow(expect.objectContaining({ code: "ENOENT" }));

    const unreadable = createTree();
    const refusing = new FakeWatchRecorder();
    refusing.failure = (directory) => (directory === unreadable ? errorWithCode("EACCES") : undefined);
    expect(() => watchTree(unreadable, () => {}, refusing.watchDirectory)).toThrow(
      expect.objectContaining({ code: "EACCES" }),
    );

    const vanishing = createTree();
    const recorder = new FakeWatchRecorder();
    expect(() =>
      watchTree(
        vanishing,
        () => {},
        (directory, listener) => {
          fs.rmSync(directory, { recursive: true });
          return recorder.watchDirectory(directory, listener);
        },
      ),
    ).toThrow(expect.objectContaining({ code: "ENOENT" }));
    expect(recorder.open()).toEqual([]);
  });

  it("fails the initial scan with a resource error and releases the watches it already placed", () => {
    const root = createTree();
    const recorder = new FakeWatchRecorder();
    recorder.failure = () => (recorder.watchers.length === 2 ? errorWithCode("ENOSPC") : undefined);

    expect(() => watchTree(root, () => {}, recorder.watchDirectory)).toThrow(/ENOSPC/);
    expect(recorder.watchers).toHaveLength(2);
    expect(recorder.open()).toEqual([]);
  });
});
