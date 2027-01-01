import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { pathToFileURL } from "node:url";
import { readStream } from "./private-io.js";
import { isAntigravityUserTurn, singleAntigravityWorkspace } from "./antigravity-answer.js";
import { invalidateAntigravityTurn, saveLearning } from "./learning-hook.js";
import { hasDuplicateRecall, recallTurn } from "./session-context.js";

export function hookResponse(surface, input, recall = recallTurn, home = homedir()) {
  const antigravity = surface === "antigravity";
  const p = surface === "p" || surface === "orust";
  const event = input.hook_event_name ?? input.hookEventName;
  if (event === "Stop") {
    if (surface === "codex" || surface === "claude" || surface === "antigravity" || surface === "orust" || surface === "p") {
      saveLearning(surface, input, { home });
    }
    return antigravity ? { decision: "stop" } : {};
  }
  if (!p && event !== (antigravity ? "PreInvocation" : "UserPromptSubmit")) return {};
  try {
    if (antigravity && (!Number.isSafeInteger(input.invocationNum) || input.invocationNum < 0)) return {};
    if (antigravity && input.invocationNum > 0) return {};
    if (antigravity && !singleAntigravityWorkspace(input)) return {};
    const prompt = input.prompt ?? input.lastUserInput ?? "";
    let stepKey;
    if (antigravity) {
      const turnCheck = isAntigravityUserTurn(input, home);
      if (!turnCheck.allowed) return {};
      stepKey = turnCheck.stepKey;
    }
    const session = input.session_id ?? input.conversationId;
    const turn = antigravity
      ? (singleAntigravityWorkspace(input) ? "current" : undefined)
      : surface === "claude" ? input.prompt_id : input.turn_id;
    if (antigravity && recall === recallTurn) {
      if (hasDuplicateRecall({ surface, session, turn, prompt, stepKey })) return {};
      invalidateAntigravityTurn(input.conversationId);
    }
    const context = recall({
      surface,
      session,
      cwd: input.cwd,
      turn,
      prompt,
      stepKey,
    });
    if (p) return { ok: true, context: typeof context === "string" ? context : "" };
    if (antigravity) return context ? { injectSteps: [{ systemMessage: { systemMessage: context } }] } : {};
    return context ? { hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: context } } : {};
  } catch {
    // Fail-open by design: Agent Memory is best-effort context, isolation is
    // enforced server-side at the gateway. A recall failure must never block,
    // terminate, or error the agent turn on any harness.
    if (p) return { ok: true, context: "" };
    return {};
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    const surface = process.argv[2];
    if (!["codex", "claude", "antigravity", "p", "orust"].includes(surface)) throw new Error("Unknown lifecycle adapter");
    const request = JSON.parse(await readStream(process.stdin, 1024 * 1024));
    process.stdout.write(JSON.stringify(hookResponse(surface, request)) + "\n");
  } catch {
    // Never signal a blocking exit code to the harness; emit a no-op response.
    process.stdout.write("{}\n");
  }
}
