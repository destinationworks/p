import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
