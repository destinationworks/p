import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { CodeRagService } from "@dst0/p-code-index";
import { afterEach, describe, expect, it, vi } from "vitest";
import { enableIndexingForRepo, INDEXED_REPOS_FILE, loadIndexedRepos } from "../src/core/indexed-repos.ts";
import { removeStaleIndexingTempFiles } from "../src/core/indexing-daemon/helpers.ts";
import { IndexingDaemon } from "../src/core/indexing-daemon.ts";
import { INDEXING_SERVICE_STATUS_FILE } from "../src/core/indexing-service.ts";

const DEAD_PID = 2_147_483_000;
const temporaryDirectories: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const directory of temporaryDirectories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

function createFixture(): { agentDir: string; repo: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "p-indexed-repos-tmp-"));
  temporaryDirectories.push(root);
  const agentDir = path.join(root, "agent");
  const repo = path.join(root, "repo");
  fs.mkdirSync(agentDir, { recursive: true });
  fs.mkdirSync(path.join(repo, ".git"), { recursive: true });
  fs.writeFileSync(path.join(repo, ".git", "HEAD"), "ref: refs/heads/main\n");
  return { agentDir, repo };
}

function registryTempName(pid: number, timestamp = 1_791_589_027_679): string {
  return `${INDEXED_REPOS_FILE}.${pid}.${timestamp}.tmp`;
}

function entries(agentDir: string): string[] {
  return fs.readdirSync(agentDir).sort();
}

function thrownCode(action: () => unknown): unknown {
  try {
    action();
  } catch (error) {
    return error instanceof Error ? Reflect.get(error, "code") : error;
  }
  throw new Error("expected the action to throw");
}

describe("indexed repository registry temporary files", () => {
  it("removes its temporary file and reports the failure when the rename fails", () => {
    const { agentDir, repo } = createFixture();
    // A directory at the registry path makes rename(file, directory) fail on Linux and macOS.
    fs.mkdirSync(path.join(agentDir, INDEXED_REPOS_FILE, "occupied"), { recursive: true });

    // The caller must see the rename failure itself, not an error from removing the temporary file.
    expect(thrownCode(() => enableIndexingForRepo(repo, agentDir))).toMatch(/^(EISDIR|ENOTEMPTY|EEXIST|EPERM)$/);

    expect(entries(agentDir)).toEqual([INDEXED_REPOS_FILE]);
  });

  it("keeps the original error when removing the temporary file also fails", () => {
    const { agentDir, repo } = createFixture();
    vi.spyOn(fs, "renameSync").mockImplementation(() => {
      throw Object.assign(new Error("EXDEV: cross-device link not permitted, rename"), { code: "EXDEV" });
    });
    const removal = vi.spyOn(fs, "rmSync").mockImplementation(() => {
      throw Object.assign(new Error("EACCES: permission denied, unlink"), { code: "EACCES" });
    });

    expect(thrownCode(() => enableIndexingForRepo(repo, agentDir))).toBe("EXDEV");
    expect(removal).toHaveBeenCalledWith(expect.stringMatching(/indexed-repos\.json\.\d+\.\d+\.tmp$/), { force: true });
  });

  it("removes a partially written temporary file when the disk fills during the write", () => {
    const { agentDir, repo } = createFixture();
    const realWriteFileSync = fs.writeFileSync;
    vi.spyOn(fs, "writeFileSync").mockImplementation((file, _data, options) => {
      realWriteFileSync(file, "", options);
      throw Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });
    });

    expect(() => enableIndexingForRepo(repo, agentDir)).toThrow("ENOSPC");

    expect(entries(agentDir)).toEqual([]);
  });

  it("leaves only the committed registry after a successful write", () => {
    const { agentDir, repo } = createFixture();

    enableIndexingForRepo(repo, agentDir);

    expect(entries(agentDir)).toEqual([INDEXED_REPOS_FILE]);
    expect(loadIndexedRepos(agentDir).map((entry) => entry.decision)).toEqual(["enabled"]);
  });

  it("removes registry and status temporary files of gone writers and keeps live ones", async () => {
    const { agentDir } = createFixture();
    const liveWriter = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60_000)"], { stdio: "ignore" });
    const livePid = liveWriter.pid ?? 0;
    const stale = [registryTempName(DEAD_PID), `${INDEXING_SERVICE_STATUS_FILE}.${DEAD_PID}.tmp`];
    const kept = [
      INDEXED_REPOS_FILE,
      registryTempName(process.pid),
      registryTempName(livePid),
      `${INDEXED_REPOS_FILE}.bak`,
      `${INDEXED_REPOS_FILE}.${DEAD_PID}.tmp`,
      `${INDEXED_REPOS_FILE}.${DEAD_PID}.12x.tmp`,
      `other.json.${DEAD_PID}.1.tmp`,
    ];
    for (const name of [...kept, ...stale]) fs.writeFileSync(path.join(agentDir, name), "{}");

    try {
      expect(livePid).toBeGreaterThan(0);
      expect(removeStaleIndexingTempFiles(agentDir).sort()).toEqual([...stale].sort());
      expect(entries(agentDir)).toEqual([...kept].sort());
    } finally {
      liveWriter.kill();
      await once(liveWriter, "exit");
    }
  });

  it("clears a stale registry temporary file when the daemon starts and keeps the registry", async () => {
    const { agentDir, repo } = createFixture();
    enableIndexingForRepo(repo, agentDir);
    const stale = path.join(agentDir, registryTempName(DEAD_PID));
    fs.writeFileSync(stale, '{"schemaVersion":3,"repos":[]}\n');
    const logs = vi.spyOn(console, "log").mockImplementation(() => {});
    const daemon = createDaemon(agentDir);

    try {
      await daemon.start();
      expect(fs.existsSync(stale)).toBe(false);
      expect(loadIndexedRepos(agentDir).map((entry) => entry.decision)).toEqual(["enabled"]);
      expect(logs.mock.calls.flat().join("\n")).toContain(
        `Removed stale temporary files: ${registryTempName(DEAD_PID)}`,
      );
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
