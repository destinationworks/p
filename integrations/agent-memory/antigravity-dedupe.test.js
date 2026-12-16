import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { hookResponse } from "./lifecycle-hook.js";
import { learningInstruction, saveLearning } from "./learning-hook.js";
import { recallTurn } from "./session-context.js";

test("Antigravity dedupe preserves the current receipt and a new user step invalidates it", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "agent-memory-agy-dedupe-"));
  const previousHome = process.env.HOME;
  process.env.HOME = home;
  t.after(() => {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    rmSync(home, { recursive: true, force: true });
  });

  const conversationId = "22222222-3333-4444-8555-666666666666";
  const transcriptPath = join(home, ".gemini/antigravity/brain", conversationId,
    ".system_generated/logs/transcript.jsonl");
  mkdirSync(dirname(transcriptPath), { recursive: true });
  const prompt = "quartz cache";
  const event = { hookEventName: "PreInvocation", invocationNum: 0, conversationId, transcriptPath,
    lastUserInput: prompt, cwd: home, workspacePaths: [home] };
  const writeUser = (step_index) => writeFileSync(transcriptPath, JSON.stringify({ type: "USER_INPUT",
    source: "USER_EXPLICIT", status: "DONE", step_index, content: prompt }) + "\n");
  const project = "git:example.test/owner/repo";
  const generation = "a".repeat(64);
  const seeded = recallTurn({ surface: "antigravity", session: conversationId, turn: "current", cwd: home,
    prompt, stepKey: "1:" }, () => ({ project, generation, results: [] }));
  const firstMarker = seeded.match(/AGENT_MEMORY_LEARNING ([a-f0-9]{32})/u)?.[0];
  assert.ok(firstMarker);
  writeUser(1);

  assert.deepEqual(hookResponse("antigravity", event), {});
  const learningState = join(home, ".config/agent-memory-policy/learning");
  const receiptFile = () => join(learningState, readdirSync(learningState).find((name) => name.startsWith("turn-")) ?? "missing");
  const firstNonce = JSON.parse(readFileSync(receiptFile(), "utf8")).nonce;
  assert.equal(firstNonce, firstMarker.split(" ")[1]);

  const oldReceipt = learningInstruction({ surface: "antigravity", session: conversationId, turn: "current",
    cwd: home, stepKey: "1:" }, { project, generation });
  const staleMarker = oldReceipt.match(/AGENT_MEMORY_LEARNING ([a-f0-9]{32})/u)?.[0];
  assert.ok(staleMarker);
  writeUser(2);
  assert.deepEqual(hookResponse("antigravity", event), {});
  assert.equal(readdirSync(learningState).some((name) => name.startsWith("turn-")), false);

  writeFileSync(transcriptPath, [
    { type: "USER_INPUT", source: "USER_EXPLICIT", status: "DONE", step_index: 2, content: prompt },
    { type: "PLANNER_RESPONSE", source: "MODEL", status: "DONE",
      content: staleMarker + " Keep only the verified step binding." },
  ].map((step) => JSON.stringify(step)).join("\n") + "\n");

  const staleStop = { ...event, hookEventName: "Stop", fullyIdle: true, terminationReason: "NO_TOOL_CALL",
    continuationActive: false };
  assert.equal(saveLearning("antigravity", staleStop), false);
});
