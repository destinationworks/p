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

/**
 * Return whether an agent turn or streaming run is currently active.
 */
export function isAgentTurnActive(self: AgentSession): boolean {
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
 * or starting a new turn. Errors remain with the original switch caller.
 */
export async function awaitPendingModelSwitch(self: AgentSession): Promise<void> {
  while (self._pendingModelSwitch) {
    await self._pendingModelSwitch.catch(() => {});
  }
}

/**
 * Rebuild model-keyed compiled project instructions and update session rule gates when
 * the effective `inputHash` changes, preserving runtime prompt sections.
 */
export async function refreshModelKeyedProjectInstructions(self: AgentSession): Promise<void> {
  if (self._projectInstructionMode !== "compiled") {
    self._pendingModelProjectInstructionRefresh = false;
    return;
  }
  const previousInputHash = self._projectInstructions.state.current?.manifest.inputHash;
  const prepared = await self._projectInstructions.refresh();
  if (prepared.manifest.inputHash === previousInputHash) {
    self._pendingModelProjectInstructionRefresh = false;
    return;
  }
  self._projectRuleGate = undefined;
  self._projectRuleReadStages.clear();
  self._queuedProjectRuleGates = new WeakMap();
  self._processingQueuedProjectRuleTurn = false;
  self._baseSystemPrompt = self._rebuildSystemPrompt(self.getActiveToolNames());
  applyBaseSystemPromptPreservingRuntime(self);
  persistProjectRuleSupersession(self.sessionManager, prepared.manifest.inputHash, "model-refresh");
  self._pendingModelProjectInstructionRefresh = false;
}

/**
 * Apply a model switch and refresh model-keyed project instructions immediately when idle,
 * or defer the instruction refresh until the active turn finishes so no concurrent
 * compiler call or mid-turn system prompt/gate clobber occurs.
 */
export async function prepareModelSwitchWithProjectInstructions(
  self: AgentSession,
  nextModel: Model<any>,
): Promise<void> {
  const previousModel = self.agent.state.model;
  if (self._projectInstructionMode !== "compiled") {
    self.agent.state.model = nextModel;
    self._pendingModelProjectInstructionRefresh = false;
    return;
  }
  if (isAgentTurnActive(self)) {
    self.agent.state.model = nextModel;
    self._pendingModelProjectInstructionRefresh = true;
    return;
  }
  const previousInstructions = self._projectInstructions.state.current;
  const previousGate = self._projectRuleGate;
  const previousReadStages = new Map(self._projectRuleReadStages);
  const previousQueuedGates = self._queuedProjectRuleGates;
  const previousProcessingQueuedTurn = self._processingQueuedProjectRuleTurn;
  const previousBasePrompt = self._baseSystemPrompt;
  const previousSystemPrompt = self.agent.state.systemPrompt;
  const previousPendingRefresh = self._pendingModelProjectInstructionRefresh;
  self.agent.state.model = nextModel;
  try {
    await refreshModelKeyedProjectInstructions(self);
  } catch (error) {
    self.agent.state.model = previousModel;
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
 * Flush any deferred mid-turn model-switch instruction refresh once no turn is active.
 */
export async function flushPendingModelProjectInstructionRefresh(
  self: AgentSession,
  options: { swallowErrors?: boolean } = {},
): Promise<void> {
  if (!self._pendingModelProjectInstructionRefresh) return;
  if (self._projectInstructionMode !== "compiled") {
    self._pendingModelProjectInstructionRefresh = false;
    return;
  }
  if (isAgentTurnActive(self)) return;
  try {
    await runSerializedModelSwitch(self, async () => {
      if (!self._pendingModelProjectInstructionRefresh || isAgentTurnActive(self)) return;
      await refreshModelKeyedProjectInstructions(self);
    });
  } catch (error) {
    if (!options.swallowErrors) throw error;
  }
}

/**
 * Mark an active turn across prompt preparation and agent execution, flushing any
 * mid-turn model-switch instruction refresh once the session returns to idle.
 */
export async function trackActivePromptTurn<T>(self: AgentSession, runTurn: () => Promise<T>): Promise<T> {
  self._activePromptDepth += 1;
  try {
    return await runTurn();
  } finally {
    self._activePromptDepth = Math.max(0, self._activePromptDepth - 1);
    await flushPendingModelProjectInstructionRefresh(self, { swallowErrors: true });
  }
}
