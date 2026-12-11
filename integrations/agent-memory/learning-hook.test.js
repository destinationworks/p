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
  assert.equal(saveLearning("codex", { ...answer, last_assistant_message: answer.last_assistant_message + " token=abcdef" }, { state, call }), false);
  assert.deepEqual(calls, []);
  assert.equal(saveLearning("codex", answer, { state, call }), true);
  assert.equal(saveLearning("codex", answer, { state, call }), false);
  assert.deepEqual(calls, [{ path: cwd, op: "learn", args: { content: note, project, generation } }]);
});
