# 2026-11-19 — Model switch prompt preservation, compiler serialization, and identity latching

- **Status:** Resolved
- **Task/context:** Investigating why switching models in `p` caused missing `<session_state_protocol>` / `<subagent_profiles>` sections and concurrent model-compiler calls mid-turn in `packages/coding-agent`.
- **Unexpected observation or failure:**
  1. `refreshModelKeyedProjectInstructions` overwrote `self.agent.state.systemPrompt` with `self._baseSystemPrompt` alone, dropping `self._lastRuntimePromptComponents.combinedPrompt` (`<session_state_protocol>` and `<subagent_profiles>`).
  2. Calling `setModel` or `cycleModel` concurrently or mid-turn triggered overlapping `prepareProjectInstructions` model-compiler requests and could clobber the active turn's system prompt and project-rule gate.
  3. Switching models mid-turn with deferred instruction refresh risked compiling with the new model under the previous model's compiler identity during `beforeToolCall`/`afterToolCall` `preserveCompilerIdentity` refreshes, and firing `model_select` inside the switch lock risked deadlocking re-entrant `setModel` listeners.
- **Evidence:**
  - `AgentSession.setModel` previously called `_projectInstructions.refresh()` directly and set `agent.state.systemPrompt = _baseSystemPrompt`.
  - Regression tests in `packages/coding-agent/test/suite/regressions/model-switch-prompt-and-concurrency.test.ts` and `model-switch-reentrancy-and-identity.test.ts` reproduce and verify each race and prompt-loss path.
- **Approaches tried:**
  - **Attempt:** Rebuilding `systemPrompt` with `_baseSystemPrompt` alone and refreshing unconditionally during `setModel`.
    - **Outcome:** Did not work
    - **Why:** Discards `_lastRuntimePromptComponents.combinedPrompt`, permits overlapping compiler runs on concurrent switches, and corrupts active turn state when invoked mid-turn.
  - **Attempt:** Serializing model switches via `_modelSwitchChain`, preserving runtime prompt sections in `applyBaseSystemPromptPreservingRuntime`, deferring mid-turn refreshes until idle (`_pendingModelProjectInstructionRefresh`), latching `lastCompilerModel` in `createSessionProjectInstructionController`, and emitting `model_select` after releasing `_modelSwitchChain`.
    - **Outcome:** Worked
    - **Why:** Eliminates overlapping compilations, keeps active turn prompts/gates intact, allows re-entrant `model_select` listeners and `before_agent_start` model switches, and keeps cached compiler identities aligned with the model that compiled them.
- **Root cause:** Unserialized model switches lacked runtime-prompt preservation, active-turn deferral, identity latching across deferred refreshes, and post-lock event emission.
- **Resolution:** Extracted `model-switch-project-instructions.ts`, serialized `createProjectInstructionController.refresh()`, latched `lastCompilerModel` in `session-controller.ts`, and moved `_emitModelSelect` outside `runSerializedModelSwitch` and `trackActivePromptTurn` around `_runAgentPrompt`/compaction.
- **Verification:** Passed Vitest regression suites (`model-switch-prompt-and-concurrency.test.ts`, `model-switch-reentrancy-and-identity.test.ts`), project-instruction suites, file-structure check, typecheck, and unit suite.
- **Prevention/follow-up:** Keep model-switch system prompt updates routed through `applyBaseSystemPromptPreservingRuntime` and preserve `preserveCompilerIdentity` model latching when introducing new mid-turn refresh hooks.
- **Reusable learning:** Serialize model switches outside extension event callbacks, defer compiler refreshes across active LLM turns while latching compiler identity-to-model binding, and always re-append active runtime prompt sections when rebuilding base system prompts.
- **References:**
  - `packages/coding-agent/src/core/agent-session/model-switch-project-instructions.ts`
  - `packages/coding-agent/src/core/project-instructions/controller.ts`
  - `packages/coding-agent/src/core/project-instructions/session-controller.ts`
  - `packages/coding-agent/test/suite/regressions/model-switch-prompt-and-concurrency.test.ts`
  - `packages/coding-agent/test/suite/regressions/model-switch-reentrancy-and-identity.test.ts`
