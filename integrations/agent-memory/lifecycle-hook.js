import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { readStream } from "./private-io.js";
import { singleAntigravityWorkspace } from "./antigravity-answer.js";
import { invalidateAntigravityTurn, saveLearning } from "./learning-hook.js";
import { recallTurn } from "./session-context.js";

export function hookResponse(surface, input, recall = recallTurn) {
  const antigravity = surface === "antigravity";
  const p = surface === "p" || surface === "orust";
  const event = input.hook_event_name ?? input.hookEventName;
  if (event === "Stop") {
    if (surface === "codex" || surface === "claude" || surface === "antigravity" || surface === "orust") saveLearning(surface, input);
    return antigravity ? { decision: "stop" } : {};
  }
  if (!p && event !== (antigravity ? "PreInvocation" : "UserPromptSubmit")) return {};
  try {
    if (antigravity && typeof input.invocationNum !== "number") throw new Error("Missing invocation number");
    if (antigravity && input.invocationNum === 0) invalidateAntigravityTurn(input.conversationId);
    const context = recall({
      surface,
      session: input.session_id ?? input.conversationId,
      cwd: input.cwd,
      turn: antigravity ? (input.invocationNum === 0 && singleAntigravityWorkspace(input) ? "current" : undefined)
        : surface === "claude" ? input.prompt_id : input.turn_id,
      prompt: antigravity && input.invocationNum > 0 ? "" : input.prompt ?? input.lastUserInput ?? "",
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
