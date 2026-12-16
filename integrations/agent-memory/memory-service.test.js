import assert from "node:assert/strict";
import test from "node:test";
import { operate } from "./memory-service.js";
import { loadPolicy } from "./project-policy.js";

const A = "git:github.com/example/alpha";
const B = "git:github.com/example/beta";
const X = "git:github.com/example/private";
const OLD_X = "git:github.com/example/private-old";
const Y = "git:git.example.com/example/other";
const policy = loadPolicy({ version: 1, projects: [
  { id: A, mode: "shared", aliases: ["alpha", "collision"], roots: ["/work/alpha"] },
  { id: X, mode: "isolated", aliases: ["private", "private-before-rename", OLD_X, "collision"], roots: ["/work/private", "/work/trees/fix/private"] },
  { id: Y, mode: "isolated", aliases: ["other"], roots: ["C:/Dev/Other"] },
] });

const data = [
  { id: "mem_x", project: X, content: "nebula observatory longitude private" },
  { id: "mem_x_old", project: "private-before-rename", content: "nebula observatory private historic" },
  { id: "mem_x_tree", project: "/work/trees/fix/private", content: "nebula private worktree" },
  { id: "mem_y", project: "C:\\DEV\\Other\\src", content: "nebula other project" },
  { id: "mem_conflict", project: A, cwd: "/work/private/src", content: "nebula observatory conflicting provenance" },
  { id: "mem_collision", project: "collision", content: "nebula ambiguous legacy name" },
  { id: "mem_nested", project: "/unknown/alpha/unmapped", content: "nebula unregistered" },
  { id: "mem_other_nested", project: "/unknown/private/unmapped", content: "nebula unregistered" },
  { id: "mem_malformed", project: "git:github.com/example/beta/../private", content: "nebula malformed" },
  { id: "mem_renamed", project: OLD_X, content: "nebula old remote" },
  { id: "mem_unassigned", content: "nebula unassigned" },
  { id: "mem_a", project: "/work/alpha/src", content: "nebula alpha" },
  { id: "mem_b", project: B, content: "nebula beta" },
];

function mockBackend() {
  const fillers = Array.from({ length: 60 }, (_, i) => ({
    id: "mem_filler_" + i, project: Y, content: "observatory longitude isolated filler",
  }));
  const rows = [...data.slice(0, 4), ...fillers, ...data.slice(4)];
  const records = new Map(rows.map((row) => [row.id, structuredClone(row)]));
  const requests = [];
  const backend = async (method, route, body) => {
    requests.push({ method, route, body });
    if (route.startsWith("memories?")) {
      const offset = Number(new URLSearchParams(route.split("?")[1]).get("offset"));
      const rows = [...records.values()];
      return { memories: rows.slice(offset, offset + 64), total: rows.length };
    }
    if (route === "remember") {
      records.set("mem_new", { id: "mem_new", ...body });
      return { success: true, memoryId: "mem_new", nearMatch: { title: "private backend hint" } };
    }
    if (route === "forget") return { success: true, deleted: Number(records.delete(body.memoryId)) };
    if (route === "health") return { status: "healthy" };
    if (route.startsWith("memories/")) {
      const memory = records.get(route.slice("memories/".length));
      return memory ? { memory } : null;
    }
    throw new Error("Unexpected backend request");
  };
  return { backend, requests };
}

test("shared searches exclude both restricted scopes and rank eligible records across pages", async () => {
  const { backend } = mockBackend();
  for (const project of [A, B]) {
    const { results } = await operate({
      backend, policy, project, operation: "search", args: { query: "nebula observatory longitude", limit: 1 },
    });
    assert.deepEqual(results.map((result) => result.id), ["mem_a"]);
  }
  const { results } = await operate({
    backend, policy, project: A, operation: "search", args: { query: "nebula", limit: 8, project: X },
  });
  assert.deepEqual(results.map((result) => result.id), ["mem_a", "mem_b"]);
});

test("private projects see their aliases only, with conflicting or unproven ownership withheld", async () => {
  const { backend } = mockBackend();
  for (const [project, expected] of [
    [X, ["mem_renamed", "mem_x", "mem_x_old", "mem_x_tree"]],
    [OLD_X, ["mem_renamed", "mem_x", "mem_x_old", "mem_x_tree"]],
    [Y, ["mem_y"]],
  ]) {
    const { results } = await operate({ backend, policy, project, operation: "search", args: { query: "nebula" } });
    assert.deepEqual(results.map((result) => result.id), expected);
  }
  const { results } = await operate({
    backend, policy: loadPolicy({ version: 1, projects: [] }), project: A,
    operation: "search", args: { query: "unassigned" },
  });
  assert.deepEqual(results.map((result) => result.id), ["mem_unassigned"]);
});

test("save binds the project from the adapter and forget authorizes the exact stored record", async () => {
  const { backend, requests } = mockBackend();
  const result = await operate({
    backend, policy, project: X, operation: "save", args: { project: A, content: "private synthetic quasar" },
  });
  assert.deepEqual(result, { id: "mem_new", saved: true });
  assert.equal(requests[0].body.project, X);
  assert.equal(requests[0].body.content.split(/\s/u).length, 1);
  const { results } = await operate({ backend, policy, project: X, operation: "search", args: { query: "quasar" } });
  assert.equal(results[0].content, "private synthetic quasar");
  await assert.rejects(operate({
    backend, policy, project: A, operation: "forget", args: { memoryId: "mem_new", project: X },
  }), /outside the current project/u);
  assert.equal(requests.filter((request) => request.route === "forget").length, 0);
  assert.deepEqual(await operate({
    backend, policy, project: X, operation: "forget", args: { memoryId: "mem_new" },
  }), { id: "mem_new", deleted: true });
});

test("unconfirmed writes and invalid policy or pagination fail visibly", async () => {
  assert.throws(() => loadPolicy({ version: 2, projects: [] }), /Invalid/u);
  assert.throws(() => loadPolicy({ version: 1, projects: [{ id: X, mode: "open", aliases: [], roots: [] }] }), /Invalid/u);
  await assert.rejects(operate({
    backend: async () => ({ memories: [data[0]], total: 2 }),
    policy, project: X, operation: "search", args: { query: "nebula" },
  }), /page/u);
  await assert.rejects(operate({
    backend: async (method) => method === "POST" ? { success: true, memoryId: "mem_x" } : { memory: data[0] },
    policy, project: A, operation: "save", args: { content: "synthetic" },
  }), /could not be confirmed/u);
});


test("an isolated checkout whose origin changes fails closed before backend use", async () => {
  const { backend, requests } = mockBackend();
  await assert.rejects(operate({
    backend, policy, project: A, workspace: ["/work/private/src", "/work/private"],
    operation: "search", args: { query: "nebula" },
  }), /changed Agent Memory project/u);
  assert.equal(requests.length, 0);
});


test("shared project recall excludes the Assistant's independent personal store", async () => {
  const personal = {
    id: "mem_personal",
    type: "preference",
    project: "orust" + "a".repeat(32),
    content: "nebula synthetic personal preference",
  };
  const customPersonal = {
    id: "mem_other_personal", type: "preference", project: "custom-personal-namespace",
    content: JSON.stringify({ namespace: "custom-personal-namespace", key: "nebula", value_b64: "Zml4dHVyZQ==", nonce: "fixture" }),
  };
  const result = await operate({
    backend: async () => ({ memories: [personal, customPersonal, data.find((row) => row.id === "mem_a")], total: 3 }),
    policy: loadPolicy({ version: 1, projects: [] }), project: A, operation: "search", args: { query: "nebula" },
  });
  assert.deepEqual(result.results.map((result) => result.id), ["mem_a"]);
});

test("automatic learning requires the current generation and writes into its owner scope", async () => {
  const { backend, requests } = mockBackend();
  const generation = "7".repeat(64);
  const content = "Verified astrolabe fixtures require an exclusive workspace lock.";
  const options = { backend, policy, project: X, generation, operation: "learn" };
  for (const args of [
    { content, project: A, generation },
    { content, project: X, generation: "8".repeat(64) },
    { content: "A secret was included in this note.", project: X, generation },
    { content: "The fixture includes a personal medical appointment.", project: X, generation },
    { content: "For the build use a refresh_token from the project.", project: X, generation },
    { content: "Для тестового проекта сохранён номер паспорта.", project: X, generation },
    { content: "The service sends messages to 555.010.1234.", project: X, generation },
    { content: "The deployment reference is 555,010,1234.", project: X, generation },
  ]) {
    await assert.rejects(operate({ ...options, args }), /scope or content/u);
  }
  assert.equal(requests.length, 0);
  assert.deepEqual(await operate({ ...options, args: { content, project: X, generation } }),
    { id: "mem_new", saved: true });
  assert.deepEqual(requests.map(({ method }) => method), ["POST", "GET"]);
  for (const [project, expected] of [[X, [content]], [A, []]]) {
    const { results } = await operate({ backend, policy, project, operation: "search", args: { query: "astrolabe" } });
    assert.deepEqual(results.map((result) => result.content), expected);
  }
});
