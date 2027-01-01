# 2026-12-13 — Keep P input available if the memory warning fails

- **Status:** Resolved
- **Task/context:** Exercise the managed P extension when the recall subprocess exits unsuccessfully.
- **Unexpected observation or failure:** A warning thrown by a disconnected UI escaped the input handler. The request never reached the model.
- **Evidence:** The isolated extension fixture loaded a good response, staged a second one and then simulated a failed lookup. The thrown notification prevented the handler from returning its continue action.
- **Approaches tried:**
  - **Attempt:** Test only the JSON lifecycle adapter with a failed lookup.
    - **Outcome:** Partial
    - **Why:** The adapter never runs the notification handler in P.
  - **Attempt:** Run the real extension callbacks with a temporary helper and a failing UI.
    - **Outcome:** Worked
    - **Why:** This covers both failure boundaries and detects reuse of the previous prompt.
- **Root cause:** The helper exception handler depended on the warning being displayed successfully.
- **Resolution:** Clear prepared context before each request and tolerate a failed notification while returning the continue action.
- **Verification:** The new fixture failed before the fix and passed afterward. The project change test also verifies that changing identity with an unchanged generation supplies no context.
- **Prevention/follow-up:** Keep the extension fixture alongside the host adapter tests and check both the action and the context passed to the model.
- **Reusable learning:** Diagnostic callbacks must not interrupt a fallback that has already discarded unavailable data.
- **References:** `integrations/agent-memory/p-extension.test.js`, `integrations/agent-memory/lifecycle-hook.test.js`
