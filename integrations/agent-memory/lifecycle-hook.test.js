import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { normalizeOrigin, resolveProject } from "./adapter.js";
import { hookResponse } from "./lifecycle-hook.js";
import { recallTurn } from "./session-context.js";

const synthetic = "SYNTHETIC_SCOPE_FACT";
const input = { cwd: "/synthetic/workspace", prompt: "find synthetic fact", session_id: "session" };

test("host hooks inject before model execution and omit memory on a failed policy lookup", () => {
  const recall = (received) => {
    assert.equal(received.session, "session");
    assert.equal(received.cwd, input.cwd);
    return synthetic;
  };
  const failure = () => { throw new Error("unavailable"); };
  for (const surface of ["codex", "claude"]) {
    const event = { ...input, hook_event_name: "UserPromptSubmit" };
    assert.equal(hookResponse(surface, event, recall).hookSpecificOutput.additionalContext, synthetic);
    assert.deepEqual(hookResponse(surface, event, failure), {});
  }
  const agy = { ...input, hookEventName: "PreInvocation", invocationNum: 0 };
  assert.equal(hookResponse("antigravity", agy, recall).injectSteps[0].systemMessage.systemMessage, synthetic);
  assert.deepEqual(hookResponse("antigravity", agy, failure), {});
  assert.deepEqual(hookResponse("antigravity", { ...agy, invocationNum: 1 }, (request) => {
    assert.equal(request.prompt, "");
    return "";
  }), {});
  assert.deepEqual(hookResponse("antigravity", { ...agy, invocationNum: 1 }, failure), {});
  for (const surface of ["p", "orust"]) {
    assert.deepEqual(hookResponse(surface, input, recall), { ok: true, context: synthetic });
    assert.deepEqual(hookResponse(surface, input, failure), { ok: true, context: "" });
  }
});

test("resumed sessions reject a changed project or policy generation independently", (t) => {
  const work = mkdtempSync(join(tmpdir(), "agent-memory-hook-test-"));
  t.after(() => rmSync(work, { recursive: true, force: true }));
  const received = [];
  let generation = "a".repeat(64);
  let project = "git:github.com/example/test";
  const call = (cwd, operation, args) => {
    received.push({ cwd, operation, args });
    return { generation, project, results: [{ id: "one", content: synthetic }] };
  };
  const surface = { ...input, surface: "codex", session: "session", prompt: "find synthetic secret=abcdef test@example.test" };
  assert.match(recallTurn(surface, call, work), /SYNTHETIC_SCOPE_FACT/u);
  assert.equal(received[0].args.query, "find synthetic");
  assert.equal(received[0].operation, "search");
  assert.match(recallTurn(surface, call, work), /SYNTHETIC_SCOPE_FACT/u);
  project = "git:github.com/example/other";
  assert.equal(recallTurn(surface, call, work), "");
  assert.match(recallTurn({ ...surface, session: "other" }, call, work), /SYNTHETIC_SCOPE_FACT/u);
  project = "git:github.com/example/test";
  assert.match(recallTurn(surface, call, work), /SYNTHETIC_SCOPE_FACT/u);
  generation = "b".repeat(64);
  assert.equal(recallTurn(surface, call, work), "");
  assert.match(recallTurn({ ...surface, session: "fresh" }, call, work), /SYNTHETIC_SCOPE_FACT/u);
  const longTerms = Array.from({ length: 24 }, () => "мультиагентнаяархитектура").join(" ");
  recallTurn({ ...surface, session: "long", prompt: longTerms }, call, work);
  assert.ok(received.at(-1).args.query.length <= 512);
  const redirected = join(work, "symlink");
  symlinkSync(work, redirected);
  assert.equal(recallTurn({ ...surface, session: "fresh" }, call, redirected), "");
});

test("canonical workspace IDs match across Git origin transport forms", () => {
  const expected = "git:github.com/example/project";
  assert.equal(normalizeOrigin("git@github.com:Example/Project.git"), expected);
  assert.equal(normalizeOrigin("https://github.com/Example/Project"), expected);
  assert.equal(normalizeOrigin("https://user:password@github.com/Example/Project"), undefined);
  assert.equal(normalizeOrigin("https://github.com/Example/a%2fProject"), undefined);
  assert.equal(normalizeOrigin("ssh://git.example.test:2221/Example/Project"), "git:git.example.test:2221/Example/Project");
  assert.notEqual(normalizeOrigin("ssh://git.example.test:2221/Example/Project"), normalizeOrigin("ssh://git.example.test:2222/Example/Project"));
  assert.throws(() => resolveProject("relative"));
});

test("the CLI hook executes through a symlinked path", (t) => {
  const work = mkdtempSync(join(tmpdir(), "agent-memory-hook-symlink-"));
  t.after(() => rmSync(work, { recursive: true, force: true }));
  const script = new URL("./lifecycle-hook.js", import.meta.url);
  const linked = join(work, "linked.js");
  symlinkSync(script.pathname, linked);
  const result = spawnSync(process.execPath, [linked, "codex"], {
    input: JSON.stringify({ ...input, cwd: "no workspace", hook_event_name: "UserPromptSubmit" }),
    encoding: "utf8", timeout: 3000,
  });
  assert.equal(result.status, 0);
  assert.deepEqual(JSON.parse(result.stdout), {});
});
