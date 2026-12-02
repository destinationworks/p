# 2026-12-02 — Green CI but PR still BLOCKED by an unresolved review thread

- **Status:** Resolved
- **Task/context:** Merging bot-authored PRs into `main` after `build-check-test` passed on the exact head SHA.
- **Unexpected observation or failure:** `gh pr view --json mergeStateStatus` kept reporting `BLOCKED` for a PR whose required check had passed, while an otherwise identical PR reported `CLEAN`.
- **Evidence:** The `main` ruleset requires `build-check-test` and `required_review_thread_resolution: true`. The blocked PR had one unresolved review thread from the Codex review connector (a P1 comment about the release fragment). The GraphQL `reviewThreads` query showed `isResolved: false`; after replying and calling `resolveReviewThread` the state became `CLEAN`.
- **Approaches tried:**
  - **Attempt:** Wait for or re-check CI.
    - **Outcome:** Did not work
    - **Why:** CI was already green on the head SHA; the blocker was the thread.
  - **Attempt:** Read the ruleset and the PR's `reviewThreads`, fix what the thread asked for (a fragment covering `coding-agent`), reply, resolve.
    - **Outcome:** Worked
    - **Why:** The ruleset counts bot threads the same as human ones.
- **Root cause:** Branch protection requires every review thread to be resolved, and automated reviewers open threads that nothing resolves automatically.
- **Resolution:** Address the finding, reply on the thread, resolve it, then squash-merge with `--match-head-commit`.
- **Verification:** `mergeStateStatus` changed from `BLOCKED` to `CLEAN` and the merge succeeded.
- **Prevention/follow-up:** When a PR is `BLOCKED` with green checks, query `reviewThreads` before looking elsewhere.
- **Reusable learning:** `BLOCKED` does not mean CI; check the ruleset's other rules, especially review-thread resolution, and never resolve a thread without addressing what it says.
- **References:** `gh api repos/destinationworks/p/rulesets` (ruleset `main`), the GraphQL `reviewThreads` and `resolveReviewThread` API.
