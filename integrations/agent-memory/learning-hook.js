import { createHash, randomBytes } from "node:crypto";
import { lstatSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { callMemory } from "./adapter.js";
import { antigravityCompletion } from "./antigravity-answer.js";
import { readPrivateFile } from "./private-io.js";
import { safeLearning } from "./learning-content.js";
import { isProjectId } from "./project-policy.js";

const learningDirectory = () => join(homedir(), ".config/agent-memory-policy/learning");
const MAX_AGE = 24 * 60 * 60 * 1000;

const hash = (...parts) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const validId = (id) => typeof id === "string" && id.length > 0 && id.length <= 2048;
const validGeneration = (value) => typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);

function protect(state) {
  mkdirSync(state, { recursive: true, mode: 0o700 });
  const attrs = lstatSync(state);
  if (!attrs.isDirectory() || attrs.mode & 0o077 || (process.getuid && attrs.uid !== process.getuid())) {
    throw new Error("Unsafe learning state");
  }
}

function turnFile(state, surface, session, turn) {
  if (!validId(session) || !validId(turn)) throw new Error("Missing learning turn");
  return join(state, "turn-" + hash(surface, session));
}

export function invalidateAntigravityTurn(session) {
  if (validId(session)) {
    const state = learningDirectory();
    protect(state);
    rmSync(turnFile(state, "antigravity", session, "current"), { force: true });
  }
}

export function learningInstruction({ surface, session, turn, cwd, stepKey }, { project, generation }, state = learningDirectory()) {
  if (!["codex", "claude", "antigravity", "orust", "p"].includes(surface) || !isProjectId(project) ||
    !validGeneration(generation) || !validId(session) || !validId(turn)) return "";
  protect(state);
  const file = turnFile(state, surface, session, turn);
  const nonce = randomBytes(16).toString("hex");
  const candidate = file + "." + nonce;
  try {
    writeFileSync(candidate, JSON.stringify({ cwd, project, generation, nonce, turn, stepKey, time: Date.now() }), {
      flag: "wx", mode: 0o600,
    });
    renameSync(candidate, file);
  } finally {
    rmSync(candidate, { force: true });
  }
  return [
    "Agent Memory can automatically store one durable project learning from your final answer.",
    "Only if you verified a reusable technical fact, add a single plain-text last line:",
    "AGENT_MEMORY_LEARNING " + nonce + " <one short self-contained sentence>",
    "Use generic technical wording. Never include secrets, customer or personal data, URLs, absolute paths, log output, or quoted user/tool text. Omit the line if no safe, durable fact was learned.",
  ].join("\n");
}

function completion(surface, input, home) {
  if (surface === "codex" && input.hook_event_name === "Stop" && input.stop_hook_active === false) {
    return { session: input.session_id, turn: input.turn_id, answer: input.last_assistant_message };
  }
  if (surface === "p" && input.hook_event_name === "Stop" && input.stop_hook_active === false) {
    return { session: input.session_id, turn: input.turn_id, answer: input.last_assistant_message };
  }
  if (surface === "claude" && input.hook_event_name === "Stop" && input.stop_hook_active === false) {
    return { session: input.session_id, turn: input.prompt_id, answer: input.last_assistant_message };
  }
  if (surface === "orust" && input.hook_event_name === "Stop") {
    return { session: input.session_id, turn: input.turn_id, answer: input.last_assistant_message };
  }
  if (surface === "antigravity" && input.hookEventName === "Stop" && input.continuationActive === false) {
    const completed = antigravityCompletion(input, home);
    return { session: input.conversationId, turn: "current", stepKey: completed?.stepKey, answer: completed?.answer };
  }
  return {};
}

export function saveLearning(surface, input, { state = learningDirectory(), call = callMemory, home = homedir() } = {}) {
  try {
    const completed = completion(surface, input, home);
    const { session, turn, answer, stepKey } = completed;
    if (typeof answer !== "string" || answer.length > 256 * 1024) return false;
    const line = answer.trimEnd().split(/\r?\n/u).at(-1);
    const match = /^AGENT_MEMORY_LEARNING ([a-f0-9]{32}) (.+)$/u.exec(line);
    if (!match || !safeLearning(match[2])) return false;
    const [, nonce, content] = match;
    const file = turnFile(state, surface, session, turn);
    const bound = JSON.parse(readPrivateFile(file, 8192, true));
    if (bound.cwd !== input.cwd || bound.turn !== turn || bound.nonce !== nonce ||
      (surface === "antigravity" && (!stepKey || bound.stepKey !== stepKey)) ||
      Date.now() - bound.time > MAX_AGE || !isProjectId(bound.project) ||
      !validGeneration(bound.generation)) return false;
    // Claim before sending. A timeout can hide a committed write, so repeated
    // events or identical notes on this Mac must not blindly resend it.
    writeFileSync(join(state, "completed-" + hash(surface, session, nonce)), "", { flag: "wx", mode: 0o600 });
    const claim = join(state, "note-" + hash(bound.project, content));
    writeFileSync(claim, "", { flag: "wx", mode: 0o600 });
    const result = call(input.cwd, "learn", { content, project: bound.project, generation: bound.generation });
    return result.saved === true && result.project === bound.project && result.generation === bound.generation;
  } catch {
    return false;
  }
}
