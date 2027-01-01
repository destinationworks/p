# 2026-12-17 — Check helper dependencies before upgrading Agent Memory

- **Status:** Resolved
- **Task/context:** Update managed adapters without losing changes installed independently of the P checkout.
- **Unexpected observation or failure:** A missing TypeBox installation caused the runtime installer to exit after replacing the old hook without a backup.
- **Evidence:** The isolated installer test observed the new lifecycle source in place of its previous fixture after an unsuccessful exit.
- **Approaches tried:**
  - **Attempt:** Validate dependencies after copying helpers.
    - **Outcome:** Did not work.
    - **Why:** Failure left the old installation partially overwritten.
  - **Attempt:** Preflight dependencies, sources and targets, then retain and verify the old bytes before replacement.
    - **Outcome:** Worked.
    - **Why:** Dependency and symlink failures precede helper writes. Each replacement checks for concurrent changes.
- **Root cause:** Runtime files were treated as disposable even when the installed bytes differed from source control.
- **Resolution:** Use private Brotli Q6 backups for changed runtime files and verify each by decompression. Write dependencies before consumers.
- **Verification:** The runtime test checks missing TypeBox, a symlink at the last helper, both restored payloads and permissions, and an idempotent rerun.
- **Prevention/follow-up:** Keep the backup directory private. Multiple file replacements are individually atomic and still require recovery after an interrupted update.
- **Reusable learning:** Verify rollback data before replacing the first member of a related set.
- **References:** `integrations/agent-memory/install-local.py`, `integrations/agent-memory/install-local.test.js`
