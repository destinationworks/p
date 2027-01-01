# 2026-12-14 — Check proposed learning text on both sides of the gateway

- **Status:** Resolved
- **Task/context:** Verify that automatic project learning stores generic technical findings.
- **Unexpected observation or failure:** The hook accepted a synthetic personal appointment reminder. The gateway accepted the same class of note directly.
- **Evidence:** The local regression returned true and the gateway test reported a missing rejection. Both exercised the public write path with a valid project and generation.
- **Approaches tried:**
  - **Attempt:** Use the original ASCII word boundaries and digit count.
    - **Outcome:** Did not work
    - **Why:** Separators hid credential terms and grouped numbers. The original filter also missed common personal data categories.
  - **Attempt:** Check normalized Unicode words and digit groups using one shared validator.
    - **Outcome:** Worked
    - **Why:** The same examples are now rejected before the local call and before the backend write.
- **Root cause:** A valid turn proves that the request belongs to the conversation. It provides no proof that the proposed sentence is safe to retain.
- **Resolution:** Reject common personal and credential indicators and grouped identifiers. Preserve the original text for accepted technical facts.
- **Verification:** The isolated hook and gateway tests passed. A separate test simulates a lost confirmation and verifies that the same note is suppressed while a different technical fact can still be stored.
- **Prevention/follow-up:** Keep filters matched on the client and gateway. These checks are heuristic. Continue to require safe generic wording and verify uncertain outcomes by scoped search.
- **Reusable learning:** Validate the content and the ownership of each proposed write independently.
- **References:** `integrations/agent-memory/learning-hook.test.js`, `integrations/agent-memory/memory-service.test.js`
