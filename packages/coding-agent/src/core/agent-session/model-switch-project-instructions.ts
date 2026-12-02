import type { Model } from "@dst0/p-ai";
import type { AgentSession } from "./agentsession.ts";
import { persistProjectRuleSupersession } from "./project-instruction-integrity.ts";

/**
 * Apply `_baseSystemPrompt` to `agent.state.systemPrompt` while retaining any active
 * runtime prompt sections (`<session_state_protocol>` and `<subagent_profiles>`).
 */
export function applyBaseSystemPromptPreservingRuntime(self: AgentSession): void {
  const combinedRuntimePrompt = self._lastRuntimePromptComponents.combinedPrompt;
  self.agent.state.systemPrompt = combinedRuntimePrompt
    ? `${self._baseSystemPrompt}\n\n${combinedRuntimePrompt}`
    : self._baseSystemPrompt;
}

function isAgentTurnActive(self: AgentSession): boolean {
  return self.isStreaming || self._activePromptDepth > 0;
}

/**
 * Serialize model-switch operations on a session so overlapping `setModel`/`cycleModel`
 * and deferred project-instruction refreshes never race or fire concurrent compiler calls.
 */
export async function runSerializedModelSwitch<T>(self: AgentSession, operation: () => Promise<T>): Promise<T> {
  const previous = self._modelSwitchChain;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  // The chain only ever awaits gates, which always resolve, so a failed switch never blocks later ones.
  const nextChain = previous.then(() => gate);
  self._modelSwitchChain = nextChain;
  self._pendingModelSwitch = nextChain;

  try {
    await previous;
    return await operation();
  } finally {
    release();
    if (self._pendingModelSwitch === nextChain) {
      self._pendingModelSwitch = undefined;
    }
  }
}

/**
 * Wait for any in-flight serialized model switches to settle before reading model state
 * or starting a new turn. Switch errors stay with the switch caller.
 */
export async function awaitPendingModelSwitch(self: AgentSession): Promise<void> {
  while (self._pendingModelSwitch) {
    await self._pendingModelSwitch;
  }
}
/**
 * Rebuild model-keyed compiled project instructions and reset session rule gates when the effective `inputHash`
 * changes, preserving runtime prompt sections. Compiled mode only. Atomic: on failure every piece of session state
 * it touches is restored, so a pending refresh stays pending and its retry recomputes everything.
 */
async function refreshModelKeyedProjectInstructions(self: AgentSession): Promise<void> {
  const previousInstructions = self._projectInstructions.state.current;
  const previousGate = self._projectRuleGate;
  const previousReadStages = new Map(self._projectRuleReadStages);
  const previousQueuedGates = self._queuedProjectRuleGates;
  const previousProcessingQueuedTurn = self._processingQueuedProjectRuleTurn;
  const previousBasePrompt = self._baseSystemPrompt;
  const previousSystemPrompt = self.agent.state.systemPrompt;
  const previousPendingRefresh = self._pendingModelProjectInstructionRefresh;
  try {
    const prepared = await self._projectInstructions.refresh();
    if (prepared.manifest.inputHash !== previousInstructions?.manifest.inputHash) {
      self._projectRuleGate = undefined;
      self._projectRuleReadStages.clear();
      self._queuedProjectRuleGates = new WeakMap();
      self._processingQueuedProjectRuleTurn = false;
      self._baseSystemPrompt = self._rebuildSystemPrompt(self.getActiveToolNames());
      applyBaseSystemPromptPreservingRuntime(self);
      persistProjectRuleSupersession(self.sessionManager, prepared.manifest.inputHash, "model-refresh");
    }
    self._pendingModelProjectInstructionRefresh = false;
  } catch (error) {
    self._projectInstructions.state.current = previousInstructions;
    self._projectRuleGate = previousGate;
    self._projectRuleReadStages = previousReadStages;
    self._queuedProjectRuleGates = previousQueuedGates;
    self._processingQueuedProjectRuleTurn = previousProcessingQueuedTurn;
    self._baseSystemPrompt = previousBasePrompt;
    self.agent.state.systemPrompt = previousSystemPrompt;
    self._pendingModelProjectInstructionRefresh = previousPendingRefresh;
    throw error;
  }
}

/**
 * Apply a model switch. When idle, refresh model-keyed project instructions immediately and roll the switch back if
 * that fails. During a turn, defer the refresh to the start of the next turn, so the active turn keeps its compiled
 * instructions, rule gate and system prompt and no compile runs concurrently with it.
 */
export async function prepareModelSwitchWithProjectInstructions(
  self: AgentSession,
  nextModel: Model<any>,
): Promise<void> {
  const previousModel = self.agent.state.model;
  self.agent.state.model = nextModel;
  if (self._projectInstructionMode !== "compiled") return;
  if (isAgentTurnActive(self)) {
    self._pendingModelProjectInstructionRefresh = true;
    return;
  }
  try {
    await refreshModelKeyedProjectInstructions(self);
  } catch (error) {
    self.agent.state.model = previousModel;
    throw error;
  }
}

/**
 * Run a refresh deferred by a mid-turn model switch before the next turn starts. A failed refresh stays pending, so
 * the caller reports it and the next turn retries it.
 */
export async function flushPendingModelProjectInstructionRefresh(self: AgentSession): Promise<void> {
  if (!self._pendingModelProjectInstructionRefresh) return;
  await runSerializedModelSwitch(self, async () => {
    // A flush queued ahead of this one, or a turn that started while this one waited, takes precedence.
    if (!self._pendingModelProjectInstructionRefresh || isAgentTurnActive(self)) return;
    await refreshModelKeyedProjectInstructions(self);
  });
}

/**
 * Mark an active turn from the point its routes, rule gate and system prompt are captured until the agent finishes.
 * A model switch meanwhile defers its project-instruction refresh to the next turn.
 */
export async function trackActivePromptTurn<T>(self: AgentSession, runTurn: () => Promise<T>): Promise<T> {
  self._activePromptDepth += 1;
  try {
    return await runTurn();
  } finally {
    self._activePromptDepth -= 1;
  }
}
