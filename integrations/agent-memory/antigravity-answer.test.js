import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { antigravityAnswer } from "./antigravity-answer.js";

test("Antigravity CLI reads only its named compact transcript for this conversation", (t) => {
  const home = mkdtempSync(join(tmpdir(), "agent-memory-cli-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const conversationId = "ec33ebf9-0cba-4100-8142-c61503f6c587";
  const suffix = join(".gemini/antigravity-cli/brain", conversationId, ".system_generated/logs/transcript.jsonl");
  const transcript = join(home, suffix);
  mkdirSync(dirname(transcript), { recursive: true });
  const stop = { cwd: home, fullyIdle: true, terminationReason: "NO_TOOL_CALL", workspacePaths: [home],
    lastUserInput: "CLI request", conversationId, transcriptPath: "~/" + suffix };
  const user = { type: "USER_INPUT", source: "USER_EXPLICIT", content: stop.lastUserInput, status: "DONE" };
  const reply = { type: "PLANNER_RESPONSE", source: "MODEL", content: "CLI reply", status: "DONE" };
  const data = [user, reply].map((row) => JSON.stringify(row)).join("\n") + "\n";
  writeFileSync(transcript, data);
  assert.equal(antigravityAnswer(stop, home), reply.content);
  assert.equal(antigravityAnswer({ ...stop, transcriptPath: transcript }, home), reply.content);
  assert.equal(antigravityAnswer({ ...stop, conversationId: "ac33ebf9-0cba-4100-8142-c61503f6c587" }, home), undefined);
  for (const path of [transcript.replace("antigravity-cli", "antigravity-backup"),
    transcript.replace("transcript.jsonl", "transcript_old.jsonl")]) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, data);
    assert.equal(antigravityAnswer({ ...stop, transcriptPath: path }, home), undefined);
  }
  const full = join(dirname(transcript), "transcript_full.jsonl");
  writeFileSync(full, data.replace("CLI reply", "Never consume the full transcript"));
  const event = { ...stop, transcriptPath: full };
  assert.equal(antigravityAnswer(event, home), reply.content);
  const missingId = "dc33ebf9-0cba-4100-8142-c61503f6c587";
  const missingCompact = join(home, ".gemini/antigravity/brain", missingId,
    ".system_generated/logs/transcript.jsonl");
  mkdirSync(dirname(missingCompact), { recursive: true });
  const missingFull = missingCompact.replace("transcript.jsonl", "transcript_full.jsonl");
  writeFileSync(missingFull, data);
  assert.equal(antigravityAnswer({ ...stop, conversationId: missingId, transcriptPath: missingFull }, home), undefined);
  const ide = transcript.replace("antigravity-cli", "antigravity-ide");
  mkdirSync(dirname(ide), { recursive: true });
  writeFileSync(ide, data.replace("CLI reply", "IDE reply"));
  assert.equal(antigravityAnswer({ ...stop, transcriptPath: ide }, home), "IDE reply");
  assert.equal(antigravityAnswer(event, home), reply.content);
  const wrapped = "<USER_REQUEST>\nCLI request\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\ncontext\n</ADDITIONAL_METADATA>";
  const writeTurn = (content) => writeFileSync(transcript,
    JSON.stringify({ ...user, content }) + "\n" + JSON.stringify(reply) + "\n");
  for (const content of [wrapped, wrapped + "\n<USER_SETTINGS_CHANGE>\nsetting\n</USER_SETTINGS_CHANGE>"]) {
    writeTurn(content);
    assert.equal(antigravityAnswer(event, home), reply.content);
    assert.equal(antigravityAnswer({ ...event, lastUserInput: "CLI" }, home), undefined);
  }
  for (const content of [wrapped + "\n" + wrapped, "prefix " + wrapped, wrapped.replace("CLI request", "other"),
    wrapped.replace("CLI request", "other").replace("context", "CLI request"), wrapped.slice(0, -2)]) {
    writeTurn(content);
    assert.equal(antigravityAnswer(event, home), undefined);
  }
  writeTurn(wrapped);
  rmSync(full);
  symlinkSync(transcript, full);
  assert.equal(antigravityAnswer(event, home), undefined);
  rmSync(full);
  writeFileSync(full, data);
  rmSync(transcript);
  symlinkSync(full, transcript);
  assert.equal(antigravityAnswer(stop, home), undefined);
  assert.equal(antigravityAnswer(event, home), undefined);
});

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

  const context = { type: "SYSTEM_MESSAGE", source: "SYSTEM_SDK", status: "DONE", content: "Injected context" };
  const tool = { ...reply, tool_calls: [{ name: "read_file" }] };
  const result = { type: "READ_FILE", source: "MODEL", status: "DONE" };
  rows(user, context, tool, result, reply);
  assert.equal(antigravityAnswer(stop, home), reply.content);
  for (const invalid of [{ ...context, status: "ERROR" }, { ...context, source: "MODEL" },
    { ...result, status: "RUNNING" }, { ...user, content: "another prompt" }, reply]) {
    rows(user, context, invalid, reply);
    assert.equal(antigravityAnswer(stop, home), undefined);
  }
  rows(user, context, reply, context);
  assert.equal(antigravityAnswer(stop, home), undefined);

  rows(user, reply);
  chmodSync(transcriptPath, 0);
  try {
    let readable = false;
    try {
      readFileSync(transcriptPath);
      readable = true;
    } catch (error) {
      assert.ok(["EACCES", "EPERM"].includes(error.code));
    }
    assert.equal(antigravityAnswer(stop, home), readable ? reply.content : undefined);
  } finally {
    chmodSync(transcriptPath, 0o600);
  }

  rmSync(transcriptPath);
  const other = join(home, "outside.jsonl");
  writeFileSync(other, JSON.stringify(user) + "\n" + JSON.stringify(reply) + "\n");
  symlinkSync(other, transcriptPath);
  assert.equal(antigravityAnswer(stop, home), undefined);
});
