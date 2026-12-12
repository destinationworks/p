import fs, { type FSWatcher } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, vi } from "vitest";
import {
  DirectoryTreeWatcher,
  type DirectoryWatchFunction,
  type DirectoryWatchListener,
} from "../../src/core/indexing-daemon/directory-tree-watcher.ts";
import { isIgnoredWatchPath } from "../../src/core/indexing-daemon/helpers.ts";

const temporaryDirectories: string[] = [];
const openWatchers: FSWatcher[] = [];

/** Closes the watchers and removes the trees created through this fixture; call it from `afterEach`. */
export function cleanUpDirectoryTreeFixtures(): void {
  for (const watcher of openWatchers.splice(0)) watcher.close();
  for (const directory of temporaryDirectories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
}

export function errorWithCode(code: string): Error {
  return Object.assign(new Error(`${code}: simulated watch failure`), { code });
}

export function createTemporaryDirectory(): string {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "p-directory-tree-watcher-")));
  temporaryDirectories.push(directory);
  return directory;
}

/** Watched: the root, `docs`, `src` and `src/nested`. Ignored: `node_modules`, `.git` and `dist`. */
export function createTree(): string {
  const root = createTemporaryDirectory();
  for (const file of [
    "a.ts",
    "src/b.ts",
    "src/nested/c.ts",
    "node_modules/pkg/index.js",
    ".git/objects/ab/cdef",
    "dist/out.js",
    "docs/guide.md",
  ]) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), "x");
  }
  return root;
}

/**
 * Writes the file and waits for its change. On macOS libuv re-creates one shared FSEvents stream whenever a
 * directory watch is added, and a write that lands before the new stream starts is lost, so macOS rewrites the file
 * on every poll. A Linux inotify watch is live once placed, so Linux must report the first write.
 */
export async function writeUntilReported(file: string, events: Array<string | null>, expected: string): Promise<void> {
  fs.writeFileSync(file, "changed");
  await vi.waitFor(
    () => {
      if (process.platform === "darwin") fs.writeFileSync(file, String(Math.random()));
      expect(events).toContain(expected);
    },
    { timeout: 5_000, interval: 100 },
  );
}

export function watchTree(
  root: string,
  listener: DirectoryWatchListener = () => {},
  watchDirectory?: DirectoryWatchFunction,
): DirectoryTreeWatcher {
  const watcher = new DirectoryTreeWatcher(root, listener, { isIgnored: isIgnoredWatchPath, watchDirectory });
  openWatchers.push(watcher);
  return watcher;
}
