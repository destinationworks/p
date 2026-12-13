# 2026-12-13 — CodeQL reports one representative source per sink

- **Status:** Resolved
- **Task/context:** Closing CodeQL alert #44 (`js/insecure-randomness`) on `destinationworks/p`. Its sink is `realpathSync(workspaceRoot)` in `project-instructions/cache-safety.ts`.
- **Unexpected observation or failure:** The alert named the `Math.random()` temp-directory name in `test/test-harness.ts`. After that one source was switched to `mkdtempSync` and merged, the alert stayed open. The next main analysis named `test/utilities.ts:235` instead.
- **Evidence:** The SARIF result for the sink listed code flows from a single source file per analysis. Meanwhile `packages/coding-agent/test` held about 50 statements that built temp paths as `join(tmpdir(), \`...${Math.random()...}\`)`.
- **Approaches tried:**
  - **Attempt:** Fix only the source the alert names.
    - **Outcome:** Did not work
    - **Why:** CodeQL keeps one alert per sink and shows one representative flow, so the next source took its place.
  - **Attempt:** Rewrite every temp-directory name in the package to `mkdtempSync(join(tmpdir(), "<prefix>-"))`, and add a source-scan test that fails if one comes back.
    - **Outcome:** Worked
    - **Why:** It removes the whole source class rather than one instance.
- **Root cause:** Alerts are keyed by sink location. The flow shown in the alert is only an example.
- **Resolution:** All coding-agent test temp directories use `mkdtempSync`. `test/test-temp-directory-creation.test.ts` rejects any statement that combines `tmpdir()` with `Math.random(`.
- **Verification:** The guard test failed before the rewrite and passes after it. All 41 rewritten test files pass.
- **Prevention/follow-up:** The guard test.
- **Reusable learning:** Before fixing a CodeQL taint alert, list every source of that class that can reach the sink. Download the analysis SARIF and read all `codeFlows`, or grep for the pattern. Fix the class, and add a guard against it.
- **References:** `packages/coding-agent/test/test-temp-directory-creation.test.ts`.
