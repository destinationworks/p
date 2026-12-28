import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { computeIndexingRuntimeConfigFingerprint } from "../packages/coding-agent/dist/core/indexing-runtime-config.js";
import {
  assertIndexingServiceRuntime,
  computeIndexingServiceReadyTimeoutMs,
  isIndexingServiceReady,
  isRemoteEmbeddingConfigured,
  isTransientEmbeddingResourceError,
  waitForIndexingServiceReady,
} from "./indexing-service-health.js";
import { canReuseIndexingService } from "./indexing-service-reuse.js";

test("installed service readiness covers sequential configured backend startup budgets", () => {
  assert.equal(
    computeIndexingServiceReadyTimeoutMs({
      searchMode: "hybrid",
      qdrantStartupTimeoutMs: 120_000,
      embeddingStartupTimeoutMs: 600_000,
    }),
    780_000,
  );
});

test("BM25-only readiness excludes the unused embedding startup budget", () => {
  assert.equal(
    computeIndexingServiceReadyTimeoutMs({
      searchMode: "bm25-only",
      qdrantStartupTimeoutMs: 120_000,
      embeddingStartupTimeoutMs: 600_000,
    }),
    180_000,
  );
});

test("installed service readiness uses safe defaults for absent or invalid budgets", () => {
  assert.equal(computeIndexingServiceReadyTimeoutMs({}), 660_000);
  assert.equal(
    computeIndexingServiceReadyTimeoutMs({
      qdrantStartupTimeoutMs: -1,
      embeddingStartupTimeoutMs: "invalid",
    }),
    660_000,
  );
});

test("installed service must report the exact committed runtime before activation", (context) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "p-service-runtime-")));
  const agentDir = path.join(root, "agent");
  const installed = path.join(root, "installed");
  const oldRuntime = path.join(root, "old-runtime");
  fs.mkdirSync(agentDir);
  fs.mkdirSync(installed);
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const expectedDaemon = path.join(installed, "packages", "coding-agent", "dist", "indexing-service-daemon.js");
  const statusPath = path.join(agentDir, "indexing-service-status.json");
  const writeStatus = (runtimeRoot, daemonPath) => fs.writeFileSync(statusPath, JSON.stringify({
    running: true,
    runtimeProvenance: { runtimeRoot, daemonPath },
  }));

  writeStatus(oldRuntime, path.join(oldRuntime, "packages", "coding-agent", "dist", "indexing-service-daemon.js"));
  assert.throws(() => assertIndexingServiceRuntime(agentDir, installed), /runtime/i);
  writeStatus(installed, path.join(oldRuntime, "packages", "coding-agent", "dist", "indexing-service-daemon.js"));
  assert.throws(() => assertIndexingServiceRuntime(agentDir, installed), /runtime/i);
  writeStatus(installed, expectedDaemon);
  assert.doesNotThrow(() => assertIndexingServiceRuntime(agentDir, installed));
});

test("skips readiness wait and runtime check when serviceEnabled is false", async (context) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "p-service-disabled-")));
  const agentDir = path.join(root, "agent");
  const installed = path.join(root, "installed");
  fs.mkdirSync(agentDir);
  fs.mkdirSync(installed);
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(agentDir, "code-rag.json"), JSON.stringify({ serviceEnabled: false }));

  await waitForIndexingServiceReady(agentDir, 50);
  assert.doesNotThrow(() => assertIndexingServiceRuntime(agentDir, installed));
});

test("treats daemon as ready when remote embedding is configured even while remote GPU is busy and local health is absent", () => {
  assert.equal(
    isRemoteEmbeddingConfigured({ remoteBackendsAllowed: true, remoteEmbeddingUrl: "https://127.0.0.1:11450" }),
    true,
  );
  assert.equal(
    isRemoteEmbeddingConfigured({ remoteBackendsAllowed: false, remoteEmbeddingUrl: "https://127.0.0.1:11450" }),
    false,
  );
  assert.equal(isRemoteEmbeddingConfigured({ remoteBackendsAllowed: true, remoteEmbeddingUrl: "   " }), false);
  assert.equal(isRemoteEmbeddingConfigured(undefined), false);
  const status = {
    pid: process.pid,
    running: true,
    runtimeConfigFingerprint: "fp-1",
    repos: [{ state: "updating" }, { state: "error", lastError: "Remote embedding server 503" }],
  };
  assert.equal(
    isIndexingServiceReady({
      configuredDevice: "cpu",
      denseEmbeddings: true,
      expectedFingerprint: "fp-1",
      health: undefined,
      remoteEmbeddingConfigured: true,
      status,
    }),
    true,
  );
  assert.equal(
    isIndexingServiceReady({
      configuredDevice: "cpu",
      denseEmbeddings: true,
      expectedFingerprint: "fp-1",
      health: { status: "loading", requestedBackend: "cpu", selectedBackend: "cpu", fallbackOccurred: false },
      remoteEmbeddingConfigured: true,
      status,
    }),
    false,
  );
  assert.equal(
    isIndexingServiceReady({
      configuredDevice: "cpu",
      denseEmbeddings: true,
      expectedFingerprint: "fp-1",
      health: undefined,
      remoteEmbeddingConfigured: true,
      status: {
        ...status,
        repos: [
          {
            state: "error",
            lastError: "Embedding server exited before readiness (code 1, signal null): ModuleNotFoundError: torch",
          },
        ],
      },
    }),
    false,
  );
  assert.equal(
    isIndexingServiceReady({
      configuredDevice: "cpu",
      denseEmbeddings: true,
      expectedFingerprint: "fp-1",
      health: undefined,
      remoteEmbeddingConfigured: false,
      status,
    }),
    false,
  );
  for (const transientError of [
    "Embedding server exited before readiness: insufficient system memory",
    "Embedding server exited before readiness: insufficient accelerator and system memory",
    "Embedding server exited before readiness: apple-ane memory headroom is below the safety reserve",
    "Embedding server exited before readiness: mps memory pressure crossed the safety reserve",
    "Embedding server exited before readiness (code null, signal SIGKILL)",
    "Embedding server exited before readiness: MemoryError",
  ]) {
    assert.equal(isTransientEmbeddingResourceError(transientError), true, transientError);
    assert.equal(
      isIndexingServiceReady({
        configuredDevice: "cpu",
        denseEmbeddings: true,
        expectedFingerprint: "fp-1",
        health: undefined,
        remoteEmbeddingConfigured: false,
        status: { ...status, repos: [{ state: "error", lastError: transientError }] },
      }),
      true,
      transientError,
    );
  }
  assert.equal(isTransientEmbeddingResourceError("ModuleNotFoundError: torch"), false);
  assert.equal(
    isIndexingServiceReady({
      configuredDevice: "cpu",
      denseEmbeddings: true,
      expectedFingerprint: "fp-1",
      health: undefined,
      remoteEmbeddingConfigured: false,
      status: {
        ...status,
        repos: [{ state: "error", lastError: "Embedding server exited before readiness: ModuleNotFoundError" }],
      },
    }),
    false,
  );
  const runtimeProvenance = {
    daemonPath: "/opt/p-current/packages/coding-agent/dist/indexing-service-daemon.js",
    runtimeRoot: "/opt/p-current",
  };
  assert.equal(
    canReuseIndexingService({
      configuredDevice: "cpu",
      denseEmbeddings: true,
      health: undefined,
      newIndexingVersion: "v1",
      newRuntimeConfigFingerprint: "fp-1",
      newRuntimeProvenance: runtimeProvenance,
      remoteEmbeddingConfigured: true,
      status: { ...status, indexingVersion: "v1", runtimeProvenance },
    }),
    true,
  );
});

test("waitForIndexingServiceReady resolves for remote-embedding configs without a local embedding server", async (context) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "p-service-remote-ready-")));
  const agentDir = path.join(root, "agent");
  fs.mkdirSync(agentDir);
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  context.mock.method(globalThis, "fetch", async () => {
    throw new Error("ECONNREFUSED");
  });
  fs.writeFileSync(
    path.join(agentDir, "code-rag.json"),
    JSON.stringify({
      remoteBackendsAllowed: true,
      remoteEmbeddingUrl: "https://127.0.0.1:11450",
      remoteEmbeddingModel: "mini-pc-2-rx6800/qwen3-embedding-0.6b",
      embeddingDevice: "cpu",
    }),
  );
  const fingerprint = computeIndexingRuntimeConfigFingerprint(agentDir);
  fs.writeFileSync(
    path.join(agentDir, "indexing-service-status.json"),
    JSON.stringify({
      running: true,
      pid: process.pid,
      runtimeConfigFingerprint: fingerprint,
      repos: [{ state: "updating" }],
    }),
  );

  await waitForIndexingServiceReady(agentDir, 2_000);
});
