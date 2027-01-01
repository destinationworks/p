# 2026-12-16 — Antigravity recall and learning need exact current-turn binding

- **Status:** Resolved
- **Task/context:** Harden Agent Memory recall and optional learning for Antigravity hooks.
- **Unexpected observation or failure:** Missing or empty compact transcripts could still authorize recall. Substring matching could treat a longer or shorter request as the same turn. The Stop handler could also accept a learning marker against a different user step in the same conversation.
- **Evidence:** Focused regressions in `integrations/agent-memory/antigravity-turn.test.js`, `antigravity-answer.test.js`, and `learning-lifecycle.test.js` cover absent, empty, malformed, truncated, mismatched, error, unknown, and exact wrapped transcript steps.
- **Approaches tried:**
  - **Attempt:** Reuse general prompt cleanup and compare normalized snippets.
    - **Outcome:** Did not work.
    - **Why:** Cleanup is designed for retrieval and can erase distinctions required for host-event correlation.
  - **Attempt:** Require the latest explicit user step, compare its known wrappers exactly, and bind the learning receipt to its transcript step key.
    - **Outcome:** Worked.
    - **Why:** Missing or ambiguous host evidence fails closed, and a marker from another step cannot authorize a write.
- **Root cause:** Recall eligibility and learning completion used permissive fallbacks without binding the transcript evidence to one exact human turn.
- **Resolution:** Antigravity preflight now requires a valid compact transcript, one supported workspace, an exact untruncated latest `USER_INPUT`, and valid invocation metadata. Completion and learning require an exact matching request, and learning receipts include the current user-step key.
- **Verification:** `node --test integrations/agent-memory/antigravity-answer.test.js integrations/agent-memory/antigravity-turn.test.js integrations/agent-memory/learning-lifecycle.test.js` passed.
- **Prevention/follow-up:** Keep transcript correlation separate from search-query sanitization. Add a negative case whenever a hook accepts a missing field, truncated value, substring, error step, or unknown latest step.
- **Reusable learning:** Host lifecycle hooks should fail closed on missing or ambiguous turn identity and compare exact normalized user text.
- **References:** `integrations/agent-memory/antigravity-answer.js`, `integrations/agent-memory/lifecycle-hook.js`
