import { EventEmitter } from "node:events";
import fs, { type FSWatcher } from "node:fs";
import path from "node:path";

export type DirectoryWatchListener = (eventType: string, filename: string | null) => void;

export type DirectoryWatchFunction = (directory: string, listener: DirectoryWatchListener) => FSWatcher;

export interface DirectoryTreeWatcherOptions {
  /** Receives a root-relative path; an ignored directory and its subtree get no watch. */
  isIgnored: (relativePath: string) => boolean;
  /** Places one non-recursive watch on a directory; defaults to `fs.watch`. */
  watchDirectory?: DirectoryWatchFunction;
}

interface DirectoryWatch {
  directory: string;
  watcher: FSWatcher;
  /** Watched subdirectories, so a removed directory's subtree is found without scanning every watch. */
  children: Set<DirectoryWatch>;
}

/**
 * A subdirectory that vanished or cannot be read is skipped instead of failing the tree; the indexer cannot read an
 * unreadable directory either. Resource errors such as ENOSPC and EMFILE still fail it.
 */
const SKIPPABLE_SUBDIRECTORY_CODES = new Set(["ENOENT", "ENOTDIR", "EACCES", "EPERM"]);

function isSkippableSubdirectoryError(error: unknown): boolean {
  return error instanceof Error && SKIPPABLE_SUBDIRECTORY_CODES.has(String(Reflect.get(error, "code")));
}

function watchDirectoryWithNode(directory: string, listener: DirectoryWatchListener): FSWatcher {
  return fs.watch(directory, { encoding: "utf8" }, listener);
}

/**
 * Recursive watcher with one non-recursive watch per non-ignored directory.
 *
 * Node's own recursive `fs.watch` on Linux places an inotify watch on every file and directory, ignored trees
 * included, and swallows a failed watch during its initial scan, so an exhausted `fs.inotify.max_user_watches`
 * leaves a silently partial or empty watcher. A directory watch already reports changes to its files, and this
 * watcher throws (initial scan) or emits `error` (later directories) when a watch cannot be placed.
 */
export class DirectoryTreeWatcher extends EventEmitter implements FSWatcher {
  readonly root: string;
  private readonly isIgnored: (relativePath: string) => boolean;
  private readonly watchDirectory: DirectoryWatchFunction;
  private readonly watches = new Map<string, DirectoryWatch>();
  private closed = false;
  private referenced = true;

  constructor(root: string, listener: DirectoryWatchListener, options: DirectoryTreeWatcherOptions) {
    super();
    this.root = root;
    this.isIgnored = options.isIgnored;
    this.watchDirectory = options.watchDirectory ?? watchDirectoryWithNode;
    this.on("change", listener);
    try {
      this.watchTree(root);
    } catch (error) {
      this.close();
      throw error;
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const { watcher } of this.watches.values()) watcher.close();
    this.watches.clear();
    this.emit("close");
  }

  ref(): this {
    this.referenced = true;
    for (const { watcher } of this.watches.values()) watcher.ref();
    return this;
  }

  unref(): this {
    this.referenced = false;
    for (const { watcher } of this.watches.values()) watcher.unref();
    return this;
  }

  private watchTree(start: string): void {
    const pending = [start];
    for (let directory = pending.pop(); directory !== undefined; directory = pending.pop()) {
      const watched = directory;
      // A vanished or unreadable subdirectory is skipped; a root failure must throw like `fs.watch` does.
      const isRoot = watched === this.root;
      let watcher: FSWatcher;
      try {
        watcher = this.watchDirectory(watched, (eventType, filename) => this.handleEvent(watched, eventType, filename));
      } catch (error) {
        if (isSkippableSubdirectoryError(error) && !isRoot) continue;
        throw error;
      }
      watcher.on("error", (error) => this.fail(error));
      if (!this.referenced) watcher.unref();
      const watch: DirectoryWatch = { directory: watched, watcher, children: new Set() };
      this.watches.set(watched, watch);
      // Every subdirectory is watched through its parent, which is therefore already in the map.
      if (!isRoot) this.watches.get(path.dirname(watched))?.children.add(watch);
      // Watch before listing, so a subdirectory created in between still produces an event.
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(watched, { withFileTypes: true });
      } catch (error) {
        if (!isSkippableSubdirectoryError(error) || isRoot) throw error;
        this.unwatchTree(watched);
        continue;
      }
      for (const entry of entries) {
        // Dirent reports a symlink as a symlink, so linked directories are never followed.
        if (!entry.isDirectory()) continue;
        const child = path.join(watched, entry.name);
        if (!this.watches.has(child) && !this.isIgnored(path.relative(this.root, child))) pending.push(child);
      }
    }
  }

  private handleEvent(directory: string, eventType: string, filename: string | null): void {
    if (this.closed) return;
    if (filename === null) {
      this.emit("change", eventType, null);
      return;
    }
    const target = path.join(directory, filename);
    const relativePath = path.relative(this.root, target);
    this.emit("change", eventType, relativePath);
    // Creating, deleting, or moving an entry is a "rename"; only those can add or remove a directory.
    if (eventType !== "rename" || this.isIgnored(relativePath)) return;
    let isDirectory = false;
    try {
      isDirectory = fs.lstatSync(target).isDirectory();
    } catch {
      // The entry is gone.
    }
    // Re-watch a directory even when it is already watched: it may have been deleted and re-created before this
    // event arrived, leaving dead watches on the old inode. The new watches are placed before the old ones close;
    // libuv shares one inotify watch per inode, so an unchanged directory keeps its kernel watch throughout.
    const replaced = this.detachTree(target);
    if (isDirectory) {
      try {
        this.watchTree(target);
      } catch (error) {
        this.fail(error);
      }
    }
    for (const watcher of replaced) watcher.close();
  }

  private unwatchTree(directory: string): void {
    for (const watcher of this.detachTree(directory)) watcher.close();
  }

  /** Removes the watches of a directory and its subdirectories from the tree without closing them. */
  private detachTree(directory: string): FSWatcher[] {
    const top = this.watches.get(directory);
    if (!top) return [];
    this.watches.get(path.dirname(directory))?.children.delete(top);
    const detached: FSWatcher[] = [];
    const pending = [top];
    for (let watch = pending.pop(); watch !== undefined; watch = pending.pop()) {
      this.watches.delete(watch.directory);
      detached.push(watch.watcher);
      for (const child of watch.children) pending.push(child);
    }
    return detached;
  }

  private fail(error: unknown): void {
    if (this.closed) return;
    this.close();
    this.emit("error", error);
  }
}
