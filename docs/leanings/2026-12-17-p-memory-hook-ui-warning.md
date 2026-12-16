# 2026-12-17 — P memory-hook warnings must not interrupt a turn

- **Status:** Resolved
- **Task/context:** Agent Memory lifecycle integration in the P extension.
- **Unexpected observation or failure:** Streaming input called the P UI notification API directly. A disconnected UI raised an exception, escaping the input hook instead of returning the intended handled response.
- **Evidence:** The new synthetic regression assertion failed with `synthetic UI failure` at the streaming-warning call before the implementation changed.
- **Approaches tried:**
  - **Attempt:** Reproduced the streaming path with a fixture whose notification method throws.
    - **Outcome:** Worked
    - **Why:** It demonstrated that an advisory warning could escape the hook and affect the active request.
  - **Attempt:** Make extension notifications best-effort and exercise streaming input, status commands, tool execution, and Stop-helper failure in the same synthetic extension fixture.
    - **Outcome:** Worked
    - **Why:** The warning remains useful when the UI is available, while a disconnected UI no longer interrupts request handling.
- **Root cause:** The streaming warning bypassed the guarded notification path used for ordinary hook warnings.
- **Resolution:** Added a shared best-effort notification helper and used it for streaming, status success, and status failure messages. The fixture now verifies that warning failures do not call the memory helper or abort the turn.
- **Verification:** `node --test integrations/agent-memory/p-extension.test.js` passed. The Agent Memory integration suite passed 54/54 tests, and `npm run check` passed.
- **Prevention/follow-up:** Keep extension UI messages advisory. Add failure-path assertions when adding a new notification site.
- **Reusable learning:** A disconnected or unavailable agent UI must not turn a notification into a blocking lifecycle-hook failure.
- **References:** `integrations/agent-memory/p-extension.ts`, `integrations/agent-memory/p-extension-fixture.js`, `integrations/agent-memory/p-extension.test.js`.
