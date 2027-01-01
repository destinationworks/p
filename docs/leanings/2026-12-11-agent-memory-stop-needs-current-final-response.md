# 2026-12-11 — Agent Memory needs the current final response

- **Status:** Resolved
- **Task/context:** Add completion capture to the managed Agent Memory clients.
- **Unexpected observation or failure:** Antigravity's Stop event supplies a transcript path and may fire before background work has finished. The compact transcript can contain a previous answer, planner tool calls, and truncated records.
- **Evidence:** The documented Stop event and the field names, record types, and status values from local compact transcripts agree. A synthetic stale transcript with a newer user step has no corresponding final reply yet.
- **Approaches tried:**
  - **Attempt:** Select the last planner entry from the transcript.
    - **Outcome:** Did not work
    - **Why:** A prior answer or a tool-calling step could be mistaken for the current completion.
  - **Attempt:** Require an idle successful Stop, verify the expected transcript, and correlate the final model entry with the current user input and a fresh per-turn marker.
    - **Outcome:** Worked
    - **Why:** A missing, stale, truncated, or unfinished answer cannot yield an authorized note.
- **Root cause:** The host does not send final assistant text in the Stop payload, and the transcript may lag the runtime.
- **Resolution:** Use the bounded compact transcript and skip capture if it cannot establish ownership of the current answer.
- **Verification:** The transcript and lifecycle regression tests cover stale answers, continuations, unsupported paths, truncated content, and one write per verified completion.
- **Prevention/follow-up:** Keep the shell hook best effort and preserve the live integration check separately from parser tests.
- **Reusable learning:** Treat an event's transcript reference as a candidate data source. Verify scope, current turn, and completion before writing to memory.
- **References:** `integrations/agent-memory/antigravity-answer.test.js`, `integrations/agent-memory/learning-lifecycle.test.js`
