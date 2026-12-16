# 2026-12-13 — Match the Antigravity CLI completion event to its compact transcript

- **Status:** Resolved
- **Task/context:** Verify automatic learning with a real model turn in a synthetic workspace.
- **Unexpected observation or failure:** The CLI recalled a unique word and produced a valid marked fact. The gateway found zero matching writes.
- **Evidence:** A workspace-only observer reported a completed idle Stop, the CLI root, the full transcript filename and a wrapped current user entry in the adjacent compact log.
- **Approaches tried:**
  - **Attempt:** Accept the CLI directory in addition to the app directory.
    - **Outcome:** Partial
    - **Why:** The advertised filename and the representation of the user input also differed from the original fixture.
  - **Attempt:** Match the exact conversation directory, resolve only its compact transcript and verify the complete request inside the host wrapper.
    - **Outcome:** Worked
    - **Why:** The hook could bind the answer to the current request without scanning the full log or a different client directory.
- **Root cause:** The initial fixture described the app directory, a compact filename and unwrapped input. It missed all three differences in the installed CLI event.
- **Resolution:** Allow the documented client directories, accept the two known event filenames, and require the current completed answer and turn identifier.
- **Verification:** Both path and wrapper regressions reproduced the missing reply. A real CLI turn then recalled the synthetic word and produced one verified write. Exact-ID cleanup removed both test records and a new query returned none.
- **Prevention/follow-up:** Keep the CLI event in the subprocess lifecycle test and test app and IDE paths separately. Native app and IDE acceptance require independent runs.
- **Reusable learning:** Verify the filename and request representation emitted by the installed client separately from its hook documentation.
- **References:** [Hook fields](https://antigravity.google/docs/hooks/), `integrations/agent-memory/antigravity-answer.test.js`, `integrations/agent-memory/learning-lifecycle.test.js`
