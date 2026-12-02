import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  agentDir: "",
  options: undefined as unknown,
  start: vi.fn(async () => {}),
  stop: vi.fn(async () => {}),
}));

vi.mock("../src/config.ts", () => ({
  getAgentDir: () => mocks.agentDir,
}));

vi.mock("../src/core/indexing-daemon.ts", () => ({
  IndexingDaemon: function MockIndexingDaemon(options: unknown) {
    mocks.options = options;
    return { start: mocks.start, stop: mocks.stop };
  },
}));

import { createIndexingDaemonOptions, isIndexingServiceEnabled } from "../src/core/indexing-daemon-config.ts";
import { computeIndexingRuntimeConfigFingerprint } from "../src/core/indexing-runtime-config.ts";
import { IndexingTrayManager } from "../src/core/indexing-tray-manager.ts";
import { runIndexingService } from "../src/indexing-service-daemon.ts";

let temporaryDirectory: string | undefined;

afterEach(() => {
  vi.restoreAllMocks();
  mocks.start.mockClear();
  mocks.stop.mockClear();
  mocks.options = undefined;
  if (temporaryDirectory) fs.rmSync(temporaryDirectory, { force: true, recursive: true });
  temporaryDirectory = undefined;
});

function createAgentDir(): string {
  temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "p-indexing-runtime-"));
  mocks.agentDir = temporaryDirectory;
  fs.writeFileSync(
    path.join(temporaryDirectory, "code-rag.json"),
    `${JSON.stringify({
      qdrantBinary: "/opt/qdrant",
      qdrantUrl: "http://127.0.0.1:7444",
      qdrantDataDirectory: "/var/lib/p-qdrant",
      qdrantStartupTimeoutMs: 345_000,
      pythonExecutable: "/opt/p-indexing/bin/python",
      embeddingModel: "Qwen/Qwen3-Embedding-0.6B",
      embeddingStartupTimeoutMs: 600_000,
      collectionPrefix: "custom_chunks",
    })}\n`,
  );
  return temporaryDirectory;
}

describe("indexing runtime startup", () => {
  it("builds daemon options from code-rag.json", () => {
    const agentDir = createAgentDir();

    expect(createIndexingDaemonOptions(agentDir)).toEqual({
      agentDir,
      qdrantBinary: "/opt/qdrant",
      qdrantUrl: "http://127.0.0.1:7444",
      qdrantDataDirectory: "/var/lib/p-qdrant",
      qdrantStartupTimeoutMs: 345_000,
      qdrantApiKey: undefined,
      collectionPrefix: "custom_chunks",
      pythonExecutable: "/opt/p-indexing/bin/python",
      embeddingModel: "Qwen/Qwen3-Embedding-0.6B",
      embeddingConfigPath: path.join(agentDir, "code-rag.json"),
      embeddingStartupTimeoutMs: 600_000,
      useDenseEmbeddings: true,
    });
  });

  it("disables dense embedding startup for fast BM25 mode", () => {
    const agentDir = createAgentDir();
    const configPath = path.join(agentDir, "code-rag.json");
    const config = JSON.parse(fs.readFileSync(configPath, "utf8")) as Record<string, unknown>;
    fs.writeFileSync(configPath, `${JSON.stringify({ ...config, searchMode: "bm25-only" })}\n`);

    expect(createIndexingDaemonOptions(agentDir).useDenseEmbeddings).toBe(false);
  });

  it("loads qdrantApiKey from code-rag.json when configured", () => {
    const agentDir = createAgentDir();
    const configPath = path.join(agentDir, "code-rag.json");
    const config = JSON.parse(fs.readFileSync(configPath, "utf8")) as Record<string, unknown>;
    fs.writeFileSync(configPath, `${JSON.stringify({ ...config, qdrantApiKey: "daemon-secret-key" })}\n`);

    expect(createIndexingDaemonOptions(agentDir).qdrantApiKey).toBe("daemon-secret-key");
  });

  it("fingerprints runtime configuration independently of JSON key order", () => {
    const agentDir = createAgentDir();
    const configPath = path.join(agentDir, "code-rag.json");
    const config = JSON.parse(fs.readFileSync(configPath, "utf8")) as Record<string, unknown>;
    const initial = computeIndexingRuntimeConfigFingerprint(agentDir);
    fs.writeFileSync(configPath, `${JSON.stringify(Object.fromEntries(Object.entries(config).reverse()))}\n`);

    expect(computeIndexingRuntimeConfigFingerprint(agentDir)).toBe(initial);

    fs.writeFileSync(configPath, `${JSON.stringify({ ...config, searchMode: "bm25-only" })}\n`);
    expect(computeIndexingRuntimeConfigFingerprint(agentDir)).not.toBe(initial);
  });

  it("passes config-derived options to the daemon", async () => {
    const agentDir = createAgentDir();
    let terminate: (() => void) | undefined;
    vi.spyOn(process, "once").mockImplementation(((event: string, listener: () => void) => {
      if (event === "SIGTERM") terminate = listener;
      return process;
    }) as typeof process.once);

    const running = runIndexingService();
    await vi.waitFor(() => expect(mocks.start).toHaveBeenCalledOnce());
    expect(mocks.options).toEqual({
      ...createIndexingDaemonOptions(agentDir),
      trayManager: expect.any(IndexingTrayManager),
    });
    expect(terminate).toBeDefined();
    terminate?.();
    await running;

    expect(mocks.stop).toHaveBeenCalledWith({ graceful: false });
  });

  describe("serviceEnabled config and startup guard", () => {
    it("allows serviceEnabled true and false in createIndexingDaemonOptions without config validation failure", () => {
      const agentDir = createAgentDir();
      const configPath = path.join(agentDir, "code-rag.json");
      const config = JSON.parse(fs.readFileSync(configPath, "utf8")) as Record<string, unknown>;

      fs.writeFileSync(configPath, `${JSON.stringify({ ...config, serviceEnabled: true })}\n`);
      expect(createIndexingDaemonOptions(agentDir).agentDir).toBe(agentDir);

      fs.writeFileSync(configPath, `${JSON.stringify({ ...config, serviceEnabled: false })}\n`);
      expect(createIndexingDaemonOptions(agentDir).agentDir).toBe(agentDir);
    });

    it("treats missing, default, true, and malformed code-rag.json as enabled and false as disabled", () => {
      const missingDir = fs.mkdtempSync(path.join(os.tmpdir(), "p-indexing-enabled-"));
      try {
        expect(isIndexingServiceEnabled(missingDir)).toBe(true);
        const configPath = path.join(missingDir, "code-rag.json");
        fs.writeFileSync(configPath, "{}\n");
        expect(isIndexingServiceEnabled(missingDir)).toBe(true);
        fs.writeFileSync(configPath, `${JSON.stringify({ serviceEnabled: true })}\n`);
        expect(isIndexingServiceEnabled(missingDir)).toBe(true);
        fs.writeFileSync(configPath, `${JSON.stringify({ serviceEnabled: false })}\n`);
        expect(isIndexingServiceEnabled(missingDir)).toBe(false);
        fs.writeFileSync(configPath, "{ invalid json");
        expect(isIndexingServiceEnabled(missingDir)).toBe(true);
      } finally {
        fs.rmSync(missingDir, { force: true, recursive: true });
      }
    });

    it("skips starting the daemon, starts only the macOS tray, marks status stopped, and releases lock when serviceEnabled is false", async () => {
      const agentDir = createAgentDir();
      const configPath = path.join(agentDir, "code-rag.json");
      const config = JSON.parse(fs.readFileSync(configPath, "utf8")) as Record<string, unknown>;
      fs.writeFileSync(configPath, `${JSON.stringify({ ...config, serviceEnabled: false })}\n`);
      const statusPath = path.join(agentDir, "indexing-service-status.json");
      fs.writeFileSync(
        statusPath,
        `${JSON.stringify({ pid: 999, running: true, startedAt: "2026-11-22T00:00:00Z", updatedAt: "2026-11-22T00:00:00Z", repos: [] })}\n`,
      );
      const trayStart = vi.spyOn(IndexingTrayManager.prototype, "start").mockReturnValue(true);

      await runIndexingService({ platform: "darwin" });

      expect(trayStart).toHaveBeenCalledOnce();
      expect(mocks.start).not.toHaveBeenCalled();
      expect(fs.existsSync(path.join(agentDir, "indexing-service", "daemon.lock"))).toBe(false);
      const status = JSON.parse(fs.readFileSync(statusPath, "utf8")) as { running: boolean; updatedAt: string };
      expect(status.running).toBe(false);
      expect(status.updatedAt).not.toBe("2026-11-22T00:00:00Z");
      if (process.platform !== "win32") {
        expect(fs.statSync(statusPath).mode & 0o777).toBe(0o600);
      }

      // On Linux the tray is a daemon child under systemd, so early exit must not spawn it.
      trayStart.mockClear();
      await runIndexingService({ platform: "linux" });
      expect(trayStart).not.toHaveBeenCalled();
    });

    it("refuses to alter status or start a tray when another daemon holds daemon.lock", async () => {
      const agentDir = createAgentDir();
      const configPath = path.join(agentDir, "code-rag.json");
      const config = JSON.parse(fs.readFileSync(configPath, "utf8")) as Record<string, unknown>;
      fs.writeFileSync(configPath, `${JSON.stringify({ ...config, serviceEnabled: false })}\n`);
      const lockPath = path.join(agentDir, "indexing-service", "daemon.lock");
      fs.mkdirSync(path.dirname(lockPath), { recursive: true });
      fs.writeFileSync(lockPath, JSON.stringify({ pid: process.pid, token: "active-daemon" }));
      const statusPath = path.join(agentDir, "indexing-service-status.json");
      fs.writeFileSync(statusPath, JSON.stringify({ pid: process.pid, running: true }));
      const trayStart = vi.spyOn(IndexingTrayManager.prototype, "start").mockReturnValue(true);

      await expect(runIndexingService({ platform: "darwin" })).rejects.toThrow(
        `already running with pid ${process.pid}`,
      );
      expect(trayStart).not.toHaveBeenCalled();
      expect((JSON.parse(fs.readFileSync(statusPath, "utf8")) as { running: boolean }).running).toBe(true);
    });

    it("handles absent, already-stopped, non-object, and malformed status files when serviceEnabled is false", async () => {
      const agentDir = createAgentDir();
      const configPath = path.join(agentDir, "code-rag.json");
      const config = JSON.parse(fs.readFileSync(configPath, "utf8")) as Record<string, unknown>;
      fs.writeFileSync(configPath, `${JSON.stringify({ ...config, serviceEnabled: false })}\n`);
      const statusPath = path.join(agentDir, "indexing-service-status.json");
      const trayStart = vi.spyOn(IndexingTrayManager.prototype, "start").mockReturnValue(true);

      // Absent status file: does not create one.
      await runIndexingService({ platform: "darwin" });
      expect(fs.existsSync(statusPath)).toBe(false);

      // Already stopped: leaves file content untouched.
      const alreadyStopped = `${JSON.stringify({ pid: 999, running: false, updatedAt: "2026-11-22T00:00:00Z" })}\n`;
      fs.writeFileSync(statusPath, alreadyStopped);
      await runIndexingService({ platform: "darwin" });
      expect(fs.readFileSync(statusPath, "utf8")).toBe(alreadyStopped);

      // Non-object JSON (array): ignored without throwing.
      fs.writeFileSync(statusPath, "[]\n");
      await runIndexingService({ platform: "darwin" });
      expect(fs.readFileSync(statusPath, "utf8")).toBe("[]\n");

      // Malformed JSON: ignored without throwing.
      fs.writeFileSync(statusPath, "{ broken");
      await runIndexingService({ platform: "darwin" });
      expect(fs.readFileSync(statusPath, "utf8")).toBe("{ broken");

      expect(trayStart).toHaveBeenCalledTimes(4);
      expect(mocks.start).not.toHaveBeenCalled();
    });
  });
});
