import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { CodeRagService } from "@dst0/p-code-index";
import { afterEach, describe, expect, it, vi } from "vitest";
import { removeStaleIndexingTempFiles } from "../src/core/indexing-daemon/helpers.ts";
import { IndexingDaemon } from "../src/core/indexing-daemon.ts";
import { INDEXING_SERVICE_STATUS_FILE, writeIndexingServiceStatus } from "../src/core/indexing-service.ts";

const DEAD_PID = 2_147_483_000;
const temporaryDirectories: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const directory of temporaryDirectories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

function createAgentDir(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "p-index-status-tmp-"));
  temporaryDirectories.push(root);
  const agentDir = path.join(root, "agent");
  fs.mkdirSync(agentDir, { recursive: true });
  return agentDir;
}

function statusData() {
  const now = new Date().toISOString();
  return { pid: process.pid, running: true, startedAt: now, updatedAt: now, repos: [] };
}

function tempPath(agentDir: string, pid: number): string {
  return path.join(agentDir, `${INDEXING_SERVICE_STATUS_FILE}.${pid}.tmp`);
}

function agentDirEntries(agentDir: string): string[] {
  return fs.readdirSync(agentDir).sort();
}

describe("indexing status temporary files", () => {
  it("removes its temporary file and reports the failure when the rename fails", () => {
    const agentDir = createAgentDir();
    // A directory at the status path makes rename(file, directory) fail on Linux and macOS.
    fs.mkdirSync(path.join(agentDir, INDEXING_SERVICE_STATUS_FILE, "occupied"), { recursive: true });

    expect(() => writeIndexingServiceStatus(agentDir, statusData())).toThrow();

    expect(fs.existsSync(tempPath(agentDir, process.pid))).toBe(false);
    expect(agentDirEntries(agentDir)).toEqual([INDEXING_SERVICE_STATUS_FILE]);
  });

  it("removes a partially written temporary file when the disk fills during the write", () => {
    const agentDir = createAgentDir();
    const realWriteFileSync = fs.writeFileSync;
    vi.spyOn(fs, "writeFileSync").mockImplementation((file, _data, options) => {
      realWriteFileSync(file, "", options);
      throw Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });
    });

    expect(() => writeIndexingServiceStatus(agentDir, statusData())).toThrow("ENOSPC");

    expect(agentDirEntries(agentDir)).toEqual([]);
  });

  it("keeps the original error when removing the temporary file also fails", () => {
    const agentDir = createAgentDir();
    vi.spyOn(fs, "renameSync").mockImplementation(() => {
      throw Object.assign(new Error("EXDEV: cross-device link not permitted, rename"), { code: "EXDEV" });
    });
    vi.spyOn(fs, "rmSync").mockImplementation(() => {
      throw Object.assign(new Error("EACCES: permission denied, unlink"), { code: "EACCES" });
    });

    expect(() => writeIndexingServiceStatus(agentDir, statusData())).toThrow("EXDEV");
  });

  it("leaves only the committed status file after a successful write", () => {
    const agentDir = createAgentDir();

    writeIndexingServiceStatus(agentDir, statusData());

    expect(agentDirEntries(agentDir)).toEqual([INDEXING_SERVICE_STATUS_FILE]);
    expect(JSON.parse(fs.readFileSync(path.join(agentDir, INDEXING_SERVICE_STATUS_FILE), "utf8")).pid).toBe(
      process.pid,
    );
  });

  it("removes only status temporary files left by processes that are gone", async () => {
    const agentDir = createAgentDir();
    const liveWriter = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60_000)"], { stdio: "ignore" });
    const livePid = liveWriter.pid ?? 0;
    const kept = [
      `${INDEXING_SERVICE_STATUS_FILE}.${process.pid}.tmp`,
      `${INDEXING_SERVICE_STATUS_FILE}.${livePid}.tmp`,
      `${INDEXING_SERVICE_STATUS_FILE}.bak`,
      `${INDEXING_SERVICE_STATUS_FILE}.12x.tmp`,
      `indexed-repos.json.${DEAD_PID}.tmp`,
      INDEXING_SERVICE_STATUS_FILE,
    ];
    for (const name of [...kept, `${INDEXING_SERVICE_STATUS_FILE}.${DEAD_PID}.tmp`]) {
      fs.writeFileSync(path.join(agentDir, name), "{}");
    }

    try {
      expect(livePid).toBeGreaterThan(0);
      const removed = removeStaleIndexingTempFiles(agentDir);

      expect(removed).toEqual([`${INDEXING_SERVICE_STATUS_FILE}.${DEAD_PID}.tmp`]);
      expect(agentDirEntries(agentDir)).toEqual([...kept].sort());
    } finally {
      liveWriter.kill();
      await once(liveWriter, "exit");
    }
  });

  it("treats a missing agent directory as nothing to clean", () => {
    expect(removeStaleIndexingTempFiles(path.join(createAgentDir(), "missing"))).toEqual([]);
  });

  it("clears stale status temporary files when the daemon starts", async () => {
    const agentDir = createAgentDir();
    const stale = tempPath(agentDir, DEAD_PID);
    fs.writeFileSync(stale, "");
    const logs = vi.spyOn(console, "log").mockImplementation(() => {});
    const daemon = createDaemon(agentDir);

    try {
      await daemon.start();
      expect(fs.existsSync(stale)).toBe(false);
      expect(fs.existsSync(path.join(agentDir, INDEXING_SERVICE_STATUS_FILE))).toBe(true);
      expect(logs.mock.calls.flat().join("\n")).toContain(
        `Removed stale temporary files: ${INDEXING_SERVICE_STATUS_FILE}.${DEAD_PID}.tmp`,
      );
    } finally {
      await daemon.stop();
    }
  });

  it("starts and reports the error when the agent directory cannot be listed", async () => {
    const agentDir = createAgentDir();
    const stale = tempPath(agentDir, DEAD_PID);
    fs.writeFileSync(stale, "");
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const realReaddirSync = fs.readdirSync;
    vi.spyOn(fs, "readdirSync").mockImplementation(((directory: fs.PathLike, ...rest: unknown[]) => {
      if (String(directory) === agentDir) {
        throw Object.assign(new Error(`EACCES: permission denied, scandir '${agentDir}'`), { code: "EACCES" });
      }
      return (realReaddirSync as (...args: unknown[]) => unknown)(directory, ...rest);
    }) as typeof fs.readdirSync);
    const daemon = createDaemon(agentDir);

    try {
      await daemon.start();
      expect(errors.mock.calls.flat().join("\n")).toContain(
        "Could not clean stale temporary files: EACCES: permission denied",
      );
      expect(fs.existsSync(stale)).toBe(true);
      expect(fs.existsSync(path.join(agentDir, INDEXING_SERVICE_STATUS_FILE))).toBe(true);
    } finally {
      await daemon.stop();
    }
  });
});

function createDaemon(agentDir: string): IndexingDaemon {
  const service = { dispose: async () => {} } as unknown as CodeRagService;
  return new IndexingDaemon({
    agentDir,
    qdrantBinary: "unused",
    qdrantDataDirectory: path.join(agentDir, "qdrant"),
    pythonExecutable: "unused",
    embeddingModel: "unused",
    serviceFactory: () => service,
    ensureBackends: async () => {},
    disposeBackends: async () => {},
  });
}
