import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { hookResponse } from "./lifecycle-hook.js";
import { antigravityAnswer } from "./antigravity-answer.js";

test("Antigravity requires an exact current human step before contacting memory", (t) => {
  const home = mkdtempSync(join(tmpdir(), "turn-check-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const conversationId = "22222222-3333-4444-8555-666666666666";
  const transcriptPath = join(home, ".gemini/antigravity/brain", conversationId, ".system_generated/logs/transcript.jsonl");
  mkdirSync(dirname(transcriptPath), { recursive: true });
  const lastUserInput = "inspect quartz";
  const event = { hookEventName: "PreInvocation", invocationNum: 0, conversationId, transcriptPath,
    lastUserInput, cwd: home, workspacePaths: [home] };
  const user = { step_index: 2, source: "USER_EXPLICIT", status: "DONE", type: "USER_INPUT", content: lastUserInput };
  const write = (...steps) => writeFileSync(transcriptPath, steps.map(row => JSON.stringify(row) + "\n").join(""));
  const calls = [];
  const run = (changes = {}) => hookResponse("antigravity", { ...event, ...changes }, request => {
    calls.push(request);
    return "context";
  }, home);
  assert.deepEqual(run({ transcriptPath: undefined }), {});
  assert.deepEqual(run(), {});
  for (const text of ["", "{malformed}\n"]) {
    writeFileSync(transcriptPath, text);
    assert.deepEqual(run(), {});
  }
  const wrapper = "<USER_REQUEST>\ninspect quartz\n</USER_REQUEST>";
  const metadata = "\n<ADDITIONAL_METADATA>\nmeta\n</ADDITIONAL_METADATA>";
  const voice = "<talker_agent_context>\nuser: earlier\ntalker: ok\nuser: inspect quartz\n</talker_agent_context>";
  for (const change of [
    { source: "MODEL" }, { status: "FAILED" }, { truncated_fields: ["content"] }, { step_index: undefined },
    { content: "inspect quartz index" }, { content: "quartz" }, { content: "" },
    { content: "<USER_REQUEST>\n\n</USER_REQUEST>" + metadata },
    { content: "Comments on artifact URI: file:///example.md\n\n" + wrapper.replace("quartz", "ruby") },
    { content: wrapper + metadata + wrapper }, { content: wrapper + "\nunknown" },
    { content: voice.replace("quartz", "quartz index") },
  ]) {
    write({ ...user, ...change });
    assert.deepEqual(run(), {});
  }
  for (const type of ["ERROR_MESSAGE", "SYSTEM_MESSAGE", "PLANNER_RESPONSE", "UNKNOWN"]) {
    write(user, { type });
    assert.deepEqual(run(), {});
  }
  write(user);
  for (const changes of [{ invocationNum: 1 }, { invocationNum: -1 }, { invocationNum: undefined },
    { workspacePaths: [home, home] }, { rootConversationId: "other" }, { lastUserInput: "" },
    { prompt: "different" }, { lastUserInput: "inspect" }]) {
    assert.deepEqual(run(changes), {}, JSON.stringify(changes));
  }
  assert.equal(calls.length, 0);
  for (const content of [lastUserInput, wrapper + metadata, wrapper + metadata +
    "\n<USER_SETTINGS_CHANGE>\nfast\n</USER_SETTINGS_CHANGE>\n\n[file \"/example.png\"]",
    "Comments on artifact URI: file:///example.md\n\n" + wrapper, voice]) {
    write({ ...user, content });
    assert.equal(run().injectSteps[0].systemMessage.systemMessage, "context");
    assert.equal(calls.at(-1).session, conversationId);
    assert.equal(calls.at(-1).prompt, lastUserInput);
    assert.deepEqual(hookResponse("antigravity", event, () => { throw Error("offline"); }, home), {});
    const answer = { type: "PLANNER_RESPONSE", source: "MODEL", status: "DONE", content: "verified" };
    const stop = { ...event, fullyIdle: true, terminationReason: "NO_TOOL_CALL" };
    write({ ...user, content }, answer);
    assert.equal(antigravityAnswer(stop, home), "verified");
    write({ ...user, content }, answer, { type: "ERROR_MESSAGE" });
    assert.equal(antigravityAnswer(stop, home), undefined);
  }
  write({ ...user, step_index: undefined, created_at: "synthetic-time" });
  assert.equal(run().injectSteps[0].systemMessage.systemMessage, "context");
  assert.equal(calls.at(-1).stepKey, ":synthetic-time");
});
