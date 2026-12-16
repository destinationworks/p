import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { hookResponse } from "./lifecycle-hook.js";
import { saveLearning } from "./learning-hook.js";
import { recallTurn } from "./session-context.js";

test("Claude lifecycle correlates prompt_id and saves one marked learning in-process", async (t) => {
  const state = mkdtempSync(join(realpathSync(tmpdir()), "agent-memory-claude-hook-"));
  const previousHome = process.env.HOME;
  process.env.HOME = state;
  t.after(() => {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    rmSync(state, { recursive: true, force: true });
  });
  const learningState = join(state, ".config/agent-memory-policy/learning");
  const session = "f271a4fa-52b0-4694-9bd6-2908df23e32a";
  const promptId = "a5bb088d-8e37-4bd4-a1c7-a2cfc3a39bd6";
  const cwd = join(state, "workspace");
  mkdirSync(cwd);
  const project = "git:example.test/owner/repo";
  const generation = "a".repeat(64);
  const memoryCalls = [];
  const writes = [];
  const call = (callCwd, operation, args) => {
    memoryCalls.push({ callCwd, operation, args });
    if (operation === "search") return { project, generation, results: [] };
    if (operation === "learn") {
      writes.push({ callCwd, operation, args });
      return { saved: true, project, generation };
    }
    throw new Error("Unexpected synthetic memory operation");
  };
  const recall = (query) => recallTurn(query, call, join(state, "session-bindings"));
  const submitted = hookResponse("claude", {
    hook_event_name: "UserPromptSubmit",
    session_id: session,
    prompt_id: promptId,
    cwd,
    prompt: "Synthetic prompt",
  }, recall);
  assert.deepEqual(memoryCalls[0], {
    callCwd: cwd,
    operation: "search",
    args: { query: "synthetic prompt", limit: 3, purpose: "auto_recall" },
  });
  const additionalContext = submitted.hookSpecificOutput.additionalContext;
  const marker = additionalContext.match(/AGENT_MEMORY_LEARNING ([a-f0-9]{32})/u)?.[0];
  assert.ok(marker);

  assert.deepEqual(hookResponse("claude", {
    hook_event_name: "Stop",
    stop_hook_active: false,
    session_id: session,
    prompt_id: promptId,
    cwd,
    last_assistant_message: "Synthetic completed response without a learning marker.",
  }, recall), {});
  const missingId = hookResponse("claude", {
    hook_event_name: "UserPromptSubmit",
    session_id: session,
    prompt_id: undefined,
    cwd,
    prompt: "Synthetic prompt",
  }, recall);
  assert.equal(missingId.hookSpecificOutput?.additionalContext, undefined);

  const stop = {
    hook_event_name: "Stop",
    stop_hook_active: false,
    session_id: session,
    prompt_id: promptId,
    cwd,
    last_assistant_message: `A normal answer.\n${marker} A verified Claude hook correlates learning with the prompt ID.`,
  };
  assert.equal(saveLearning("claude", stop, { state: learningState, call }), true);
  assert.equal(saveLearning("claude", stop, { state: learningState, call }), false);
  assert.deepEqual(writes, [{
    callCwd: cwd,
    operation: "learn",
    args: {
      content: "A verified Claude hook correlates learning with the prompt ID.",
      project,
      generation,
    },
  }]);
});

test("every supported preflight and Stop adapter persists only one marked learning", (t) => {
  const home = mkdtempSync(join(realpathSync(tmpdir()), "agent-memory-lifecycle-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const source = dirname(fileURLToPath(import.meta.url));
  const storage = join(home, "synthetic-writes.jsonl");
  const cwd = join(home, "workspace");
  mkdirSync(cwd);
  for (const module of ["package.json", "lifecycle-hook.js", "session-context.js", "project-policy.js",
    "query-terms.js", "query-stop-words.js", "learning-content.js", "learning-hook.js", "antigravity-answer.js", "private-io.js"]) {
    cpSync(join(source, module), join(home, module));
  }
  writeFileSync(storage, "");
  writeFileSync(join(home, "adapter.js"), `
import { appendFileSync } from "node:fs";
export function callMemory(cwd, operation, args) {
 const project = "git:example.test/owner/repo", generation = "a".repeat(64);
 if (operation === "learn") {
   appendFileSync(${JSON.stringify(storage)}, JSON.stringify({ cwd, operation, args }) + "\\n");
   return { project, generation, saved: true };
 }
 return { project, generation, results: [] };
}
`);
  const rows = () => readFileSync(storage, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse);
  const invoke = (surface, payload) => {
    const child = spawnSync(process.execPath, [join(home, "lifecycle-hook.js"), surface], {
      env: { ...process.env, HOME: home, USERPROFILE: home },
      input: JSON.stringify(payload), encoding: "utf8",
    });
    assert.equal(child.status, 0);
    return JSON.parse(child.stdout);
  };
  const prompt = "Synthetic user material";
  const session = "ec33ebf9-0cba-4100-8142-c61503f6c587";
  const transcript = join(home, ".gemini/antigravity-cli/brain", session, ".system_generated/logs/transcript.jsonl");
  mkdirSync(dirname(transcript), { recursive: true });
  const advertised = join(dirname(transcript), "transcript_full.jsonl");
  writeFileSync(advertised, "The full transcript is not an input to the learner.");

  for (const [i, surface] of ["codex", "claude", "antigravity", "orust", "p"].entries()) {
    const agy = surface === "antigravity";
    const common = agy ? { cwd, conversationId: session, workspacePaths: [cwd], transcriptPath: advertised, lastUserInput: prompt }
      : surface === "claude" ? { cwd, session_id: session, prompt_id: "fixture-prompt" }
        : { cwd, session_id: session, turn_id: "fixture-turn" };
    const pre = agy ? { ...common, hookEventName: "PreInvocation", invocationNum: 0 }
      : { ...common, hook_event_name: "UserPromptSubmit", prompt };
    const stop = agy ? { ...common, hookEventName: "Stop", terminationReason: "NO_TOOL_CALL", fullyIdle: true, continuationActive: false }
      : { ...common, hook_event_name: "Stop", stop_hook_active: false };
    const note = "A verified " + surface + " fixture uses a single process lock.";
    const user = { type: "USER_INPUT", source: "USER_EXPLICIT", status: "DONE", step_index: 1,
      content: "<USER_REQUEST>\n" + prompt + "\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nfixture\n</ADDITIONAL_METADATA>" };
    if (agy) writeFileSync(transcript, JSON.stringify(user) + "\n");
    function finish(content, changes = {}, step = user) {
      if (agy) {
        const steps = [
          step,
          { type: "SYSTEM_MESSAGE", source: "SYSTEM_SDK", status: "DONE", content: instructions },
          { type: "PLANNER_RESPONSE", source: "MODEL", status: "DONE", content },
        ];
        writeFileSync(transcript, steps.map((step) => JSON.stringify(step)).join("\n") + "\n");
      }
      return invoke(surface, { ...stop, ...changes, last_assistant_message: content });
    }
    const before = invoke(surface, pre);
    const instructions = before.context ?? before.hookSpecificOutput?.additionalContext ??
      before.injectSteps?.[0]?.systemMessage?.systemMessage;
    const markerMatch = instructions.match(/AGENT_MEMORY_LEARNING [a-f0-9]{32}/u);
    if (surface === "claude") {
      assert.ok(markerMatch);
      const missingId = invoke(surface, { ...pre, prompt_id: undefined });
      const missingIdInstructions = missingId.hookSpecificOutput?.additionalContext ?? "";
      assert.doesNotMatch(missingIdInstructions, /AGENT_MEMORY_LEARNING [a-f0-9]{32}/u);
    }
    const marker = markerMatch[0];
    finish(note);
    if (agy) {
      finish(marker + " " + note, { continuationActive: true });
      finish(marker + " " + note, {}, { ...user, step_index: 2 });
    }
    assert.equal(rows().length, i);
    const marked = "A normal reply body.\n" + marker + " " + note;
    if (surface === "codex" || surface === "claude") {
      finish(marked, { stop_hook_active: true });
      if (surface === "claude") {
        finish(marked, { prompt_id: "different-prompt" });
        finish(marked, { stop_hook_active: undefined });
        finish(marked, { prompt_id: undefined });
      }
      assert.equal(rows().length, i);
    }
    assert.deepEqual(finish(marked), agy ? { decision: "stop" } : {});
    finish(marked);
    const writes = rows();
    assert.equal(writes.length, i + 1);
    assert.deepEqual(writes.at(-1), { cwd, operation: "learn",
      args: { content: note, project: "git:example.test/owner/repo", generation: "a".repeat(64) } });
    if (agy) {
      invoke(surface, { ...pre, workspacePaths: [cwd, home] });
      finish(marker + " Store this old response under a different note.");
      assert.equal(rows().length, i + 1);
    }
  }
});
