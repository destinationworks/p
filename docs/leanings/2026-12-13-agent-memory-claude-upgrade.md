# 2026-12-13 — Repair existing Claude recall hooks on upgrade

- **Status:** Resolved
- **Task/context:** Keep Claude Code usable when the optional memory lookup fails.
- **Unexpected observation or failure:** Updating an existing profile left the old managed blocking flag in place.
- **Evidence:** The upgrade test found `onFailure` after two installer passes against a profile with a managed command, a custom timeout and an unrelated hook.
- **Approaches tried:**
  - **Attempt:** Omit the flag when constructing new handlers.
    - **Outcome:** Partial
    - **Why:** The previous installer returned early on an exact command match.
  - **Attempt:** Migrate the obsolete flag only on the matching Claude command.
    - **Outcome:** Worked
    - **Why:** Existing options and unrelated commands are preserved across repeat runs.
- **Root cause:** Duplicate detection prevented migration of previously installed handlers.
- **Resolution:** Visit existing matches, remove the obsolete blocking value and append a handler only when none exists.
- **Verification:** The regression failed before the migration and passed after it. All 16 focused integration tests passed.
- **Prevention/follow-up:** Exercise both new and existing profiles when changing hook defaults.
- **Reusable learning:** An idempotent installer needs an upgrade path for obsolete managed options.
- **References:** `integrations/agent-memory/install-local.test.js`, `integrations/agent-memory/install-local.py`
