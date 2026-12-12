# 2026-12-13 — A failed reinstall's restore left code indexing stopped under memory pressure

- **Status:** Resolved
- **Task/context:** Reinstalling p from `main` on a Linux host whose free memory is mostly held by a CI virtual machine (about 3 GiB available).
- **Unexpected observation or failure:** The candidate runtime built and relinked, but its install-time semantic-search smoke failed. Automatic restoration of the previous runtime then failed the same way, and the code-indexing service was left stopped (`systemctl --user is-active` returned `inactive`) until it was started by hand.
- **Evidence:** Both smokes ended with `CodeRagError: Embedding server exited before readiness (code 1)`. Starting the embedding server by hand showed the cause: `Refusing to load Qwen/Qwen3-Embedding-0.6B: insufficient system memory for the embedding model and safety reserve. System available: 3.06 GiB`. The service unit already pointed to the restored runtime. Only `systemctl --user enable --now` was skipped, because `install-indexing-service.js` runs the smoke before starting the service.
- **Approaches tried:**
  - **Attempt:** Skip the smoke for any reinstall.
    - **Outcome:** Rejected.
    - **Why:** The smoke is the gate that proves a new runtime works. A candidate must still fail on it.
  - **Attempt:** Mark only the restoration (`P_INDEXING_RESTORING_VERIFIED_RUNTIME=1`, set by `run_centralized_install_candidate`). For that run, report a failed smoke and still start the service.
    - **Outcome:** Worked.
    - **Why:** The restored runtime passed the same smoke when it became `current`. A repeat failure during restoration reflects the host's state at that moment, and a running, previously verified service is better than none.
- **Root cause:** Restoration reused the full install path, including the smoke gate meant for new candidates, so a transient environmental failure blocked the service start.
- **Resolution:** `verifySemanticSearchBeforeStart` in `scripts/indexing-semantic-smoke-runner.js` wraps the smoke. It rethrows for a normal install and warns for a marked restoration. `scripts/central-install-transaction.sh` sets the marker only for the restoration run.
- **Verification:** `scripts/indexing-semantic-smoke-runner.test.js` covers a fresh install still failing, a restoration warning and continuing, and a passing smoke unchanged. `scripts/central-install-transaction.test.js` checks that only the restoration run sees the marker.
- **Prevention/follow-up:** The marker takes effect only when the previous runtime already contains this code. Older runtimes still need `systemctl --user start com.dst.p.code-index` (or `launchctl kickstart`) after such a failure. On memory-constrained hosts, run a reinstall when the large consumers are idle; the new candidate still requires a passing smoke.
- **Reusable learning:** A rollback path must not reuse a gate that only new artifacts need. Restoring something already verified should report a failing check and still bring the service back.
- **References:** `scripts/central-install-transaction.sh`, `scripts/indexing-semantic-smoke-runner.js`, `scripts/install-indexing-service.js`, `packages/coding-agent/docs/code-indexing.md`.
