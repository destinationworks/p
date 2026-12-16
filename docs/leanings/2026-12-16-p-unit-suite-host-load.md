# 2026-12-16 — P unit suite can time out under extreme host load

- **Status:** Partial
- **Task/context:** Validate the Agent Memory integration follow-up in the P worktree.
- **Unexpected observation or failure:** The canonical `npm run test:unit` run accumulated timeouts in several unrelated P suites. Some CLI-spawning tests exceeded their 30-second limits, and a code-index shutdown test exceeded 10 seconds. The suite continued to spawn workers while further timeouts appeared.
- **Evidence:** Agent Memory integration tests passed 43/43, and the added Antigravity fallback assertion passed in isolation. During the full-suite run, the host reported load averages of 222.57, 265.37, and 247.20 across 10 logical CPUs. The P suite reported 629 code-index tests passed and 2 failed before later coding-agent tests also accumulated timeouts. The run was stopped by signaling only its verified process group. That group was confirmed empty afterward, and `~/.p/agent/auth.json` was restored with mode `0600`; no backup remained.
- **Approaches tried:**
  - **Attempt:** Run the full canonical non-e2e suite.
    - **Outcome:** Partial.
    - **Why:** Broad test timeouts appeared during extreme host load. This run does not establish whether the same tests fail under normal load.
  - **Attempt:** Verify the new Antigravity test independently after stopping the full run.
    - **Outcome:** Worked.
    - **Why:** The focused synthetic test passed without depending on CLI startup or external services.
- **Root cause:** Unconfirmed. Host saturation is a strong contributing hypothesis, but a clean rerun at lower load is still needed before attributing the failures.
- **Resolution:** No unrelated P code or test timeout was changed. Only the owned test process group was stopped, and the temporary auth-file move was verified restored.
- **Verification:** `node --test integrations/agent-memory/*.test.js` passed 43/43 before the final assertion was added. `node --test integrations/agent-memory/antigravity-turn.test.js` passed 1/1 afterward. Full `npm run test:unit` remains unverified.
- **Prevention/follow-up:** Rerun the complete suite after host load subsides. Do not weaken fixed test deadlines or signal processes outside the identified test group. Verify `auth.json` and its backup path after any interrupted `test.sh` run.
- **Reusable learning:** When a local P suite produces widespread CLI timeouts under extreme host load, stop only a verified dedicated process group, confirm all descendants are gone, and verify auth restoration. Treat the result as inconclusive until a clean lower-load rerun.
- **References:** `test.sh`, `integrations/agent-memory/antigravity-turn.test.js`, `integrations/agent-memory/recall-relevance.test.js`
