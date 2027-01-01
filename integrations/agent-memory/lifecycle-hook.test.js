import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { normalizeOrigin, resolveProject } from "./adapter.js";
import { hookResponse } from "./lifecycle-hook.js";
import { recallTurn } from "./session-context.js";

const synthetic = "SYNTHETIC_SCOPE_FACT";
const input = { cwd: "/synthetic/workspace", prompt: "find synthetic fact", session_id: "session" };

test("host hooks inject before model execution and omit memory on a failed policy lookup", (t) => {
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
  const agyHome = mkdtempSync(join(tmpdir(), "agent-memory-antigravity-hook-"));
  t.after(() => rmSync(agyHome, { recursive: true, force: true }));
  const conversationId = "22222222-3333-4444-8555-666666666666";
  const transcriptPath = join(agyHome, ".gemini/antigravity/brain", conversationId, ".system_generated/logs/transcript.jsonl");
  mkdirSync(dirname(transcriptPath), { recursive: true });
  writeFileSync(transcriptPath, JSON.stringify({ type: "USER_INPUT", source: "USER_EXPLICIT", status: "DONE",
    step_index: 1, content: input.prompt }) + "\n");
  const agy = { hookEventName: "PreInvocation", invocationNum: 0, cwd: agyHome, workspacePaths: [agyHome],
    conversationId, transcriptPath, lastUserInput: input.prompt };
  const agyRecall = (received) => {
    assert.equal(received.session, conversationId);
    assert.equal(received.cwd, agyHome);
    return synthetic;
  };
  assert.equal(hookResponse("antigravity", agy, agyRecall, agyHome).injectSteps[0].systemMessage.systemMessage, synthetic);
  assert.deepEqual(hookResponse("antigravity", agy, failure, agyHome), {});
  let recalled = false;
  assert.deepEqual(hookResponse("antigravity", { ...agy, invocationNum: 1 }, () => {
    recalled = true;
    return "";
  }, agyHome), {});
  assert.equal(recalled, false);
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
  const surface = { ...input, surface: "codex", session: "session", prompt: "quartz cache" };
  assert.match(recallTurn({ ...surface, turn: "turn-1" }, call, work), /SYNTHETIC_SCOPE_FACT/u);
  assert.equal(received[0].args.query, "quartz cache");
  assert.equal(received[0].operation, "search");
  assert.equal(recallTurn({ ...surface, turn: "turn-1" }, call, work), "");
  project = "git:github.com/example/other";
  assert.equal(recallTurn({ ...surface, turn: "turn-2" }, call, work), "");
  assert.match(recallTurn({ ...surface, session: "other", turn: "turn-1" }, call, work), /SYNTHETIC_SCOPE_FACT/u);
  project = "git:github.com/example/test";
  assert.match(recallTurn({ ...surface, turn: "turn-3" }, call, work), /SYNTHETIC_SCOPE_FACT/u);
  generation = "b".repeat(64);
  assert.equal(recallTurn({ ...surface, turn: "turn-4" }, call, work), "");
  assert.match(recallTurn({ ...surface, session: "fresh", turn: "turn-1" }, call, work), /SYNTHETIC_SCOPE_FACT/u);
  const longTerms = Array.from({ length: 24 }, (_, index) => "architecturecomponent" + String(index).padStart(2, "0")).join(" ");
  recallTurn({ ...surface, session: "long", turn: "long-turn", prompt: longTerms }, call, work);
  assert.ok(received.at(-1).args.query.length <= 512);
  const redirected = join(work, "symlink");
  symlinkSync(work, redirected);
  assert.equal(recallTurn({ ...surface, session: "fresh", turn: "redirected" }, call, redirected), "");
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
