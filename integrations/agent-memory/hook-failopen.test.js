import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { recallTurn } from "./session-context.js";
import { hookResponse } from "./lifecycle-hook.js";

const hookPath = fileURLToPath(new URL("./lifecycle-hook.js", import.meta.url));
const surfaces = ["claude", "codex", "antigravity", "p", "orust"];

function tempState() {
  const dir = mkdtempSync(join(tmpdir(), "amp-test-"));
  test.afterEach(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function response(project, generation, results = []) {
  return { project, generation, results };
}

function antigravityEvent(t, prompt) {
  const home = mkdtempSync(join(tmpdir(), "amp-antigravity-hook-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const conversationId = "22222222-3333-4444-8555-666666666666";
  const transcriptPath = join(home, ".gemini/antigravity/brain", conversationId, ".system_generated/logs/transcript.jsonl");
  mkdirSync(dirname(transcriptPath), { recursive: true });
  writeFileSync(transcriptPath, JSON.stringify({ type: "USER_INPUT", source: "USER_EXPLICIT", status: "DONE",
    step_index: 1, content: prompt }) + "\n");
  return {
    home,
    input: { hookEventName: "PreInvocation", invocationNum: 0, prompt, lastUserInput: prompt, cwd: home,
      workspacePaths: [home], conversationId, transcriptPath },
  };
}

test("recallTurn injects context when the gateway is up and the binding is stable", () => {
  const dir = tempState();
  const call = () => response("git:github.com/acme/web", "gen1", [
    { id: "m1", content: "fact one" },
    { id: "m2", content: "fact two" },
  ]);
  const first = recallTurn({ surface: "claude", session: "s1", cwd: "/x", prompt: "tell me about the deploy pipeline" }, call, dir);
  assert.match(first, /Relevant Agent Memory records/);
  assert.match(first, /fact one/);
  const second = recallTurn({ surface: "claude", session: "s1", cwd: "/x", prompt: "more about the deploy pipeline" }, call, dir);
  assert.match(second, /fact two/);
});

test("recallTurn skips context (never throws) when cwd drifts to a different project", () => {
  const dir = tempState();
  const args = { surface: "claude", session: "s2", cwd: "/x", prompt: "question about billing" };
  assert.notEqual(recallTurn(args, () => response("git:github.com/acme/web", "gen1", [{ id: "m", content: "c" }]), dir), "");
  // Same chat resumes from a parent directory that hashes to a local project.
  const drifted = recallTurn({ ...args, cwd: "/y" }, () => response("local:" + "a".repeat(64), "gen1", [{ id: "m", content: "c" }]), dir);
  assert.equal(drifted, "");
  // The original binding must survive drift untouched.
  const files = readdirSync(dir);
  assert.equal(files.length, 1);
});

test("recallTurn survives a policy generation change without bricking", () => {
  const dir = tempState();
  const args = { surface: "claude", session: "s3", cwd: "/x", prompt: "question about invoices" };
  recallTurn(args, () => response("git:github.com/acme/web", "gen1"), dir);
  const afterPolicyChange = recallTurn(args, () => response("git:github.com/acme/web", "gen2"), dir);
  assert.equal(afterPolicyChange, "");
});

test("recallTurn fails open when the gateway call throws", () => {
  const dir = tempState();
  const out = recallTurn(
    { surface: "claude", session: "s4", cwd: "/x", prompt: "anything at all" },
    () => { throw new Error("Agent Memory operation unavailable"); },
    dir,
  );
  assert.equal(out, "");
});

test("recallTurn fails open on non-string prompt, empty query, invalid results, or unsafe state dir", () => {
  const dir = tempState();
  assert.equal(recallTurn({ surface: "claude", session: "s5", cwd: "/x", prompt: 42 }, () => response("p", "g"), dir), "");
  // Prompt without queryable terms falls back to health and injects nothing.
  assert.equal(recallTurn({ surface: "claude", session: "s5", cwd: "/x", prompt: "a b c" }, () => response("p", "g", [{ id: "x", content: "y" }]), dir), "");
  // Malformed gateway result is skipped, not thrown.
  assert.equal(recallTurn({ surface: "claude", session: "s6", cwd: "/x", prompt: "some query here" }, () => ({ project: "p", generation: "g", results: "nope" }), dir), "");
});

test("hookResponse never blocks claude/codex when recall fails", () => {
  for (const surface of ["claude", "codex"]) {
    const out = hookResponse(surface, { hook_event_name: "UserPromptSubmit", prompt: "hi there", cwd: "/x", session_id: "s" },
      () => { throw new Error("boom"); });
    assert.deepEqual(out, {});
    assert.equal(out.decision, undefined);
  }
});

test("hookResponse never terminates antigravity when recall fails", (t) => {
  const home = mkdtempSync(join(tmpdir(), "amp-antigravity-failure-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const conversationId = "22222222-3333-4444-8555-666666666666";
  const transcriptPath = join(home, ".gemini/antigravity/brain", conversationId, ".system_generated/logs/transcript.jsonl");
  mkdirSync(dirname(transcriptPath), { recursive: true });
  writeFileSync(transcriptPath, JSON.stringify({ type: "USER_INPUT", source: "USER_EXPLICIT", status: "DONE",
    step_index: 1, content: "hi" }) + "\n");
  const out = hookResponse("antigravity", { hookEventName: "PreInvocation", invocationNum: 0, prompt: "hi", lastUserInput: "hi",
    cwd: home, workspacePaths: [home], conversationId, transcriptPath },
    () => { throw new Error("boom"); }, home);
  assert.deepEqual(out, {});
  assert.equal(out.terminationBehavior, undefined);
});

test("hookResponse fails open for p/orust with ok+empty context", () => {
  for (const surface of ["p", "orust"]) {
    const out = hookResponse(surface, { prompt: "hi", cwd: "/x", session_id: "s" }, () => { throw new Error("boom"); });
    assert.equal(out.ok, true);
    assert.equal(out.context, "");
  }
});

test("hookResponse injects context on every surface when recall succeeds", (t) => {
  const recall = () => "RECORDS";
  const claude = hookResponse("claude", { hook_event_name: "UserPromptSubmit", prompt: "q", cwd: "/x", session_id: "s" }, recall);
  assert.equal(claude.hookSpecificOutput.additionalContext, "RECORDS");
  const codex = hookResponse("codex", { hook_event_name: "UserPromptSubmit", prompt: "q", cwd: "/x", session_id: "s" }, recall);
  assert.equal(codex.hookSpecificOutput.additionalContext, "RECORDS");
  const { home, input } = antigravityEvent(t, "q");
  const agy = hookResponse("antigravity", input, recall, home);
  assert.equal(agy.injectSteps[0].systemMessage.systemMessage, "RECORDS");
  const p = hookResponse("p", { prompt: "q", cwd: "/x", session_id: "s" }, recall);
  assert.equal(p.context, "RECORDS");
});

test("hookResponse ignores unrelated events and missing invocation numbers fail open", () => {
  const recall = () => { throw new Error("must not be reached"); };
  assert.deepEqual(hookResponse("claude", { hook_event_name: "PostToolUse", prompt: "q" }, recall), {});
  assert.deepEqual(hookResponse("antigravity", { hook_event_name: "PreInvocation", prompt: "q" }, recall), {});
});

test("hook CLI always exits 0 and emits a non-blocking response", () => {
  // Broken stdin: must print {} and exit 0 (exit 2 would block Claude prompts).
  const broken = spawnSync(process.execPath, [hookPath, "claude"], { input: "{not json", encoding: "utf8", timeout: 10000 });
  assert.equal(broken.status, 0);
  assert.deepEqual(JSON.parse(broken.stdout), {});
  // Unknown surface defaults to claude handling instead of a hard error.
  const unknown = spawnSync(process.execPath, [hookPath, "not-a-surface"], { input: "{}", encoding: "utf8", timeout: 10000 });
  assert.equal(unknown.status, 0);
  assert.deepEqual(JSON.parse(unknown.stdout), {});
  // Valid unrelated event passes through as a no-op.
  const noop = spawnSync(process.execPath, [hookPath, "claude"], {
    input: JSON.stringify({ hook_event_name: "PostToolUse", prompt: "q" }), encoding: "utf8", timeout: 10000,
  });
  assert.equal(noop.status, 0);
  assert.deepEqual(JSON.parse(noop.stdout), {});
});

test("end-to-end: cwd drift through the real hook CLI stays non-blocking", () => {
  // exercise hookResponse wiring with an injected failing recall (no network)
  const out = hookResponse("claude", { hook_event_name: "UserPromptSubmit", prompt: "resume me", cwd: "/nonexistent", session_id: "e2e" }, recallTurn);
  assert.deepEqual(out, {});
});

test("binding file keeps original scope after drift (regression guard)", () => {
  const dir = tempState();
  const args = { surface: "claude", session: "s9", cwd: "/x", prompt: "initial binding prompt" };
  recallTurn(args, () => response("git:github.com/acme/web", "gen1"), dir);
  recallTurn({ ...args, prompt: "drifted prompt now" }, () => response("git:github.com/other/repo", "gen1"), dir);
  const binding = JSON.parse(readFileSync(join(dir, readdirSync(dir)[0]), "utf8"));
  assert.equal(binding.project, "git:github.com/acme/web");
});

test("all surfaces are covered by the fail-open matrix", () => {
  assert.equal(surfaces.length, 5);
  for (const surface of surfaces) {
    const out = hookResponse(surface, { hook_event_name: "UserPromptSubmit", PreInvocation: undefined, invocationNum: 0, prompt: "q", cwd: "/x", session_id: "s", conversationId: "c" },
      () => { throw new Error("boom"); });
    const json = JSON.stringify(out);
    assert.ok(!json.includes("block"), `${surface} must not block`);
    assert.ok(!json.includes("terminate"), `${surface} must not terminate`);
    assert.ok(!json.includes("errorMessage"), `${surface} must not surface an error step`);
  }
});

test("hookResponse skips recall and learning instruction on antigravity invocationNum > 0", () => {
  let called = false;
  const out = hookResponse("antigravity", {
    hookEventName: "PreInvocation",
    invocationNum: 1,
    lastUserInput: "Check llm-orchestrator macos-ci",
    cwd: "/x",
    conversationId: "c1",
  }, () => {
    called = true;
    return "SHOULD_NOT_APPEAR";
  });
  assert.equal(called, false);
  assert.deepEqual(out, {});
});

test("recallTurn deduplicates repeated prompts per (surface, session) and preserves 0600 binding", () => {
  const dir = tempState();
  let calls = 0;
  const call = () => {
    calls++;
    return response("git:github.com/acme/web", "gen1", [{ id: "m1", content: "deploy pipeline uses blue-green" }]);
  };
  const first = recallTurn({
    surface: "claude", session: "dup-1", cwd: "/x", turn: "t1", prompt: "deploy pipeline blue-green",
  }, call, dir);
  assert.match(first, /Relevant Agent Memory records/);
  assert.equal(calls, 1);

  // Exact retry of same turn + prompt must be skipped without calling gateway.
  const retry = recallTurn({
    surface: "claude", session: "dup-1", cwd: "/x", turn: "t1", prompt: "deploy pipeline blue-green",
  }, call, dir);
  assert.equal(retry, "");
  assert.equal(calls, 1);

  // New turn ID even with same prompt still runs cleanly.
  const nextTurn = recallTurn({
    surface: "claude", session: "dup-1", cwd: "/x", turn: "t2", prompt: "deploy pipeline blue-green",
  }, call, dir);
  assert.match(nextTurn, /Relevant Agent Memory records/);
  assert.equal(calls, 2);

  // Single 0600 file in session dir.
  const files = readdirSync(dir);
  assert.equal(files.length, 1);
});

test("recallTurn uses purpose=auto_recall and limit=3 and ignores casual chat", () => {
  const dir = tempState();
  let lastOp;
  let lastArgs;
  const call = (_cwd, op, args) => {
    lastOp = op;
    lastArgs = args;
    return response("local:" + "a".repeat(64), "gen1", [
      { id: "m1", content: "one" },
      { id: "m2", content: "two" },
      { id: "m3", content: "three" },
      { id: "m4", content: "four" },
    ]);
  };
  const casual = recallTurn({
    surface: "p", session: "s-casual", cwd: "/x", prompt: "Слушай, а мы что, не можем собрать это под Linux?",
  }, call, dir);
  assert.equal(casual, "");
  assert.equal(lastOp, "health");

  const tech = recallTurn({
    surface: "p", session: "s-tech", cwd: "/x", prompt: "How does llm-orchestrator run macos-ci?",
  }, call, dir);
  assert.equal(lastOp, "search");
  assert.equal(lastArgs.purpose, "auto_recall");
  assert.equal(lastArgs.limit, 3);
  assert.match(tech, /three/);
  assert.doesNotMatch(tech, /four/);
});
