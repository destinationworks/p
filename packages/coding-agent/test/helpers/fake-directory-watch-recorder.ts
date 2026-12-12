import type { DirectoryWatchFunction } from "../../src/core/indexing-daemon/directory-tree-watcher.ts";
import { FakeDirectoryWatcher } from "./fake-directory-watcher.ts";

/** Injectable `watchDirectory` that records every watch and can fail chosen directories. */
export class FakeWatchRecorder {
  readonly watchers: FakeDirectoryWatcher[] = [];
  failure?: (directory: string) => Error | undefined;
  readonly watchDirectory: DirectoryWatchFunction = (directory, listener) => {
    const error = this.failure?.(directory);
    if (error) throw error;
    const watcher = new FakeDirectoryWatcher(directory, listener);
    this.watchers.push(watcher);
    return watcher;
  };

  open(): string[] {
    return this.watchers
      .filter((watcher) => !watcher.closed)
      .map((watcher) => watcher.directory)
      .sort();
  }

  watcherFor(directory: string): FakeDirectoryWatcher {
    const watcher = this.watchers.find((candidate) => candidate.directory === directory && !candidate.closed);
    if (!watcher) throw new Error(`No open watcher for ${directory}`);
    return watcher;
  }
}
