import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { learningInstruction, saveLearning } from "./learning-hook.js";

const project = "git:example.test/owner/repo";
const generation = "a".repeat(64);
const cwd = "/synthetic/project";
const note = "Use the workspace lock before refreshing generated fixtures.";
const pre = { surface: "codex", session: "thread", turn: "turn", cwd };
const stop = { cwd, session_id: pre.session, turn_id: pre.turn, hook_event_name: "Stop", stop_hook_active: false };

test("a verified turn saves only a marked learning, exactly once", (t) => {
  const state = mkdtempSync(join(tmpdir(), "agent-memory-learning-"));
  t.after(() => rmSync(state, { recursive: true, force: true }));
  const calls = [];
  const call = (path, op, args) => {
    calls.push({ path, op, args });
    return { saved: true, project, generation };
  };
  const instruction = learningInstruction(pre, { project, generation }, state);
  const nonce = instruction.match(/AGENT_MEMORY_LEARNING ([0-9a-f]{32})/u)[1];
  const answer = { ...stop, last_assistant_message: "Normal answer.\nAGENT_MEMORY_LEARNING " + nonce + " " + note };
  assert.equal(saveLearning("codex", { ...answer, turn_id: "wrong-turn" }, { state, call }), false);
  assert.equal(saveLearning("codex", { ...answer, stop_hook_active: true }, { state, call }), false);
  assert.equal(saveLearning("codex", { ...answer, last_assistant_message: note }, { state, call }), false);
  for (const unsafe of [
    "Alice’s appointment was postponed after review.",
    "The deployment contact phone is 555 010 1234.",
    "Use the temporary access_token for the next build.",
    "The staging API-key is only valid for test runs.",
    "Резервный ТОКЕН хранится отдельно от сборки.",
    "..............................",
    "The rollout uses a customer-specific project.",
    "После теста проверьте пароль пользователя.",
    "Номер телефону для тесту збережено в записі.",
    "Remember the test identifier １２３４５６７８.",
    "The fixture refers to 555-010-1234 during testing.",
    "The deployment reference is 555,010,1234.",
  ]) {
    assert.equal(saveLearning("codex", { ...answer, last_assistant_message: "AGENT_MEMORY_LEARNING " + nonce + " " + unsafe },
      { state, call }), false, unsafe);
  }
  assert.equal(saveLearning("codex", { ...answer, last_assistant_message: answer.last_assistant_message + " token=abcdef" }, { state, call }), false);
  assert.deepEqual(calls, []);
  assert.equal(saveLearning("codex", answer, { state, call }), true);
  assert.equal(saveLearning("codex", answer, { state, call }), false);
  assert.deepEqual(calls, [{ path: cwd, op: "learn", args: { content: note, project, generation } }]);
});

test("an unknown write is never resubmitted, and a different fact can still be learned", (t) => {
  const state = mkdtempSync(join(tmpdir(), "agent-memory-uncertain-"));
  t.after(() => rmSync(state, { recursive: true, force: true }));
  const calls = [];
  const call = (path, operation, args) => {
    calls.push(args.content);
    if (calls.length === 1) throw new Error("connection lost after sending");
    return { saved: true, project, generation };
  };
  function answer(turn, content) {
    const instruction = learningInstruction({ ...pre, turn }, { project, generation }, state);
    const marker = instruction.match(/AGENT_MEMORY_LEARNING [0-9a-f]{32}/u)[0];
    return { ...stop, turn_id: turn, last_assistant_message: marker + " " + content };
  }
  const first = answer("first", note);
  assert.equal(saveLearning("codex", first, { state, call }), false);
  assert.equal(saveLearning("codex", first, { state, call }), false);
  assert.equal(saveLearning("codex", answer("second", note), { state, call }), false);
  const next = "Сборка версии 2.4.1 проверяет совместимость модулей.";
  assert.equal(saveLearning("codex", answer("third", next), { state, call }), true);
  assert.deepEqual(calls, [note, next]);
});

test("P and Orust completion hooks bind and save one verified marked learning", (t) => {
  const state = mkdtempSync(join(tmpdir(), "agent-memory-p-orust-learning-"));
  t.after(() => rmSync(state, { recursive: true, force: true }));
  const calls = [];
  const call = (path, op, args) => {
    calls.push({ path, op, args });
    return { saved: true, project, generation };
  };
  for (const surface of ["p", "orust"]) {
    const context = { surface, session: surface + "-session", turn: surface + "-turn", cwd };
    const fact = `The ${surface} adapter associates learning with the active turn.`;
    const instruction = learningInstruction(context, { project, generation }, state);
    const marker = instruction.match(/AGENT_MEMORY_LEARNING [a-f0-9]{32}/u)?.[0];
    assert.ok(marker);
    const event = { hook_event_name: "Stop", stop_hook_active: false, session_id: context.session,
      turn_id: context.turn, cwd, last_assistant_message: "Normal reply.\n" + marker + " " + fact };
    assert.equal(saveLearning(surface, event, { state, call }), true);
    assert.equal(saveLearning(surface, event, { state, call }), false);
  }
  assert.deepEqual(calls, ["p", "orust"].map((surface) => ({ path: cwd, op: "learn",
    args: { content: `The ${surface} adapter associates learning with the active turn.`, project, generation } })));
});

test("Antigravity learning is saved only for its matching completed transcript step", (t) => {
  const home = mkdtempSync(join(tmpdir(), "agent-memory-antigravity-learning-"));
  const state = join(home, ".config/agent-memory-policy/learning");
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const conversationId = "22222222-3333-4444-8555-666666666666";
  const prompt = "Synthetic Antigravity request";
  const transcriptPath = join(home, ".gemini/antigravity/brain", conversationId,
    ".system_generated/logs/transcript.jsonl");
  mkdirSync(dirname(transcriptPath), { recursive: true });
  const instruction = learningInstruction({ surface: "antigravity", session: conversationId, turn: "current",
    cwd: home, stepKey: "4:synthetic-time" }, { project, generation }, state);
  const marker = instruction.match(/AGENT_MEMORY_LEARNING [a-f0-9]{32}/u)?.[0];
  assert.ok(marker);
  const user = { type: "USER_INPUT", source: "USER_EXPLICIT", status: "DONE", step_index: 4, created_at: "synthetic-time",
    content: prompt };
  const response = { type: "PLANNER_RESPONSE", source: "MODEL", status: "DONE",
    content: "Normal response.\n" + marker + " " + note };
  const write = (...steps) => writeFileSync(transcriptPath,
    steps.map((step) => JSON.stringify(step)).join("\n") + "\n");
  write(user, response);
  const stop = { hookEventName: "Stop", fullyIdle: true, terminationReason: "NO_TOOL_CALL", continuationActive: false,
    cwd: home, workspacePaths: [home], conversationId, transcriptPath, lastUserInput: prompt };
  const calls = [];
  const call = (path, op, args) => {
    calls.push({ path, op, args });
    return { saved: true, project, generation };
  };
  assert.equal(saveLearning("antigravity", stop, { state, call, home }), true);
  assert.equal(saveLearning("antigravity", stop, { state, call, home }), false);
  assert.deepEqual(calls, [{ path: home, op: "learn", args: { content: note, project, generation } }]);

  write({ ...user, step_index: 5 }, response);
  assert.equal(saveLearning("antigravity", stop, { state, call, home }), false);
  assert.equal(calls.length, 1);
});

test("learning receipts refuse a permissive state directory", (t) => {
  const home = mkdtempSync(join(tmpdir(), "agent-memory-unsafe-learning-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const state = join(home, "learning");
  mkdirSync(state, { mode: 0o700 });
  chmodSync(state, 0o755);
  assert.throws(() => learningInstruction(pre, { project, generation }, state), /Unsafe learning state/u);
  assert.equal(saveLearning("codex", { ...stop, last_assistant_message: "no marker" }, { state }), false);
});
