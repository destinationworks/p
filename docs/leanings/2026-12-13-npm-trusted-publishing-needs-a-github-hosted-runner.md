# 2026-12-13 — npm trusted publishing needs a GitHub-hosted runner

- **Status:** Resolved
- **Task/context:** Triage of an unmerged branch (never pushed, 2026-12-05) that moved every workflow job, release jobs included, from GitHub-hosted images to a self-hosted-first runner selector. The branch was dropped: this repository is public, standard hosted runners are free here, and routing jobs that outside users can trigger onto the shared self-hosted runner adds exposure and queueing. This record keeps the one finding from it that applies on `main`.
- **Unexpected observation or failure:** `publish-npm` in `.github/workflows/build-binaries.yml` cannot run on a self-hosted runner. It publishes with npm trusted publishing (GitHub OIDC), and npm accepts that only from GitHub-hosted runners.
- **Evidence:** npm's trusted-publishing documentation lists GitHub-hosted runners as supported and self-hosted runners as not supported. The OIDC token carries a `runner_environment` claim (`github-hosted` or `self-hosted`) that a workflow cannot change. Publishes from self-hosted runners are reported to fail with HTTP 422 `Unsupported GitHub Actions runner environment: "self-hosted"`.
- **Approaches tried:**
  - **Attempt:** Route `publish-npm` through a runner selector like other jobs.
    - **Outcome:** Did not work.
    - **Why:** Whenever the selector picked the self-hosted pool, the registry would reject the publish. The job also installs packages with `sudo`, which self-hosted jobs must not do.
  - **Attempt:** Keep `publish-npm` on `ubuntu-latest` and say why next to its `runs-on`.
    - **Outcome:** Worked.
    - **Why:** Only the OIDC publish needs a hosted runner.
- **Root cause:** npm checks the OIDC token's `runner_environment` claim, and GitHub marks every self-hosted runner as `self-hosted`.
- **Resolution:** `publish-npm` stays on `ubuntu-latest`; a comment above its `runs-on` records the reason.
- **Verification:** `scripts/release-workflow.test.js` still parses the job; release publishing has used hosted `ubuntu-latest` since trusted publishing was introduced.
- **Prevention/follow-up:** Revisit if npm starts accepting self-hosted runners for trusted publishing.
- **Reusable learning:** Before moving a job that authenticates with OIDC to a self-hosted runner, check whether the token's audience accepts `runner_environment: self-hosted`.
- **References:** https://docs.npmjs.com/trusted-publishers/; `.github/workflows/build-binaries.yml`.
