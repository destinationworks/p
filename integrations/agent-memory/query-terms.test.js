import assert from "node:assert/strict";
import test from "node:test";
import {
  buildAutoRecallQuery,
  extractLatestTalkerUserUtterance,
  extractQueryUnits,
  hasMinimumQuerySignal,
  indexDocumentTokens,
  scanTagBlocks,
} from "./query-terms.js";
import { queryFor } from "./session-context.js";

test("system-tag scanning removes complete and truncated blocks without matching tag-name prefixes", () => {
  const collected = [];
  const source = "before <voice_instructions_extra>keep this</voice_instructions_extra> " +
    "<voice_instructions>drop this</voice_instructions> after";
  assert.equal(scanTagBlocks(source, "voice_instructions", { collect: collected }),
    "before <voice_instructions_extra>keep this</voice_instructions_extra>   after");
  assert.deepEqual(collected, ["drop this"]);
  assert.equal(scanTagBlocks("safe <SYSTEM_MESSAGE>hidden", "system_message", { removeUnclosed: true }), "safe ");
  assert.equal(scanTagBlocks("safe <SYSTEM_MESSAGE ", "system_message", { removeUnclosed: true }), "safe ");
  assert.equal(scanTagBlocks("safe <SYSTEM_MESSAGE ", "system_message"), "safe <SYSTEM_MESSAGE ");
});

test("query cleanup keeps safe text around malformed XML and discards truncated tails", () => {
  assert.equal(queryFor("Review <em>quartz-cache</em> and <b>cobalt-index</b>"),
    "review quartz-cache cobalt-index");
  assert.equal(queryFor("Review quartz-cache <broken attribute\n> cobalt-index"),
    "review quartz-cache broken attribute cobalt-index");
  assert.equal(queryFor("Review quartz-cache <unfinished\ncobalt-index"), "review quartz-cache");
  assert.equal(queryFor("Review quartz-cache > cobalt-index"), "review quartz-cache cobalt-index");
  assert.equal(queryFor("Review < 4 quartz-cache"), "review quartz-cache");
});

test("talker extraction keeps the latest user utterance and its continuation lines", () => {
  const transcript = [
    "<voice_instructions>ignore <talker_agent_context>prose</voice_instructions>",
    "<talker_agent_context>",
    "[user] user: earlier quartz",
    "[assistant] talker: acknowledged",
    "[user] user: latest cobalt",
    "follow-up line with cache-index",
    "[assistant] talker: finished",
    "</talker_agent_context>",
  ].join("\n");
  assert.equal(extractLatestTalkerUserUtterance(transcript), "latest cobalt follow-up line with cache-index");
  assert.equal(queryFor(transcript), "latest cobalt follow-up line cache-index");
  assert.equal(extractLatestTalkerUserUtterance("no structured user turn"), "");
  assert.equal(extractLatestTalkerUserUtterance("<talker_agent_context>talker: done</talker_agent_context>"), "");
  assert.equal(extractLatestTalkerUserUtterance("<talker_agent_context>\nuser: latest quartz"), "latest quartz");
});

test("compound query units preserve concise paths and document indexing expands compound terms", () => {
  const units = extractQueryUnits("alpha/beta", { stripBoilerplate: false });
  assert.deepEqual(units, [{ raw: "alpha/beta", parts: ["alpha", "beta"], isCompound: true }]);
  const index = indexDocumentTokens("cache-index cache-index.js /Users/demo/src/cache-index");
  assert.equal(index.tf.get("cache-index"), 2);
  assert.equal(index.tf.get("cache"), 3);
  assert.equal(index.tf.get("index"), 3);
  assert.equal(buildAutoRecallQuery("cache index"), "cache index");
  assert.equal(hasMinimumQuerySignal([]), false);
  assert.equal(hasMinimumQuerySignal([{ raw: "cache", isCompound: false }]), false);
  assert.equal(hasMinimumQuerySignal([{ raw: "cache-index", isCompound: true }]), true);
});
