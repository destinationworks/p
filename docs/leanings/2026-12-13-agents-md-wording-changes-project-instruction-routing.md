# 2026-12-13 — AGENTS.md wording changes project-instruction routing tests

- **Status:** Resolved
- **Task/context:** Adding a short Commands rule to `AGENTS.md` in the npm-audit PR, about isolated-HOME `./test.sh` runs.
- **Unexpected observation or failure:** CI failed one test out of 5717: `project-instruction-production-routing-liveness.test.ts > permits npm run release after one bounded authoritative read`. It expected the bounded read batch for `npm run release` to contain the "Version Bump", "Changelog" and "Releasing" sections, but received "Releasing", "Commands" and "Version Bump".
- **Evidence:**
  - The test builds a production workspace from the real repository `AGENTS.md` and selects at most three rule sections for the command.
  - The new Commands bullet named the `test:release-audit` script, which gave Commands a second "release" mention. That pushed it above Changelog in the ranking.
  - The failure reproduced locally on the branch head.
- **Approaches tried:**
  - **Attempt:** Reword the bullet to say "every later root suite in `test.sh` (`test:scripts` onward)" without the word "release".
    - **Outcome:** Worked.
    - **Why:** Commands returned to a single "release" mention. All 45 project-instruction test files that read the real `AGENTS.md` then passed; one catalog test timed out under a load average above 240 and passed on an isolated rerun.
- **Root cause:** The router's section ranking depends on term overlap between the command and each `AGENTS.md` section. A test fixes the expected sections for representative commands, so any `AGENTS.md` edit can shift routing.
- **Resolution:** The Commands rule is worded without release terms.
- **Verification:** The routing-liveness test passes, and so does every `test/project-instruction*.test.ts` file that loads the real `AGENTS.md`.
- **Prevention/follow-up:** After editing `AGENTS.md`, run `grep -lE "createProductionWorkspace|AGENTS\.md" packages/coding-agent/test/project-instruction*.test.ts` and those tests before pushing. Avoid putting another section's key terms (release, changelog, commit, version) into an unrelated section.
- **Reusable learning:** In this repository, `AGENTS.md` is test input as well as documentation: its wording steers project-instruction routing, so edits need the routing tests.
- **References:** `AGENTS.md` Commands section, `packages/coding-agent/test/project-instruction-production-routing-liveness.test.ts`.
