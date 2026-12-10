# 2026-12-10 — A symlink can hide a Node hook entrypoint

- **Status:** Resolved
- **Task/context:** Check P's Agent Memory adapter with a synthetic local provider.
- **Unexpected observation or failure:** Node exited successfully without a hook response when invoked via a temporary path on macOS.
- **Evidence:** The real P CLI handled the request before provider dispatch. The managed hook returned no output in a direct synthetic invocation through the same path.
- **Approaches tried:**
  - **Attempt:** Compare the module URL against the URL derived from argv.
    - **Outcome:** Did not work for paths containing a symlink.
    - **Why:** The module loader resolved symlinks while argv preserved the original path.
  - **Attempt:** Canonicalize argv's script path before comparing.
    - **Outcome:** Worked.
    - **Why:** Both sides then identified the same script file.
- **Root cause:** The main-entry check compared a canonical path with a lexical path.
- **Resolution:** Resolve the script path with `realpathSync` before converting it to a URL.
- **Verification:** A synthetic symlinked CLI test returned the expected block. The real P CLI sent a synthetic memory fact to the first local provider request.
- **Prevention/follow-up:** Keep the symlinked CLI regression in the repository check.
- **Reusable learning:** Main-entry comparisons must account for how Node and the launch path resolve symlinks.
- **References:** `integrations/agent-memory/lifecycle-hook.js` and `integrations/agent-memory/lifecycle-hook.test.js`.
