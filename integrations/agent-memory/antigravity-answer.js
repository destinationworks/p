import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";

const MAX_TAIL_BYTES = 128 * 1024;

function sameRequest(content, prompt) {
  if (content === prompt) return true;
  if (typeof content !== "string") return false;
  const prefix = "<USER_REQUEST>\n" + prompt + "\n</USER_REQUEST>\n";
  if (!content.startsWith(prefix)) return false;
  const metadata = content.slice(prefix.length);
  if (/<\/?USER_REQUEST>/u.test(metadata)) return false;
  return /^<ADDITIONAL_METADATA>\n[\s\S]*\n<\/ADDITIONAL_METADATA>(?:\n<USER_SETTINGS_CHANGE>\n[\s\S]*\n<\/USER_SETTINGS_CHANGE>)?$/u.test(metadata);
}

export function singleAntigravityWorkspace(input) {
  if (!Array.isArray(input.workspacePaths) || input.workspacePaths.length !== 1 ||
    typeof input.cwd !== "string" || typeof input.workspacePaths[0] !== "string" ||
    !isAbsolute(input.cwd) || !isAbsolute(input.workspacePaths[0])) return false;
  const location = relative(realpathSync(input.workspacePaths[0]), realpathSync(input.cwd));
  return location !== ".." && !location.startsWith(".." + sep) && !isAbsolute(location);
}

export function antigravityAnswer(input, home = homedir()) {
  if (input.fullyIdle !== true || input.terminationReason !== "NO_TOOL_CALL" ||
    input.error || !singleAntigravityWorkspace(input) ||
    typeof input.lastUserInput !== "string" || !input.lastUserInput.trim() ||
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(input.conversationId ?? "")) return;
  const claimed = typeof input.transcriptPath === "string"
    ? input.transcriptPath.replace(/^~\//u, home + "/") : "";
  const physicalHome = realpathSync(home);
  // The CLI can advertise the full log. Only open its compact sibling.
  const name = claimed.endsWith("transcript_full.jsonl") ? "transcript_full.jsonl" : "transcript.jsonl";
  const directory = ["antigravity", "antigravity-cli", "antigravity-ide"]
    .map((client) => join(".gemini", client, "brain", input.conversationId, ".system_generated/logs"))
    .find((path) => claimed === join(home, path, name) || claimed === join(physicalHome, path, name));
  if (!directory || realpathSync(claimed) !== join(physicalHome, directory, name)) return;
  const expected = join(physicalHome, directory, "transcript.jsonl");
  if (realpathSync(expected) !== expected) return;
  const fd = openSync(expected, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let body;
  let offset;
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || (process.getuid && stat.uid !== process.getuid())) return;
    offset = Math.max(0, stat.size - MAX_TAIL_BYTES);
    const bytes = Buffer.alloc(stat.size - offset);
    if (readSync(fd, bytes, 0, bytes.length, offset) !== bytes.length ||
      fstatSync(fd).size !== stat.size) return;
    body = bytes.toString("utf8");
  } finally {
    closeSync(fd);
  }
  if (!body.endsWith("\n")) return;
  const lines = body.trimEnd().split("\n");
  if (offset) lines.shift();
  let answer;
  for (const line of lines.reverse()) {
    const step = JSON.parse(line);
    if (step.type === "USER_INPUT") {
      return step.source === "USER_EXPLICIT" && step.status === "DONE" && sameRequest(step.content, input.lastUserInput) && !step.truncated_fields?.includes("content")
        ? answer : undefined;
    }
    if (step.type === "PLANNER_RESPONSE" && answer === undefined) {
      if (step.source !== "MODEL" || step.status !== "DONE" || typeof step.content !== "string" || step.tool_calls?.length ||
        step.truncated_fields?.includes("content")) return;
      answer = step.content;
    }
  }
}
