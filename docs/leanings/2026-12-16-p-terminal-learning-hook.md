# 2026-12-16 — P learning requires the terminal agent event

- **Status:** Resolved
- **Task/context:** Complete P's Agent Memory read-and-learn lifecycle.
- **Unexpected observation or failure:** P attached recall context before model execution but had no completion callback to pass a marked learning to the helper, so the model's optional learning instruction could never produce a durable write.
- **Evidence:** The extension API defines `agent_end` with the completed `AgentMessage[]`. The synthetic extension test exercises input, context injection, failed completion, session mismatch, and one successful marked completion.
- **Approaches tried:**
  - **Attempt:** Depend on MCP tools or `turn_end` to save the fact.
    - **Outcome:** Did not work.
    - **Why:** Tool use is discretionary, and `turn_end` can occur before a tool-driven response has its final assistant message.
  - **Attempt:** Bind a random turn ID at input and read the final assistant message at `agent_end`.
    - **Outcome:** Worked.
    - **Why:** The callback exposes a completed assistant response and can reject errors, tool calls, stale sessions, and missing markers.
- **Root cause:** Read and write integration were implemented on different lifecycle paths, leaving P without a write-triggering hook.
- **Resolution:** P retains its input binding through `before_agent_start` and consumes it at `agent_end`. It sends only the last marked text line to the shared completion handler, which verifies the nonce, session, turn, project, and policy generation.
- **Verification:** `node --test integrations/agent-memory/p-extension.test.js integrations/agent-memory/learning-lifecycle.test.js` passed with synthetic data.
- **Prevention/follow-up:** Keep the user-visible final marker as the only automatic write signal, and test success, errors, duplicate callbacks, and session changes through the actual extension event contract.
- **Reusable learning:** A durable learning path needs an explicit terminal hook in each agent, correlated to the same session and turn as recall.
- **References:** `integrations/agent-memory/p-extension.ts`, `packages/coding-agent/src/core/extensions/types.ts`
