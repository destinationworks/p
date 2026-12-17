#!/usr/bin/env node

import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  CodeRagError,
  loadWorkspaceCodeRagSettings,
  resolveQdrantEndpoint,
  WorkspaceCodeRagService,
} from "../packages/code-index/dist/index.js";
import { createSemanticSearchToolDefinition } from "../packages/coding-agent/dist/core/tools/semantic-search.js";
import { TRANSIENT_EMBEDDING_UNAVAILABLE_EXIT_CODE } from "./indexing-semantic-smoke-runner.js";
import { isTransientEmbeddingResourceError } from "./indexing-service-health.js";

const TRANSIENT_EMBEDDING_ERROR_CODES = new Set([
  "RAG_BACKEND_UNAVAILABLE",
  "RAG_EMBEDDING_SERVER_DOWN",
  "RAG_EMBEDDING_SERVER_ERROR",
  "RAG_NETWORK_ERROR",
]);
const NON_TRANSIENT_INSTALL_ERROR_PATTERN =
  /\b(?:ModuleNotFoundError|ImportError|SyntaxError|IndentationError|NameError|AttributeError|TypeError|FileNotFoundError|PermissionError|ENOENT|EACCES|SIGSEGV|SIGABRT)\b|sentence-transformers not installed|Failed to start embedding server/i;
const TRANSIENT_REMOTE_OR_STARTUP_BUSY_PATTERN =
  /remote embedding|orchestrator embeddings|failed to start within timeout|is occupied but did not become ready/i;

function listenLoopback(port) {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve(server));
  });
}

function closeServer(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

/**
 * QdrantServerManager binds both http_port (port) and grpc_port (port + 1),
 * so an isolated smoke instance needs an adjacent free loopback port pair.
 */
export async function allocateLoopbackPortPair(maxAttempts = 64) {
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const httpServer = await listenLoopback(0);
    const address = httpServer.address();
    const httpPort = address && typeof address !== "string" ? address.port : 0;
    if (httpPort <= 0 || httpPort >= 65_535) {
      await closeServer(httpServer);
      continue;
    }
    const grpcPort = httpPort + 1;
    let grpcServer;
    try {
      grpcServer = await listenLoopback(grpcPort);
    } catch {
      await closeServer(httpServer);
      continue;
    }
    await Promise.all([closeServer(grpcServer), closeServer(httpServer)]);
    return { httpPort, grpcPort };
  }
  throw new Error("Unable to allocate an adjacent loopback port pair for semantic-search smoke");
}

export function buildIsolatedSmokeSettings({
  workspaceRoot,
  dataDirectory,
  userConfigPath,
  temporaryDirectory,
  portPair,
  baseSettings,
}) {
  const baseExplicit = { enabled: true, autoRefresh: false };
  const resolvedBase =
    baseSettings ??
    loadWorkspaceCodeRagSettings({
      workspaceRoot,
      dataDirectory,
      userConfigPath,
      settings: baseExplicit,
    });
  const qdrantEndpoint = resolveQdrantEndpoint(resolvedBase.qdrantUrl, resolvedBase.remoteBackendsAllowed);
  if (qdrantEndpoint.kind !== "managed-local") {
    return baseExplicit;
  }
  return {
    ...baseExplicit,
    qdrantDataDirectory: path.join(temporaryDirectory, "qdrant"),
    qdrantUrl: `http://127.0.0.1:${portPair.httpPort}`,
    qdrantApiKey: undefined,
  };
}

export function isTransientSmokeEmbeddingError(error, resolvedSettings, service) {
  if (service?.configurationError) return false;
  if (!(error instanceof CodeRagError) || !TRANSIENT_EMBEDDING_ERROR_CODES.has(error.code)) return false;
  const message = error.message ?? "";
  if (/\bqdrant\b/i.test(message) || NON_TRANSIENT_INSTALL_ERROR_PATTERN.test(message)) return false;
  if (isTransientEmbeddingResourceError(message)) return true;
  const hasRemoteEmbedding =
    typeof resolvedSettings?.remoteEmbeddingUrl === "string" && resolvedSettings.remoteEmbeddingUrl.trim().length > 0;
  return hasRemoteEmbedding && TRANSIENT_REMOTE_OR_STARTUP_BUSY_PATTERN.test(message);
}

export async function runSmoke() {
  const agentDir = process.env.P_CODING_AGENT_DIR ?? path.join(os.homedir(), ".p", "agent");
  const configPath = path.join(agentDir, "code-rag.json");
  const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "p-code-index-smoke-"));
  const workspaceRoot = path.join(temporaryDirectory, "repository");
  const dataDirectory = path.join(temporaryDirectory, "data");
  let collection;
  let service;
  let resolvedSettings;

  try {
    fs.mkdirSync(path.join(workspaceRoot, ".git"), { recursive: true });
    fs.writeFileSync(
      path.join(workspaceRoot, "telemetry.ts"),
      [
        "export function normalizeSatelliteTelemetry(reading) {",
        "  // Normalize orbital sensor readings before archival.",
        "  return { ...reading, normalizedForArchive: true };",
        "}",
        "",
      ].join("\n"),
    );

    const baseExplicit = { enabled: true, autoRefresh: false };
    const baseSettings = loadWorkspaceCodeRagSettings({
      workspaceRoot,
      dataDirectory,
      userConfigPath: configPath,
      settings: baseExplicit,
    });
    const qdrantEndpoint = resolveQdrantEndpoint(baseSettings.qdrantUrl, baseSettings.remoteBackendsAllowed);
    const portPair = qdrantEndpoint.kind === "managed-local" ? await allocateLoopbackPortPair() : undefined;
    const explicitSettings = buildIsolatedSmokeSettings({
      workspaceRoot,
      dataDirectory,
      userConfigPath: configPath,
      temporaryDirectory,
      portPair,
      baseSettings,
    });
    service = new WorkspaceCodeRagService({
      workspaceRoot,
      dataDirectory,
      userConfigPath: configPath,
      settings: explicitSettings,
    });
    resolvedSettings = service.settings;

    const rebuilt = await service.rebuild();
    collection = rebuilt.status.collection;
    if (rebuilt.status.state !== "ready" || !collection) {
      throw new Error(`real index rebuild ended in state ${rebuilt.status.state}`);
    }
    const tool = createSemanticSearchToolDefinition(workspaceRoot, service);
    const result = await tool.execute("installed-code-index-smoke", {
      query: "where are satellite readings normalized before archival",
      freshness: "allow_stale",
    });
    if (result.details?.error) {
      throw new CodeRagError(result.details.error.code, result.details.error.message);
    }
    const matches = result.details?.response?.results ?? [];
    if (!matches.some((match) => match.path === "telemetry.ts")) {
      throw new Error("semantic search did not retrieve telemetry.ts from the real index");
    }
    console.log(`Real semantic-search smoke passed (${matches.length} result${matches.length === 1 ? "" : "s"})`);
  } catch (error) {
    if (isTransientSmokeEmbeddingError(error, resolvedSettings, service)) {
      console.warn(
        `Skipping semantic-search smoke due to transient embedding backend unavailability: ${error.message}`,
      );
      process.exitCode = TRANSIENT_EMBEDDING_UNAVAILABLE_EXIT_CODE;
      return;
    }
    throw error;
  } finally {
    try {
      if (collection && service && resolvedSettings) {
        await deleteSmokeCollection(collection, service, resolvedSettings);
      }
    } finally {
      try {
        await service?.dispose();
      } finally {
        fs.rmSync(temporaryDirectory, { recursive: true, force: true });
      }
    }
  }
}

async function deleteSmokeCollection(collectionName, service, resolvedSettings) {
  try {
    const apiKey = service.settings?.qdrantApiKey ?? resolvedSettings.qdrantApiKey;
    const headers = {};
    if (apiKey) {
      headers["api-key"] = apiKey;
    }
    const response = await fetch(
      `${resolvedSettings.qdrantUrl.replace(/\/$/, "")}/collections/${encodeURIComponent(collectionName)}`,
      {
        method: "DELETE",
        headers: Object.keys(headers).length > 0 ? headers : undefined,
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!response.ok && response.status !== 404) {
      console.warn(`Could not remove semantic-search smoke collection: HTTP ${response.status}`);
    }
  } catch (error) {
    console.warn(
      `Could not remove semantic-search smoke collection: ${error instanceof Error ? error.message : error}`,
    );
  }
}

function resolveInvokedUrl(argvPath) {
  if (!argvPath) return undefined;
  try {
    return pathToFileURL(fs.realpathSync(argvPath)).href;
  } catch {
    return pathToFileURL(path.resolve(argvPath)).href;
  }
}

if (resolveInvokedUrl(process.argv[1]) === import.meta.url) {
  await runSmoke();
}
