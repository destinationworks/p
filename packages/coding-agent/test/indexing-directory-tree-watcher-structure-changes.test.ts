import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanUpDirectoryTreeFixtures,
  createTemporaryDirectory,
  createTree,
  errorWithCode,
  watchTree,
  writeUntilReported,
} from "./helpers/directory-tree-watcher-fixture.ts";
import { FakeWatchRecorder } from "./helpers/fake-directory-watch-recorder.ts";

afterEach(cleanUpDirectoryTreeFixtures);

describe("DirectoryTreeWatcher structure changes", () => {
  it("watches a real directory created after startup and reports files written inside it", async () => {
    const root = createTree();
    const watched: string[] = [];
    const events: Array<string | null> = [];
    watchTree(
      root,
      (_eventType, filename) => events.push(filename),
      (directory, listener) => {
        watched.push(directory);
        return fs.watch(directory, { encoding: "utf8" }, listener);
      },
    );

    // Only create the directory once the watch on its parent reports changes.
    await writeUntilReported(path.join(root, "src", "b.ts"), events, path.join("src", "b.ts"));
    fs.mkdirSync(path.join(root, "src", "added"));
    await vi.waitFor(() => expect(watched).toContain(path.join(root, "src", "added")), { timeout: 5_000 });

    await writeUntilReported(path.join(root, "src", "added", "new.ts"), events, path.join("src", "added", "new.ts"));
  });

  it("watches a new directory subtree but not a new ignored directory", () => {
    const root = createTree();
    const recorder = new FakeWatchRecorder();
    const events: Array<string | null> = [];
    watchTree(root, (_eventType, filename) => events.push(filename), recorder.watchDirectory);

    fs.mkdirSync(path.join(root, "src", "node_modules", "pkg"), { recursive: true });
    recorder.watcherFor(path.join(root, "src")).listener("rename", "node_modules");
    fs.mkdirSync(path.join(root, "lib", "inner"), { recursive: true });
    fs.mkdirSync(path.join(root, "lib", "dist"));
    recorder.watcherFor(root).listener("rename", "lib");

    expect(recorder.open()).toEqual(
      [
        root,
        path.join(root, "docs"),
        path.join(root, "lib"),
        path.join(root, "lib", "inner"),
        path.join(root, "src"),
        path.join(root, "src", "nested"),
      ].sort(),
    );
    expect(events).toEqual([path.join("src", "node_modules"), "lib"]);
  });

  it("leaves every watch in place for change events and for files created or deleted", () => {
    const root = createTree();
    const recorder = new FakeWatchRecorder();
    const events: Array<string | null> = [];
    watchTree(root, (_eventType, filename) => events.push(filename), recorder.watchDirectory);
    const placed = [...recorder.watchers];

    recorder.watcherFor(root).listener("change", "src");
    fs.writeFileSync(path.join(root, "src", "created.ts"), "x");
    recorder.watcherFor(path.join(root, "src")).listener("rename", "created.ts");
    fs.rmSync(path.join(root, "a.ts"));
    recorder.watcherFor(root).listener("rename", "a.ts");

    expect(recorder.watchers).toEqual(placed);
    expect(placed.every((watcher) => !watcher.closed)).toBe(true);
    expect(events).toEqual(["src", path.join("src", "created.ts"), "a.ts"]);
  });

  it("closes the watches of a removed or renamed directory subtree and keeps a same-prefix sibling", () => {
    const root = createTree();
    const recorder = new FakeWatchRecorder();
    watchTree(root, () => {}, recorder.watchDirectory);
    const rootWatcher = recorder.watcherFor(root);
    fs.mkdirSync(path.join(root, "src2"));
    rootWatcher.listener("rename", "src2");

    fs.rmSync(path.join(root, "src"), { recursive: true });
    rootWatcher.listener("rename", "src");
    fs.renameSync(path.join(root, "docs"), path.join(root, "manual"));
    rootWatcher.listener("rename", "docs");
    rootWatcher.listener("rename", "manual");

    expect(recorder.open()).toEqual([root, path.join(root, "manual"), path.join(root, "src2")].sort());
  });

  it("tracks a nested directory removed and re-created before its parent is removed", () => {
    const root = createTree();
    const recorder = new FakeWatchRecorder();
    watchTree(root, () => {}, recorder.watchDirectory);
    const sourceWatcher = recorder.watcherFor(path.join(root, "src"));
    const oldNested = recorder.watcherFor(path.join(root, "src", "nested"));

    fs.rmSync(path.join(root, "src", "nested"), { recursive: true });
    sourceWatcher.listener("rename", "nested");
    expect(oldNested.closed).toBe(true);
    fs.mkdirSync(path.join(root, "src", "nested", "deeper"), { recursive: true });
    sourceWatcher.listener("rename", "nested");
    const newNested = recorder.watcherFor(path.join(root, "src", "nested"));
    const deeper = recorder.watcherFor(path.join(root, "src", "nested", "deeper"));
    fs.rmSync(path.join(root, "src"), { recursive: true });
    recorder.watcherFor(root).listener("rename", "src");

    expect([sourceWatcher.closed, newNested.closed, deeper.closed]).toEqual([true, true, true]);
    expect(recorder.open()).toEqual([root, path.join(root, "docs")].sort());
  });

  it("drops a directory moved out of the tree and watches one moved in with its subdirectories", () => {
    const root = createTree();
    const outside = createTemporaryDirectory();
    fs.mkdirSync(path.join(outside, "incoming", "inner"), { recursive: true });
    fs.mkdirSync(path.join(outside, "incoming", "coverage"));
    const recorder = new FakeWatchRecorder();
    watchTree(root, () => {}, recorder.watchDirectory);
    const rootWatcher = recorder.watcherFor(root);

    fs.renameSync(path.join(root, "src"), path.join(outside, "src"));
    rootWatcher.listener("rename", "src");
    fs.renameSync(path.join(outside, "incoming"), path.join(root, "incoming"));
    rootWatcher.listener("rename", "incoming");

    expect(recorder.open()).toEqual(
      [root, path.join(root, "docs"), path.join(root, "incoming"), path.join(root, "incoming", "inner")].sort(),
    );
  });

  it("re-watches a directory deleted and re-created before its events arrive", () => {
    const root = createTree();
    const recorder = new FakeWatchRecorder();
    watchTree(root, () => {}, recorder.watchDirectory);
    const oldSource = recorder.watcherFor(path.join(root, "src"));
    const oldNested = recorder.watcherFor(path.join(root, "src", "nested"));

    // Both the delete and the create event are handled after `src` already exists again, now without `nested`.
    fs.rmSync(path.join(root, "src"), { recursive: true });
    fs.mkdirSync(path.join(root, "src"));
    recorder.watcherFor(root).listener("rename", "src");
    recorder.watcherFor(root).listener("rename", "src");

    expect(oldSource.closed).toBe(true);
    expect(oldNested.closed).toBe(true);
    expect(recorder.watcherFor(path.join(root, "src"))).not.toBe(oldSource);
    expect(recorder.open()).toEqual([root, path.join(root, "docs"), path.join(root, "src")].sort());
  });

  it("places the new watches of a re-watched directory before closing the old ones", () => {
    const root = createTree();
    const recorder = new FakeWatchRecorder();
    watchTree(root, () => {}, recorder.watchDirectory);
    const oldSource = recorder.watcherFor(path.join(root, "src"));
    const openWhenRewatched: boolean[] = [];
    recorder.failure = (directory) => {
      if (directory === path.join(root, "src")) openWhenRewatched.push(!oldSource.closed);
      return undefined;
    };

    recorder.watcherFor(root).listener("rename", "src");

    // libuv shares one inotify watch per inode, so an unchanged directory keeps its kernel watch throughout.
    expect(openWhenRewatched).toEqual([true]);
    expect(oldSource.closed).toBe(true);
    expect(recorder.open()).toEqual(
      [root, path.join(root, "docs"), path.join(root, "src"), path.join(root, "src", "nested")].sort(),
    );
  });

  it("emits the error and closes every watch when a new directory cannot be watched", () => {
    const root = createTree();
    const recorder = new FakeWatchRecorder();
    const events: Array<string | null> = [];
    const tree = watchTree(root, (_eventType, filename) => events.push(filename), recorder.watchDirectory);
    const errors: unknown[] = [];
    tree.on("error", (error) => errors.push(error));
    recorder.failure = () => errorWithCode("ENOSPC");

    fs.mkdirSync(path.join(root, "added"));
    recorder.watcherFor(root).listener("rename", "added");
    recorder.watchers[0]?.listener("change", "a.ts");

    expect(errors).toEqual([expect.objectContaining({ code: "ENOSPC" })]);
    expect(recorder.open()).toEqual([]);
    expect(events).toEqual(["added"]);
  });

  it("forwards a directory watcher error once and stops reporting changes", () => {
    const root = createTree();
    const recorder = new FakeWatchRecorder();
    const listener = vi.fn();
    const tree = watchTree(root, listener, recorder.watchDirectory);
    const errors: unknown[] = [];
    const closes = vi.fn();
    tree.on("error", (error) => errors.push(error));
    tree.on("close", closes);
    const srcWatcher = recorder.watcherFor(path.join(root, "src"));
    const docsWatcher = recorder.watcherFor(path.join(root, "docs"));

    srcWatcher.emit("error", errorWithCode("EIO"));
    docsWatcher.emit("error", errorWithCode("EIO"));
    srcWatcher.listener("change", "b.ts");

    expect(errors).toHaveLength(1);
    expect(closes).toHaveBeenCalledOnce();
    expect(recorder.open()).toEqual([]);
    expect(listener).not.toHaveBeenCalled();
  });

  it("keeps later watches unreferenced after unref and references them again after ref", () => {
    const root = createTree();
    const recorder = new FakeWatchRecorder();
    const tree = watchTree(root, () => {}, recorder.watchDirectory);
    const closes = vi.fn();
    tree.on("close", closes);

    expect(tree.unref()).toBe(tree);
    fs.mkdirSync(path.join(root, "added"));
    recorder.watcherFor(root).listener("rename", "added");
    expect(recorder.watchers.every((watcher) => !watcher.referenced)).toBe(true);
    expect(recorder.open()).toContain(path.join(root, "added"));

    expect(tree.ref()).toBe(tree);
    fs.mkdirSync(path.join(root, "later"));
    recorder.watcherFor(root).listener("rename", "later");
    expect(recorder.watchers.every((watcher) => watcher.referenced)).toBe(true);

    tree.close();
    tree.close();
    expect(closes).toHaveBeenCalledOnce();
    expect(recorder.open()).toEqual([]);
  });
});
