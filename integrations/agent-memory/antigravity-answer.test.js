import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { antigravityAnswer } from "./antigravity-answer.js";

test("Antigravity only reads the current completed response from the expected transcript", (t) => {
  const home = mkdtempSync(join(tmpdir(), "agent-memory-antigravity-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const conversationId = "ec33ebf9-0cba-4100-8142-c61503f6c587";
  const transcriptPath = join(home, ".gemini/antigravity/brain", conversationId, ".system_generated/logs/transcript.jsonl");
  mkdirSync(dirname(transcriptPath), { recursive: true });
  const stop = { cwd: home, fullyIdle: true, terminationReason: "NO_TOOL_CALL", workspacePaths: [home],
    lastUserInput: "Latest request", conversationId, transcriptPath };
  const user = { type: "USER_INPUT", source: "USER_EXPLICIT", content: stop.lastUserInput, status: "DONE" };
  const reply = { type: "PLANNER_RESPONSE", source: "MODEL", content: "Latest final reply", status: "DONE" };
  const rows = (...steps) => writeFileSync(transcriptPath, steps.map((step) => JSON.stringify(step)).join("\n") + "\n");

  rows({ ...user, content: "Old turn" }, { ...reply, content: "Old reply" }, user, reply);
  assert.equal(antigravityAnswer(stop, home), reply.content);
  for (const changes of [
    { fullyIdle: false }, { terminationReason: "USER_CANCELED" }, { lastUserInput: "Old turn" },
    { transcriptPath: join(home, "anything.jsonl") }, { cwd: tmpdir() }, { workspacePaths: [home, "/different/project"] },
  ]) assert.equal(antigravityAnswer({ ...stop, ...changes }, home), undefined);

  rows(user, reply, { ...user, content: "Following turn without reply" });
  assert.equal(antigravityAnswer(stop, home), undefined);
  rows(user, { ...reply, truncated_fields: ["content"] });
  assert.equal(antigravityAnswer(stop, home), undefined);
  rows(user, { ...reply, source: "SYSTEM" });
  assert.equal(antigravityAnswer(stop, home), undefined);
  rows(user, { ...reply, status: "ERROR" });
  assert.equal(antigravityAnswer(stop, home), undefined);
  rows(user, { ...reply, tool_calls: [{}] });
  assert.equal(antigravityAnswer(stop, home), undefined);

  rmSync(transcriptPath);
  const other = join(home, "outside.jsonl");
  writeFileSync(other, JSON.stringify(user) + "\n" + JSON.stringify(reply) + "\n");
  symlinkSync(other, transcriptPath);
  assert.equal(antigravityAnswer(stop, home), undefined);
});
