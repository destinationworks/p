import { EventEmitter } from "node:events";
import fs, { type FSWatcher } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { CodeRagService } from "@dst0/p-code-index";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IndexingDaemon } from "../../../src/core/indexing-daemon/indexingdaemon.ts";
import type { RepositoryRuntime, WatchFactory } from "../../../src/core/indexing-daemon/types.ts";

// On Linux, Node's recursive fs.watch put an inotify watch on every file and directory, ignored trees included,
// and swallowed a failed watch during its initial scan. On a mini-pc with four repositories the 65,536-watch limit
// ran out inside the first repository, later repositories (including ~/dev/p) got no watch at all and no error,
// and a `git pull` waited for the five-minute reconcile.

const temporaryDirectories: string[] = [];
const openWatchers: FSWatcher[] = [];

afterEach(() => {
  for (const watcher of openWatchers.splice(0)) watcher.close();
  // Removing a mode-000 file needs only a writable parent directory.
  for (const directory of temporaryDirectories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
  vi.restoreAllMocks();
});

function createDaemon(watchFactory?: WatchFactory, retryMs?: number): IndexingDaemon {
  const agentDir = fs.mkdtempSync(path.join(os.tmpdir(), "p-linux-watch-agent-"));
  temporaryDirectories.push(agentDir);
  return new IndexingDaemon({
    agentDir,
    qdrantBinary: "unused",
    qdrantDataDirectory: path.join(agentDir, "qdrant"),
    pythonExecutable: "unused",
    embeddingModel: "unused",
    useDenseEmbeddings: false,
    watchFactory,
    retryMs,
  });
}

function createRepository(files: string[]): string {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "p-linux-watch-repo-")));
  temporaryDirectories.push(root);
  for (const file of files) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), "x");
  }
  return root;
}

function inotifyWatchCount(): number {
  let count = 0;
  for (const fd of fs.readdirSync("/proc/self/fd")) {
    let target: string;
    try {
      target = fs.readlinkSync(`/proc/self/fd/${fd}`);
    } catch {
      continue;
    }
    if (target !== "anon_inode:inotify") continue;
    const info = fs.readFileSync(`/proc/self/fdinfo/${fd}`, "utf8");
    count += info.split("\n").filter((line) => line.startsWith("inotify wd:")).length;
  }
  return count;
}

function createRuntime(root: string): RepositoryRuntime {
  return {
    root,
    service: {} as CodeRagService,
    watcher: null,
    dirty: false,
    active: false,
    queueOrder: 0,
    queuePriority: 0,
    activePriority: 0,
    registryUpdatedAt: new Date(0).toISOString(),
    state: "ready",
    indexedFiles: 0,
    indexedChunks: 0,
    readyValidated: true,
    consecutiveResourceFailureCount: 0,
    resourceBlocked: false,
    updatedAt: new Date(0).toISOString(),
  };
}

describe("indexing daemon repository watch on Linux", () => {
  it("reports a nested change when a file early in the scan cannot be watched", async (context) => {
    const files = Array.from({ length: 10 }, (_, index) => `d${index}/file.ts`);
    const root = createRepository(["aa-unreadable.ts", ...files]);
    fs.chmodSync(path.join(root, "aa-unreadable.ts"), 0o000);
    let unreadable = false;
    try {
      fs.closeSync(fs.openSync(path.join(root, "aa-unreadable.ts"), "r"));
    } catch (error) {
      unreadable = Reflect.get(Object(error), "code") === "EACCES";
    }
    // Root (CAP_DAC_OVERRIDE) reads a mode-000 file, so the failing watch this regression needs cannot occur.
    if (!unreadable) context.skip("the test user can read a mode-000 file");
    const events: string[] = [];
    const watcher = createDaemon().watchFactory(root, { recursive: true }, (_eventType, filename) => {
      if (filename !== null) events.push(String(filename));
    });
    openWatchers.push(watcher);

    // Rewrite until reported: a macOS FSEvents stream can start after the first write.
    await vi.waitFor(
      () => {
        fs.writeFileSync(path.join(root, "d7", "file.ts"), String(Math.random()));
        expect(events).toContain(path.join("d7", "file.ts"));
      },
      { timeout: 5_000, interval: 100 },
    );
  });

  it.skipIf(process.platform !== "linux")("places inotify watches only on non-ignored directories", () => {
    const ignored = [
      ...Array.from({ length: 40 }, (_, index) => `node_modules/pkg/file-${index}.js`),
      ...Array.from({ length: 20 }, (_, index) => `.git/objects/ab/object-${index}`),
      ...Array.from({ length: 10 }, (_, index) => `dist/chunk-${index}.js`),
    ];
    const root = createRepository(["README.md", "src/index.ts", "src/nested/deep.ts", ...ignored]);
    const before = inotifyWatchCount();

    openWatchers.push(createDaemon().watchFactory(root, { recursive: true }, () => {}));

    // root, src, and src/nested: one watch per non-ignored directory, none per file or ignored tree.
    expect(inotifyWatchCount() - before).toBe(3);
  });

  it("logs a failed recursive watch and falls back to watching the repository root", () => {
    const root = createRepository(["src/index.ts"]);
    const fallback = Object.assign(new EventEmitter(), { close: vi.fn(), ref: vi.fn(), unref: vi.fn() });
    const calls: boolean[] = [];
    const daemon = createDaemon((_target, options) => {
      calls.push(options.recursive);
      if (options.recursive)
        throw Object.assign(new Error("ENOSPC: System limit for number of file watchers reached"), { code: "ENOSPC" });
      return fallback;
    });
    const log = vi.spyOn(daemon, "log").mockImplementation(() => {});
    const runtime = createRuntime(root);

    daemon.watchRepository(runtime);

    expect(calls).toEqual([true, false]);
    expect(runtime.watcher).toBe(fallback);
    expect(log).toHaveBeenCalledWith(
      "error",
      expect.stringContaining(`Recursive file watch failed for ${root}: ENOSPC`),
    );
  });

  it("logs a recursive watcher error event before falling back to the repository root", () => {
    const root = createRepository(["src/index.ts"]);
    const recursive = Object.assign(new EventEmitter(), { close: vi.fn(), ref: vi.fn(), unref: vi.fn() });
    const fallback = Object.assign(new EventEmitter(), { close: vi.fn(), ref: vi.fn(), unref: vi.fn() });
    const daemon = createDaemon((_target, options) => (options.recursive ? recursive : fallback));
    const log = vi.spyOn(daemon, "log").mockImplementation(() => {});
    const runtime = createRuntime(root);
    daemon.watchRepository(runtime);
    expect(runtime.watcher).toBe(recursive);

    recursive.emit(
      "error",
      Object.assign(new Error("ENOSPC: System limit for number of file watchers reached"), { code: "ENOSPC" }),
    );

    expect(recursive.close).toHaveBeenCalledOnce();
    expect(runtime.watcher).toBe(fallback);
    expect(log).toHaveBeenCalledWith(
      "error",
      expect.stringContaining(`Recursive file watch failed for ${root}: ENOSPC`),
    );
  });

  it("retries the recursive watch when even the root-only watch cannot be placed", async () => {
    const root = createRepository(["src/index.ts"]);
    const recursive = Object.assign(new EventEmitter(), { close: vi.fn(), ref: vi.fn(), unref: vi.fn() });
    const calls: boolean[] = [];
    let exhausted = true;
    const daemon = createDaemon((_target, options) => {
      calls.push(options.recursive);
      if (exhausted)
        throw Object.assign(new Error("ENOSPC: System limit for number of file watchers reached"), { code: "ENOSPC" });
      return recursive;
    }, 10);
    vi.spyOn(daemon, "log").mockImplementation(() => {});
    const runtime = createRuntime(root);
    daemon.runtimes.set(root, runtime);

    daemon.watchRepository(runtime);
    expect(calls).toEqual([true, false]);
    expect(runtime.watcher).toBeNull();
    expect(runtime.watchRetryTimer).toBeDefined();
    exhausted = false;

    await vi.waitFor(() => expect(runtime.watcher).toBe(recursive));
    expect(calls).toEqual([true, false, true]);
  });

  it("queues a debounced refresh for every reported change outside ignored paths", () => {
    const root = createRepository(["src/index.ts"]);
    let listener: ((eventType: string, filename: string | Buffer | null) => void) | undefined;
    const watcher = Object.assign(new EventEmitter(), { close: vi.fn(), ref: vi.fn(), unref: vi.fn() });
    const daemon = createDaemon((_target, _options, watchListener) => {
      listener = watchListener;
      return watcher;
    });
    const requestRefresh = vi.spyOn(daemon, "requestRefresh").mockImplementation(() => {});
    const runtime = createRuntime(root);
    daemon.watchRepository(runtime);

    listener?.("change", path.join("node_modules", "pkg", "index.js"));
    expect(requestRefresh).not.toHaveBeenCalled();
    listener?.("change", path.join("src", "index.ts"));
    listener?.("rename", null);

    expect(requestRefresh.mock.calls).toEqual([
      [runtime, true],
      [runtime, true],
    ]);
  });
});
