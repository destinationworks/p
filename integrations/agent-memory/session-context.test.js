import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { hasDuplicateRecall, recallTurn } from "./session-context.js";

test("recall deduplicates current turns, scopes Antigravity steps, and fails open on unsafe state", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "agent-memory-session-context-"));
  const previousHome = process.env.HOME;
  process.env.HOME = home;
  t.after(() => {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    rmSync(home, { recursive: true, force: true });
  });

  const directory = join(home, "session-bindings");
  const project = "git:example.test/owner/repo";
  const generation = "a".repeat(64);
  let calls = 0;
  const call = () => {
    calls++;
    return { project, generation, results: [{ id: "synthetic", content: "A synthetic quartz cache fact." }] };
  };
  const common = { cwd: home, prompt: "quartz cache" };
  const firstTurn = { ...common, surface: "codex", session: "session-one", turn: "turn-one" };

  assert.match(recallTurn(firstTurn, call, directory), /synthetic quartz cache fact/u);
  assert.equal(calls, 1);
  assert.equal(hasDuplicateRecall(firstTurn, directory), true);
  assert.equal(recallTurn(firstTurn, call, directory), "");
  assert.equal(calls, 1);
  assert.equal(hasDuplicateRecall({ ...firstTurn, prompt: 12 }, directory), false);

  const bindingFile = join(directory, readdirSync(directory).find((name) => /^[a-f0-9]{64}$/u.test(name)));
  writeFileSync(bindingFile, "{ malformed session state");
  assert.equal(recallTurn(firstTurn, call, directory), "");
  assert.equal(calls, 1);

  const firstAntigravity = {
    ...common, surface: "antigravity", session: "conversation-one", turn: "current", stepKey: "1:synthetic-time",
  };
  assert.match(recallTurn(firstAntigravity, call, directory), /synthetic quartz cache fact/u);
  assert.equal(hasDuplicateRecall(firstAntigravity, directory), true);
  assert.equal(hasDuplicateRecall({ ...firstAntigravity, stepKey: "2:synthetic-time" }, directory), false);
  assert.match(recallTurn({ ...firstAntigravity, stepKey: "2:synthetic-time" }, call, directory),
    /synthetic quartz cache fact/u);
  assert.equal(calls, 3);

  const unsafeDirectory = join(home, "unsafe-bindings");
  mkdirSync(unsafeDirectory, { mode: 0o700 });
  chmodSync(unsafeDirectory, 0o755);
  assert.equal(recallTurn({ ...firstTurn, session: "unsafe-session" }, call, unsafeDirectory), "");
  assert.equal(hasDuplicateRecall({ ...firstTurn, session: "unsafe-session" }, unsafeDirectory), false);
  assert.equal(calls, 3);

  const persistFailureTurn = { ...firstTurn, session: "persist-failure-session" };
  const contextWithoutDedup = recallTurn(persistFailureTurn, call, directory, () => {
    throw new Error("synthetic atomic rename failure");
  });
  assert.match(contextWithoutDedup, /synthetic quartz cache fact/u);
  assert.equal(hasDuplicateRecall(persistFailureTurn, directory), false);
  assert.equal(calls, 4);

  const learningState = join(home, ".config/agent-memory-policy/learning");
  chmodSync(learningState, 0o755);
  const contextWithoutLearning = recallTurn({ ...firstTurn, session: "unsafe-learning-session" }, call, directory);
  assert.match(contextWithoutLearning, /synthetic quartz cache fact/u);
  assert.doesNotMatch(contextWithoutLearning, /AGENT_MEMORY_LEARNING/u);
  assert.equal(calls, 5);
});
