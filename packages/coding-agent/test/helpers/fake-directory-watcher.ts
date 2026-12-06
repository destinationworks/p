import { EventEmitter } from "node:events";
import type { DirectoryWatchListener } from "../../src/core/indexing-daemon/directory-tree-watcher.ts";

/** Records one directory watch placed by `DirectoryTreeWatcher` and lets a test fire its events. */
export class FakeDirectoryWatcher extends EventEmitter {
  readonly directory: string;
  readonly listener: DirectoryWatchListener;
  closed = false;
  referenced = true;

  constructor(directory: string, listener: DirectoryWatchListener) {
    super();
    this.directory = directory;
    this.listener = listener;
  }

  close(): void {
    this.closed = true;
  }

  ref(): this {
    this.referenced = true;
    return this;
  }

  unref(): this {
    this.referenced = false;
    return this;
  }
}
