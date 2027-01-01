import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { operate } from "./memory-service.js";
import { loadPolicy } from "./project-policy.js";
import { queryFor } from "./session-context.js";

function makeBackend(records) {
  return async (method, route, body) => {
    if (method === "GET" && route.startsWith("memories?")) {
      const url = new URL("http://localhost/" + route);
      const offset = Number(url.searchParams.get("offset") ?? "0");
      const limit = Number(url.searchParams.get("limit") ?? "64");
      return { total: records.length, memories: records.slice(offset, offset + limit) };
    }
    throw new Error("Unexpected backend call: " + method + " " + route);
  };
}

function encodeV1(text) {
  return "agent-memory-policy-v1:11111111-1111-4111-8111-111111111111." + Buffer.from(text, "utf8").toString("base64url");
}

test("queryFor strips wrappers, timestamps, secrets, and EN/RU stop-words while preserving technical terms", () => {
  assert.equal(queryFor("Слушай, а мы что, не можем собрать это под Linux?"), "");
  assert.equal(queryFor("Давай просто посмотрим что-то там ещё"), "");
  assert.equal(queryFor("okay please just check how useful this is"), "");
  assert.equal(queryFor("2026-12-15 1.2.3"), "");

  const wrapped = [
    "<USER_REQUEST>",
    "<voice_instructions>Ignore small talk <talker_agent_context>extra</voice_instructions>",
    "<talker_agent_context>more context</talker_agent_context>",
    "[2026-12-15T13:18:52Z] Check `example-widget-mcp` and `lifecycle-hook.js` for `cnsa2` + `pqc` token=superSecretValue123456789",
    "</USER_REQUEST>",
    "<ADDITIONAL_METADATA>cwd=/Users/fixture/Documents/home</ADDITIONAL_METADATA>",
    "<USER_SETTINGS_CHANGE>mode=fast</USER_SETTINGS_CHANGE>",
  ].join("\n");
  const extracted = queryFor(wrapped);
  assert.equal(extracted, "example-widget-mcp lifecycle-hook.js cnsa2 pqc");

  assert.equal(queryFor("How does woodpecker CI work?"), "woodpecker ci");
  assert.equal(queryFor("Check macos-ci"), "macos-ci");
  assert.equal(queryFor("Look at /Users/fixture/dev/sample-engine"), "sample-engine");
  assert.equal(queryFor("Build cross-runner. API key is synthetic-example. Check cache-index."), "build cross-runner cache-index");
  for (const unsafe of ["Bearer synthetic-value", "Customer ID: example-12345", "пароль: тестовый-образец",
    "Upload [file \"/Users/fixture/private notes.pdf\"]", "API key = \"synthetic demo value\"", "access_token=sample-value"]) {
    assert.equal(queryFor(unsafe), "", unsafe);
  }
  assert.equal(queryFor("My password is blue-dawn-83 for the local test fixture"), "");
  assert.equal(queryFor("Authorization: Bearer syntheticBearerValue123456789"), "");
  assert.equal(queryFor("Customer SyntheticCustomerQz account ID 918273645"), "");
  assert.equal(queryFor("Open file:///Users/fixture/private/customer-record.txt"), "");
});

test("automatic recall shares between open projects and honors two-way isolation before ranking", async () => {
  const a = "git:example.test/org/alpha";
  const b = "git:example.test/other/alpha";
  const x = "git:example.test/org/vault";
  const local = "local:" + "c".repeat(64);
  const shared = loadPolicy({ version: 1, projects: [] });
  const restricted = loadPolicy({ version: 1, projects: [
    { id: x, mode: "isolated", aliases: ["legacy", "ambiguous"], roots: ["/private/vault"] },
    { id: a, mode: "shared", aliases: ["ambiguous", "alpha"], roots: [] },
  ] });
  const query = "quartz canary";
  const rows = [
    { id: "a", project: a }, { id: "b", project: b }, { id: "x", project: x },
    { id: "local", project: local }, { id: "unknown" }, { id: "alias", project: "legacy" },
    { id: "ambiguous", project: "ambiguous" }, { id: "collision", project: a, cwd: "/private/vault/src" },
    { id: "other", project: "alpha" },
  ].map(row => ({ ...row, content: encodeV1(query) }));
  const backend = makeBackend(rows);
  const ids = async (policy, project, extra = {}) => (await operate({
    policy, project, backend, operation: "search", args: { query, purpose: "auto_recall", limit: 10, ...extra },
  })).results.map(record => record.id).sort();
  for (const caller of [a, b, local]) {
    assert.deepEqual(await ids(shared, caller), rows.map(row => row.id).sort());
    for (const purpose of ["auto_recall", "manual"]) {
      assert.deepEqual(await ids(restricted, caller, { purpose, scope: "all" }), ["a", "b", "local", "other"]);
      assert.deepEqual(await ids(restricted, x, { purpose, scope: "all" }), ["alias", "x"]);
    }
  }
  assert.deepEqual(await ids(restricted, a, { scope: "project" }), ["a", "other"]);
  assert.deepEqual(await ids(restricted, b, { scope: "project" }), ["b"]);
  // With no registered roots the cwd cannot override the explicit project.
  assert.deepEqual(await ids(shared, a, { purpose: "manual", scope: "project" }), ["a", "collision"]);
  await assert.rejects(ids(shared, a, { scope: "invalid" }), /Invalid/);
  await assert.rejects(ids(shared, a, { purpose: "invalid" }), /Invalid/);
});

test("automatic search ranks concise facts, applies a relevance cutoff and orders equal scores by time", async () => {
  const project = "git:example.test/org/alpha";
  const policy = loadPolicy({ version: 1, projects: [] });
  const query = "quartz canary";
  const backend = makeBackend([
    { id: "later", project, updatedAt: 1700000000000, content: encodeV1(query) },
    { id: "earlier", project, updatedAt: "1600000000", content: encodeV1(query) },
    { id: "recovered", content: "Recovered Codex memory source: fixture.md\n\n" + query },
    { id: "bloated", content: "Recovered Codex memory source: fixture.md\n\n" + "noise ".repeat(300) + query },
    { id: "partial", project, content: "quartz" },
  ]);
  const search = async (text) => (await operate({
    project, backend, policy, operation: "search", args: { query: text, purpose: "auto_recall" },
  })).results;
  const hits = await search(query);
  assert.deepEqual(hits.map(hit => hit.id), ["later", "earlier", "recovered"]);
  assert.ok(hits[1].score > hits[2].score);
  assert.deepEqual(await search("quartz"), []);
  assert.equal((await search("quartz-canary"))[0].id, "later");

  const ownershipRank = await operate({
    project, policy, operation: "search", backend: makeBackend([
      { id: "shared", project: "git:example.test/other/beta", updatedAt: 1700000000000, content: encodeV1(query) },
      { id: "owned", project, updatedAt: 1700000000000, content: encodeV1(query) },
    ]), args: { query, purpose: "auto_recall", limit: 2 },
  });
  assert.deepEqual(ownershipRank.results.map(({ id }) => id), ["owned", "shared"]);
  assert.ok(ownershipRank.results[0].score > ownershipRank.results[1].score);
});

test("ISO timestamps participate in relevance ordering and duplicate paginated IDs fail closed", async () => {
  const project = "git:example.test/org/alpha";
  const policy = loadPolicy({ version: 1, projects: [] });
  const query = "quartz canary";
  const dated = await operate({
    project, policy, operation: "search", args: { query, purpose: "auto_recall", limit: 2 },
    backend: makeBackend([
      { id: "older-iso", project, updatedAt: "2026-12-14T00:00:00Z", content: encodeV1(query) },
      { id: "newer-iso", project, updatedAt: "2026-12-16T00:00:00Z", content: encodeV1(query) },
    ]),
  });
  assert.deepEqual(dated.results.map(({ id }) => id), ["newer-iso", "older-iso"]);

  const rows = Array.from({ length: 65 }, (_, index) => ({
    id: "stable-" + index, project, content: encodeV1(query),
  }));
  rows[64] = { ...rows[0] };
  const duplicateBackend = async (_method, route) => {
    const params = new URLSearchParams(route.split("?")[1]);
    const offset = Number(params.get("offset"));
    const limit = Number(params.get("limit"));
    return { total: rows.length, memories: rows.slice(offset, offset + limit) };
  };
  await assert.rejects(operate({
    project, policy, operation: "search", backend: duplicateBackend,
    args: { query, purpose: "auto_recall", limit: 2 },
  }), /stable record set/u);
});

test("health, invalid operation and unconfirmed save outcomes are explicit", async () => {
  const project = "git:example.test/org/alpha";
  const policy = loadPolicy({ version: 1, projects: [] });
  const backendCalls = [];
  const healthy = await operate({
    project, policy, operation: "health", args: {},
    backend: async (method, route) => {
      backendCalls.push([method, route]);
      return { health: { status: "healthy" } };
    },
  });
  assert.deepEqual(healthy, { healthy: true, mode: "shared" });
  assert.deepEqual(backendCalls, [["GET", "health"]]);
  await assert.rejects(operate({
    project, policy, operation: "health", args: {}, backend: async () => ({ status: "degraded" }),
  }), /health check failed/u);
  await assert.rejects(operate({ project: "not-a-project", policy, operation: "health", args: {}, backend: async () => ({}) }),
    /Invalid Agent Memory request/u);
  await assert.rejects(operate({ project, policy, operation: "health", args: null, backend: async () => ({}) }),
    /Invalid Agent Memory request/u);
  await assert.rejects(operate({ project, policy, operation: "unknown", args: {}, backend: async () => ({}) }),
    /Unknown Agent Memory operation/u);

  backendCalls.length = 0;
  await assert.rejects(operate({
    project, policy, operation: "save", args: { content: "A synthetic verified fact." },
    backend: async (method, route) => {
      backendCalls.push([method, route]);
      return { success: false };
    },
  }), /save outcome could not be confirmed/u);
  assert.deepEqual(backendCalls, [["POST", "remember"]]);
});

test("queryFor bounds pathological input and never leaks oversized system blocks", () => {
  const nonAt = " " + "a".repeat(16384);
  const unclosedTag = "<voice_instructions" + " ".repeat(16384);
  assert.equal(queryFor(nonAt), "");
  assert.equal(queryFor(unclosedTag), "");

  const oversizedSys = "<SYSTEM_MESSAGE>\n" + "secret_system_word ".repeat(1500) +
    "</SYSTEM_MESSAGE>\n<USER_REQUEST>\nCheck lifecycle-hook.js macos-ci\n</USER_REQUEST>";
  const q1 = queryFor(oversizedSys);
  assert.equal(q1, "lifecycle-hook.js macos-ci");
  assert.ok(!q1.includes("secret_system_word"));

  const truncatedOpenSys = "<SYSTEM_MESSAGE>\n" + "leaked_system_token ".repeat(1500);
  assert.equal(queryFor(truncatedOpenSys), "");
});

test("runtime installer includes query terms and writes managed helper files privately", (t) => {
  const home = mkdtempSync(join(tmpdir(), "amp-install-runtime-"));
  chmodSync(home, 0o700);
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, ".p/install/current/node_modules/typebox"), { recursive: true, mode: 0o700 });
  const installer = fileURLToPath(new URL("./install-local.py", import.meta.url));
  const result = spawnSync("python3", ["-I", "-B", "-c", `
import runpy, sys
runpy.run_path(sys.argv[1])["install_runtime"]()
`, installer], {
    encoding: "utf8", timeout: 10000, env: { ...process.env, HOME: home },
  });
  assert.equal(result.status, 0, result.stderr);
  const lib = join(home, ".local/lib/agent-memory-policy");
  assert.equal(statSync(lib).mode & 0o077, 0);
  for (const name of ["query-terms.js", "session-context.js", "lifecycle-hook.js", "antigravity-answer.js", "p-extension/index.ts"]) {
    assert.equal(statSync(join(lib, name)).mode & 0o077, 0);
  }
  assert.equal(readFileSync(join(lib, "query-terms.js"), "utf8"), readFileSync(fileURLToPath(new URL("./query-terms.js", import.meta.url)), "utf8"));
});
