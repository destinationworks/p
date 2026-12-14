# 2026-12-15 — P runtime smoke policy and provider authentication

- **Status:** Partial
- **Task/context:** Run the installed P CLI smoke after reinstalling the Agent Memory integration change.
- **Unexpected observation or failure:** The initial smoke using `--completion-mode implicit` stopped locally because the active task-verification policy required `explicit_finish`. Retrying with the supported stricter mode reached the configured provider and returned `401 Invalid API Key`.
- **Evidence:** `./reinstall.sh` exited successfully and installed the expected source revision. The first P invocation failed during session-policy validation; the second returned the sanitized 401 error. No credential value was read or recorded.
- **Approaches tried:**
  - **Attempt:** Run the smoke with `--completion-mode implicit`.
    - **Outcome:** Did not work.
    - **Why:** The active `auto` task-verification policy requires explicit finish mode before session startup.
  - **Attempt:** Retry with `--completion-mode explicit_finish`.
    - **Outcome:** Partial.
    - **Why:** The CLI passed local policy validation and reached the configured endpoint, which rejected the presented API key.
- **Root cause:** The profile's `auto` task-verification policy explains the first failure. The exact source of the provider's 401 remains unverified; it may be a stale client credential or a server-side selector mismatch.
- **Resolution:** Keep the successful reinstall. Use `explicit_finish` for this profile's smoke and leave authentication unchanged until the exact consumer and credential generation can be verified through the guarded auth workflow.
- **Verification:** The installed CLI version and source marker matched the committed install candidate. The provider-backed smoke remains unverified because of the 401 response.
- **Prevention/follow-up:** Check the effective task-verification policy before choosing a completion mode. Never print or hand-edit auth material; resolve provider 401s through the repository's inventory, synchronization, and generation-bound verification procedure.
- **Reusable learning:** A CLI can pass package and install checks while a live provider request still fails; report install and runtime acceptance separately, and do not change authentication to make a smoke test pass.
- **References:** `packages/coding-agent/src/core/task-verification-session-runtime.ts`; `packages/coding-agent/src/cli/argument-values.ts`.
