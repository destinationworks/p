# 2026-12-16 — Bind P smoke checks to the exact candidate

- **Status:** Partial
- **Task/context:** Continue runtime acceptance for Agent Memory PR #225 after the previous provider-backed smoke reported an authentication error.
- **Unexpected observation or failure:** The shell command `p` resolved to a newer `main` CLI, while PR #225's installed candidate was a separate versioned executable. The initial check through `p` therefore did not by itself identify the PR candidate being tested.
- **Evidence:** The PATH CLI resolved to P 5.0.2 from `main` at `2af746065`. The exact PR #225 candidate was P 5.0.2 built from `d85a3c4dffcdf89bc66a704b77169c2194ae8f9e`. Both were run separately with a synthetic provider-backed prompt and returned the expected one-word response without HTTP 401. No credential values were read or changed. The earlier 401 did not reproduce, and its original cause remains unknown.
- **Approaches tried:**
  - **Attempt:** Invoke the command named `p` and treat it as the PR candidate.
    - **Outcome:** Partial.
    - **Why:** PATH selected the newer `main` installation, so this confirmed the active CLI but not the intended PR artifact.
  - **Attempt:** Invoke the versioned executable built from the exact PR head.
    - **Outcome:** Worked.
    - **Why:** The response matched the synthetic expectation and no authentication error occurred.
- **Root cause:** The candidate-verification command was not initially bound to a specific installed executable. The cause of the historical HTTP 401 is still unverified.
- **Resolution:** Run provider smoke checks through the versioned executable for the exact candidate and report the artifact identity separately from the PATH CLI.
- **Verification:** The exact PR candidate returned the expected response; the same prompt through the current PATH CLI also passed. This verifies provider-backed CLI invocation only. It does not establish that the PR's lifecycle hooks were loaded by that process.
- **Prevention/follow-up:** Before a release-candidate smoke, record the source SHA and executable path, then invoke that executable directly. Keep lifecycle-hook and native Orust UI acceptance as separate checks.
- **Reusable learning:** A successful CLI invocation proves the behavior of the executable actually selected. Bind acceptance to the exact candidate path and do not infer hook or UI behavior from a generic provider smoke.
- **References:** PR #225; [`2026-12-15-p-runtime-smoke-policy-and-auth.md`](2026-12-15-p-runtime-smoke-policy-and-auth.md).
