import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { CodeRagError, loadWorkspaceCodeRagSettings } from "../packages/code-index/dist/index.js";
import { TRANSIENT_EMBEDDING_UNAVAILABLE_EXIT_CODE } from "./indexing-semantic-smoke-runner.js";
import {
  allocateLoopbackPortPair,
  buildIsolatedSmokeSettings,
  isTransientSmokeEmbeddingError,
} from "./smoke-code-index.js";

const SMOKE_SCRIPT = fileURLToPath(new URL("./smoke-code-index.js", import.meta.url));

function runSmokeSubprocess(env, timeoutMs = 30_000) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SMOKE_SCRIPT], { env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`smoke subprocess timed out after ${timeoutMs}ms\n${stderr}`));
    }, timeoutMs);
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("close", (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr });
    });
  });
}

function writeFakeQdrantScript(scriptPath, recordPath) {
  fs.writeFileSync(
    scriptPath,
    [
      `#!${process.execPath}`,
      'import fs from "node:fs";',
      'import http from "node:http";',
      'const cfgPath = process.argv[process.argv.indexOf("--config-path") + 1];',
      'const cfg = fs.readFileSync(cfgPath, "utf8");',
      'const port = Number(/http_port:\\s*(\\d+)/.exec(cfg)?.[1] ?? 0);',
      'const storagePath = JSON.parse(/storage_path:\\s*(".*")/.exec(cfg)?.[1] ?? "\\"\\"");',
      'const apiKey = JSON.parse(/api_key:\\s*(".*")/.exec(cfg)?.[1] ?? "\\"\\"");',
      `fs.writeFileSync(${JSON.stringify(recordPath)}, JSON.stringify({ cfgPath, pid: process.pid, port, storagePath }));`,
      "const collections = new Set();",
      "const points = [];",
      "const server = http.createServer(async (req, res) => {",
      '  if (apiKey && req.headers["api-key"] !== apiKey) { res.writeHead(401); res.end(); return; }',
      '  const chunks = []; for await (const chunk of req) chunks.push(chunk);',
      '  const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};',
      '  const colMatch = /^\\/collections\\/([^/?]+)(?:\\/(.*))?$/.exec(req.url ?? "");',
      '  if (colMatch && !colMatch[2] && req.method === "PUT") collections.add(colMatch[1]);',
      '  if (colMatch && !colMatch[2] && req.method === "DELETE") collections.delete(colMatch[1]);',
      '  if (req.url?.includes("/points") && req.method === "PUT" && Array.isArray(body.points)) points.push(...body.points);',
      '  res.writeHead(200, { "content-type": "application/json" });',
      '  if (colMatch?.[2] === "exists") { res.end(JSON.stringify({ status: "ok", result: { exists: collections.has(colMatch[1]) } })); return; }',
      '  if (req.url?.includes("/points/search")) {',
      '    const scored = points.map((p) => ({ id: p.id, score: 1, payload: p.payload }));',
      '    res.end(JSON.stringify({ status: "ok", result: scored })); return;',
      "  }",
      '  res.end(JSON.stringify({ status: "ok", result: { collections: [], status: "completed" } }));',
      "});",
      'server.listen(port, "127.0.0.1");',
      'process.on("SIGTERM", () => { server.closeAllConnections?.(); server.close(() => process.exit(0)); });',
    ].join("\n"),
  );
  fs.chmodSync(scriptPath, 0o755);
}

test("allocateLoopbackPortPair returns two adjacent free loopback ports", async () => {
  const pair = await allocateLoopbackPortPair();
  assert.ok(Number.isInteger(pair.httpPort) && pair.httpPort > 0 && pair.httpPort < 65_535);
  assert.equal(pair.grpcPort, pair.httpPort + 1);
  const serverA = net.createServer();
  const serverB = net.createServer();
  try {
    await new Promise((resolve, reject) => serverA.once("error", reject).listen(pair.httpPort, "127.0.0.1", resolve));
    await new Promise((resolve, reject) => serverB.once("error", reject).listen(pair.grpcPort, "127.0.0.1", resolve));
  } finally {
    await Promise.all([
      new Promise((resolve) => serverA.close(resolve)),
      new Promise((resolve) => serverB.close(resolve)),
    ]);
  }
});

test("buildIsolatedSmokeSettings isolates managed-local Qdrant and clears production api key", (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "p-smoke-settings-"));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const workspaceRoot = path.join(root, "repo");
  const dataDirectory = path.join(root, "data");
  const temporaryDirectory = path.join(root, "smoke");
  const userConfigPath = path.join(root, "code-rag.json");
  fs.mkdirSync(workspaceRoot, { recursive: true });
  fs.writeFileSync(
    userConfigPath,
    JSON.stringify({
      qdrantDataDirectory: "/prod/qdrant/storage",
      qdrantUrl: "http://127.0.0.1:6333",
      qdrantApiKey: "prod-key",
    }),
  );

  const settings = buildIsolatedSmokeSettings({
    workspaceRoot,
    dataDirectory,
    userConfigPath,
    temporaryDirectory,
    portPair: { httpPort: 41_200, grpcPort: 41_201 },
  });
  assert.equal(settings.qdrantDataDirectory, path.join(temporaryDirectory, "qdrant"));
  assert.equal(settings.qdrantUrl, "http://127.0.0.1:41200");
  assert.equal(settings.qdrantApiKey, undefined);

  const resolved = loadWorkspaceCodeRagSettings({ workspaceRoot, dataDirectory, userConfigPath, settings });
  assert.equal(resolved.qdrantUrl, "http://127.0.0.1:41200");
  assert.equal(resolved.qdrantDataDirectory, path.join(temporaryDirectory, "qdrant"));
  assert.notEqual(resolved.qdrantApiKey, "prod-key");
});

test("buildIsolatedSmokeSettings preserves remote Qdrant endpoints without local port override", (context) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "p-smoke-remote-qdrant-"));
  context.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const workspaceRoot = path.join(root, "repo");
  const userConfigPath = path.join(root, "code-rag.json");
  fs.mkdirSync(workspaceRoot, { recursive: true });
  fs.writeFileSync(
    userConfigPath,
    JSON.stringify({ remoteBackendsAllowed: true, qdrantUrl: "https://qdrant.internal.example", qdrantApiKey: "k" }),
  );
  const settings = buildIsolatedSmokeSettings({
    workspaceRoot,
    dataDirectory: path.join(root, "data"),
    userConfigPath,
    temporaryDirectory: path.join(root, "smoke"),
    portPair: { httpPort: 41_200, grpcPort: 41_201 },
  });
  assert.deepEqual(settings, { enabled: true, autoRefresh: false });
});

test("isTransientSmokeEmbeddingError classifies transient resource and remote busy errors without hiding broken installs", () => {
  const remote = { remoteEmbeddingUrl: "https://127.0.0.1:11450" };
  for (const [code, message] of [
    ["RAG_BACKEND_UNAVAILABLE", "Embedding server exited before readiness (code 1, signal null): insufficient system memory"],
    ["RAG_BACKEND_UNAVAILABLE", "RuntimeError: Refusing to load model: insufficient accelerator and system memory"],
    [
      "RAG_BACKEND_UNAVAILABLE",
      "Requested apple-ane backend selected cpu; refusing CPU fallback: apple-ane memory headroom is below the safety reserve",
    ],
    ["RAG_BACKEND_UNAVAILABLE", "mps memory pressure crossed the safety reserve; refusing CPU fallback"],
    ["RAG_BACKEND_UNAVAILABLE", "Embedding server exited before readiness (code null, signal SIGKILL)"],
    ["RAG_EMBEDDING_SERVER_ERROR", "Embedding ran out of memory at batch size 1"],
    ["RAG_NETWORK_ERROR", "Embedding server exited before readiness (code 1, signal null): MemoryError"],
    [
      "RAG_BACKEND_UNAVAILABLE",
      "Embedding server exited before readiness (code 1, signal null): OSError: [Errno 12] Cannot allocate memory",
    ],
  ]) {
    assert.equal(isTransientSmokeEmbeddingError(new CodeRagError(code, message), {}), true, message);
  }

  const startupTimeout = new CodeRagError("RAG_BACKEND_UNAVAILABLE", "Embedding server failed to start within timeout");
  assert.equal(isTransientSmokeEmbeddingError(startupTimeout, remote), true);
  assert.equal(isTransientSmokeEmbeddingError(startupTimeout, {}), false);

  for (const message of [
    "Embedding server exited before readiness (code 1, signal null)",
    "Embedding server exited before readiness (code 1, signal null): ERROR: sentence-transformers not installed. | pip install sentence-transformers transformers torch",
    "Embedding server exited before readiness (code 1, signal null): ModuleNotFoundError: No module named 'torch'",
    "Embedding server exited before readiness (code 1, signal null): OSError: dlopen failed",
    "Requested apple-ane backend failed; refusing CPU fallback: CoreML init error",
    "Embedding server exited before readiness (code null, signal SIGSEGV)",
    "Failed to start embedding server: spawn /bad/python ENOENT",
    "Code RAG service has been disposed",
    "Qdrant server failed to start within timeout",
  ]) {
    assert.equal(isTransientSmokeEmbeddingError(new CodeRagError("RAG_BACKEND_UNAVAILABLE", message), remote), false, message);
  }
  assert.equal(
    isTransientSmokeEmbeddingError(
      new CodeRagError("RAG_BACKEND_UNAVAILABLE", "insufficient system memory"),
      remote,
      { configurationError: new Error("bad config") },
    ),
    false,
  );
  assert.equal(isTransientSmokeEmbeddingError(new Error("semantic search did not retrieve telemetry.ts"), remote), false);
});

test(
  "smoke-code-index subprocess passes on isolated Qdrant, exits 75 on OOM, and exits 1 on broken Python",
  { skip: process.platform === "win32" },
  async (context) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "p-smoke-e2e-"));
    context.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const agentDir = path.join(root, "agent");
    const qdrantRecordPath = path.join(root, "qdrant-record.json");
    const fakeQdrant = path.join(root, "fake-qdrant.mjs");
    const fakePythonOom = path.join(root, "fake-python-oom.mjs");
    const fakePythonBroken = path.join(root, "fake-python-broken.mjs");
    const unusedEmbedPort = (await allocateLoopbackPortPair()).httpPort;
    fs.mkdirSync(agentDir, { recursive: true });
    writeFakeQdrantScript(fakeQdrant, qdrantRecordPath);

    const embedServer = http.createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      res.writeHead(200, { "content-type": "application/json" });
      if (req.url === "/health") {
        res.end(JSON.stringify({ status: "ready" }));
        return;
      }
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
      const count = Array.isArray(body.input) ? body.input.length : 1;
      res.end(JSON.stringify({ embeddings: Array.from({ length: count }, () => [1, 0, 0, 0]) }));
    });
    await new Promise((resolve) => embedServer.listen(0, "127.0.0.1", resolve));
    const embedPort = embedServer.address().port;
    context.after(() => new Promise((resolve) => { embedServer.closeAllConnections?.(); embedServer.close(resolve); }));

    const prodQdrantDir = path.join(root, "never-touch-prod-qdrant");
    const writeConfig = (extra) =>
      fs.writeFileSync(
        path.join(agentDir, "code-rag.json"),
        JSON.stringify({
          qdrantBinary: fakeQdrant,
          qdrantDataDirectory: prodQdrantDir,
          qdrantUrl: "http://127.0.0.1:6333",
          embeddingDimensions: 4,
          ...extra,
        }),
      );

    writeConfig({ embeddingServerUrl: `http://127.0.0.1:${embedPort}` });
    const passRun = await runSmokeSubprocess({ ...process.env, P_CODING_AGENT_DIR: agentDir });
    assert.equal(passRun.status, 0, passRun.stderr);
    assert.match(passRun.stdout, /Real semantic-search smoke passed/);
    assert.equal(fs.existsSync(prodQdrantDir), false);
    const passRecord = JSON.parse(fs.readFileSync(qdrantRecordPath, "utf8"));
    assert.notEqual(passRecord.port, 6333);
    assert.equal(fs.existsSync(passRecord.cfgPath), false);
    assert.throws(() => process.kill(passRecord.pid, 0), { code: "ESRCH" });

    fs.writeFileSync(
      fakePythonOom,
      [`#!${process.execPath}`, 'console.error("RuntimeError: Refusing to load: insufficient system memory");', "process.exit(1);"].join("\n"),
    );
    fs.chmodSync(fakePythonOom, 0o755);
    writeConfig({ pythonExecutable: fakePythonOom, embeddingServerUrl: `http://127.0.0.1:${unusedEmbedPort}` });
    const oomRun = await runSmokeSubprocess({ ...process.env, P_CODING_AGENT_DIR: agentDir });
    assert.equal(oomRun.status, TRANSIENT_EMBEDDING_UNAVAILABLE_EXIT_CODE, oomRun.stderr);
    const oomRecord = JSON.parse(fs.readFileSync(qdrantRecordPath, "utf8"));
    assert.throws(() => process.kill(oomRecord.pid, 0), { code: "ESRCH" });

    fs.writeFileSync(
      fakePythonBroken,
      [
        `#!${process.execPath}`,
        'console.error("ERROR: sentence-transformers not installed.\\n  pip install sentence-transformers transformers torch");',
        "process.exit(1);",
      ].join("\n"),
    );
    fs.chmodSync(fakePythonBroken, 0o755);
    writeConfig({
      remoteBackendsAllowed: true,
      remoteEmbeddingUrl: "https://127.0.0.1:11450",
      remoteEmbeddingModel: "worker/qwen3-embedding-0.6b",
      pythonExecutable: fakePythonBroken,
      embeddingServerUrl: `http://127.0.0.1:${unusedEmbedPort}`,
    });
    const brokenRun = await runSmokeSubprocess({ ...process.env, P_CODING_AGENT_DIR: agentDir });
    assert.equal(brokenRun.status, 1, "broken local venv must fail with exit 1 even when remoteEmbeddingUrl is set");
    assert.match(brokenRun.stderr, /sentence-transformers not installed/);
  },
);
