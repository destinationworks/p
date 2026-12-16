import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import { extractLatestTalkerUserUtterance, scanTagBlocks } from "./query-terms.js";

const MAX_TAIL_BYTES = 128 * 1024;
const UUID_RE = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;

function sameRequest(content, prompt) {
  const left = normalizeRequest(content);
  const right = normalizeRequest(prompt);
  return Boolean(left && right && left === right);
}

function normalizeRequest(text) {
  if (typeof text !== "string" || !text.trim()) return "";
  let out = text.trim();
  const tags = ["USER_REQUEST", "ADDITIONAL_METADATA", "USER_SETTINGS_CHANGE", "voice_instructions", "talker_agent_context"];
  for (const tag of tags) {
    const escaped = tag.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
    const opens = out.match(new RegExp("<" + escaped + "(?:\\s[^>]*)?>", "giu")) ?? [];
    const closes = out.match(new RegExp("</" + escaped + ">", "giu")) ?? [];
    if (opens.length !== closes.length) return "";
  }
  if (/<USER_REQUEST(?:\s[^>]*)?>/iu.test(out) &&
    (out.match(/<USER_REQUEST(?:\s[^>]*)?>/giu) ?? []).length !== 1) return "";
  if (/<\/USER_REQUEST>/iu.test(out) &&
    (out.match(/<\/USER_REQUEST>/giu) ?? []).length !== 1) return "";
  const voice = extractLatestTalkerUserUtterance(out);
  if (voice) return voice.trim();
  out = out.replace(/^Comments on artifact URI:[^\r\n]*(?:\r?\n){2}/u, "");
  const userRequests = [];
  const outsideRequest = scanTagBlocks(out, "USER_REQUEST", { collect: userRequests });
  if (userRequests.length) {
    if (userRequests.length !== 1 || /<\/?USER_REQUEST(?:\s[^>]*)?>/iu.test(userRequests[0])) return "";
    let residue = outsideRequest;
    for (const tag of ["ADDITIONAL_METADATA", "USER_SETTINGS_CHANGE", "voice_instructions"]) {
      residue = scanTagBlocks(residue, tag, { removeUnclosed: false });
    }
    residue = residue.replace(/^Comments on artifact URI:[^\r\n]*(?:\r?\n){2}/u, "")
      .replace(/(?:\r?\n)*\[file "[^"\r\n]*"\](?:\r?\n)*$/u, "");
    if (residue.trim()) return "";
    return userRequests[0].trim();
  }
  for (const tag of ["ADDITIONAL_METADATA", "USER_SETTINGS_CHANGE", "voice_instructions"]) {
    out = scanTagBlocks(out, tag, { removeUnclosed: false });
  }
  out = out.replace(/(?:\r?\n)*\[file "[^"\r\n]*"\](?:\r?\n)*$/u, "");
  return out.trim();
}

function matchesUserInputStep(step, rawPrompt) {
  if (step.source !== "USER_EXPLICIT" || step.status !== "DONE") return false;
  if (step.truncated_fields?.includes("content")) return false;
  if (typeof step.content !== "string") return false;
  return sameRequest(step.content, rawPrompt);
}

function userStepKey(step) {
  const index = Number.isSafeInteger(step.step_index) || (typeof step.step_index === "string" && step.step_index.trim())
    ? String(step.step_index) : "";
  const createdAt = typeof step.created_at === "string" || typeof step.created_at === "number"
    ? String(step.created_at) : "";
  return index || createdAt ? index + ":" + createdAt : undefined;
}

export function singleAntigravityWorkspace(input) {
  if (!Array.isArray(input.workspacePaths) || input.workspacePaths.length !== 1 ||
    typeof input.cwd !== "string" || typeof input.workspacePaths[0] !== "string" ||
    !isAbsolute(input.cwd) || !isAbsolute(input.workspacePaths[0]) ||
    (input.rootConversationId !== undefined && input.rootConversationId !== input.conversationId)) return false;
  const location = relative(realpathSync(input.workspacePaths[0]), realpathSync(input.cwd));
  return location !== ".." && !location.startsWith(".." + sep) && !isAbsolute(location);
}

function resolveTranscriptPath(input, home) {
  if (!UUID_RE.test(input.conversationId ?? "")) return null;
  const claimed = typeof input.transcriptPath === "string"
    ? input.transcriptPath.replace(/^~\//u, home + "/") : "";
  const physicalHome = realpathSync(home);
  // The CLI can advertise the full log. Only open its compact sibling.
  const name = claimed.endsWith("transcript_full.jsonl") ? "transcript_full.jsonl" : "transcript.jsonl";
  const directory = ["antigravity", "antigravity-cli", "antigravity-ide"]
    .map((client) => join(".gemini", client, "brain", input.conversationId, ".system_generated/logs"))
    .find((path) => claimed === join(home, path, name) || claimed === join(physicalHome, path, name));
  if (!directory) return null;
  return { claimed, physicalHome, directory, name, expected: join(physicalHome, directory, "transcript.jsonl") };
}

function readTranscriptTail(resolved) {
  let realClaimed;
  try {
    realClaimed = realpathSync(resolved.claimed);
  } catch {
    return null;
  }
  if (realClaimed !== join(resolved.physicalHome, resolved.directory, resolved.name)) return null;
  let realExpected;
  try {
    realExpected = realpathSync(resolved.expected);
  } catch {
    return null;
  }
  if (realExpected !== resolved.expected) return null;

  let fd;
  try {
    fd = openSync(resolved.expected, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    return null;
  }
  let body;
  let offset;
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || (process.getuid && stat.uid !== process.getuid())) return null;
    if (stat.size === 0) return { lines: [] };
    offset = Math.max(0, stat.size - MAX_TAIL_BYTES);
    const bytes = Buffer.alloc(stat.size - offset);
    if (readSync(fd, bytes, 0, bytes.length, offset) !== bytes.length ||
      fstatSync(fd).size !== stat.size) return null;
    body = bytes.toString("utf8");
  } finally {
    closeSync(fd);
  }
  if (!body.endsWith("\n")) return null;
  const lines = body.trimEnd().split("\n");
  if (offset) lines.shift();
  return { lines };
}

export function isAntigravityUserTurn(input, home = homedir()) {
  const rawPrompt = input?.prompt ?? input?.lastUserInput ?? "";
  if (typeof rawPrompt !== "string" || !rawPrompt.trim()) return { allowed: false };
  if (typeof input?.transcriptPath !== "string" || !input.transcriptPath.trim()) {
    return { allowed: false };
  }
  try {
    const resolved = resolveTranscriptPath(input, home);
    if (!resolved) return { allowed: false };
    const tail = readTranscriptTail(resolved);
    if (!tail || tail.lines.length === 0) return { allowed: false };
    const step = JSON.parse(tail.lines.at(-1));
    if (step.type !== "USER_INPUT" || !matchesUserInputStep(step, rawPrompt)) return { allowed: false };
    const stepKey = userStepKey(step);
    if (!stepKey) return { allowed: false };
    return { allowed: true, stepKey };
  } catch {
    return { allowed: false };
  }
}

export function antigravityCompletion(input, home = homedir()) {
  if (input.fullyIdle !== true || input.terminationReason !== "NO_TOOL_CALL" ||
    input.error || !singleAntigravityWorkspace(input) ||
    typeof input.lastUserInput !== "string" || !input.lastUserInput.trim()) return;
  const resolved = resolveTranscriptPath(input, home);
  if (!resolved) return;
  const tail = readTranscriptTail(resolved);
  if (!tail || !tail.lines.length) return;
  let answer;
  for (const line of tail.lines.reverse()) {
    const step = JSON.parse(line);
    if (step.type === "USER_INPUT") {
      if (!matchesUserInputStep(step, input.lastUserInput) || !answer) return;
      return { answer, stepKey: userStepKey(step) };
    }
    // The SDK inserts the recalled system message between the user step
    // and the model. Earlier tool work cannot itself supply a final answer.
    if (answer !== undefined) {
      if (step.status !== "DONE") return;
      if (step.type === "SYSTEM_MESSAGE" && step.source === "SYSTEM_SDK") continue;
      if (step.source !== "MODEL" || !step.type || step.type === "SYSTEM_MESSAGE" ||
        step.type === "ERROR_MESSAGE" || (step.type === "PLANNER_RESPONSE" && !step.tool_calls?.length)) return;
      continue;
    }
    if (step.type !== "PLANNER_RESPONSE" || step.source !== "MODEL" || step.status !== "DONE" ||
      typeof step.content !== "string" || step.tool_calls?.length || step.truncated_fields?.includes("content")) return;
    answer = step.content;
  }
}

export function antigravityAnswer(input, home = homedir()) {
  return antigravityCompletion(input, home)?.answer;
}
