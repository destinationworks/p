# 2026-12-12 — Keep the agent available when project recall fails

- **Status:** Resolved
- **Task/context:** Reconcile the managed Agent Memory source with the installed lifecycle adapters.
- **Unexpected observation or failure:** The committed Codex adapter returned a blocking hook decision when a synthetic gateway lookup failed. The installed adapter continued without injecting memory.
- **Evidence:** The offline regression reproduced the blocking result from the source. The installed hook returned an empty result for the same failure.
- **Approaches tried:**
  - **Attempt:** Treat a failed lookup as a reason to block the whole agent turn.
    - **Outcome:** Did not work
    - **Why:** A memory service outage disabled ordinary replies in addition to denying recall.
  - **Attempt:** Omit memory context when lookup, workspace identity, or the policy generation cannot be verified.
    - **Outcome:** Worked
    - **Why:** The agent can reply while the gateway still authorizes project reads and writes independently.
- **Root cause:** The source retained the previous blocking behavior after the installed adapters were updated during outage recovery.
- **Resolution:** Bring the deployed behavior into source and update the lifecycle, scope-change, and invalid-workspace regression tests.
- **Verification:** The 14 focused Agent Memory tests passed. Project-scope tests cover authorization in both directions and reject writes with a stale generation.
- **Prevention/follow-up:** Start a new chat after changing project scope. Existing conversation messages can retain previously loaded context.
- **Reusable learning:** Keep failure to retrieve project memory separate from permission to continue an ordinary turn.
- **References:** `integrations/agent-memory/README.md`, `integrations/agent-memory/lifecycle-hook.test.js`
