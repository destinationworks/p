import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

test("every supported preflight and Stop adapter persists only one marked learning", (t) => {
  const home = mkdtempSync(join(realpathSync(tmpdir()), "agent-memory-lifecycle-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const source = dirname(fileURLToPath(import.meta.url));
  const storage = join(home, "synthetic-writes.jsonl");
  const cwd = join(home, "workspace");
  mkdirSync(cwd);
  for (const module of ["package.json", "lifecycle-hook.js", "session-context.js", "project-policy.js",
    "learning-content.js", "learning-hook.js", "antigravity-answer.js", "private-io.js"]) {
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

  for (const [i, surface] of ["codex", "antigravity", "orust"].entries()) {
    const agy = surface === "antigravity";
    const common = agy ? { cwd, conversationId: session, workspacePaths: [cwd], transcriptPath: advertised, lastUserInput: prompt }
      : { cwd, session_id: session, turn_id: "fixture-turn" };
    const pre = agy ? { ...common, hookEventName: "PreInvocation", invocationNum: 0 }
      : { ...common, hook_event_name: "UserPromptSubmit", prompt };
    const stop = agy ? { ...common, hookEventName: "Stop", terminationReason: "NO_TOOL_CALL", fullyIdle: true, continuationActive: false }
      : { ...common, hook_event_name: "Stop", stop_hook_active: false };
    const note = "A verified " + surface + " fixture uses a single process lock.";
    function finish(content, changes = {}) {
      if (agy) {
        const steps = [
          { type: "USER_INPUT", source: "USER_EXPLICIT", status: "DONE",
            content: "<USER_REQUEST>\n" + prompt + "\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nfixture\n</ADDITIONAL_METADATA>" },
          { type: "PLANNER_RESPONSE", source: "MODEL", status: "DONE", content },
        ];
        writeFileSync(transcript, steps.map((step) => JSON.stringify(step)).join("\n") + "\n");
      }
      return invoke(surface, { ...stop, ...changes, last_assistant_message: content });
    }
    const before = invoke(surface, pre);
    const instructions = before.context ?? before.hookSpecificOutput?.additionalContext ??
      before.injectSteps?.[0]?.systemMessage?.systemMessage;
    const marker = instructions.match(/AGENT_MEMORY_LEARNING [a-f0-9]{32}/u)[0];
    finish(note);
    if (agy) finish(marker + " " + note, { continuationActive: true });
    assert.equal(rows().length, i);
    const marked = "A normal reply body.\n" + marker + " " + note;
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
