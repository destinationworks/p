# 2026-12-02 — Bot micro-optimization PRs need hot-path evidence

- **Status:** Resolved
- **Task/context:** Triage of 19 open bot PRs (`bolt-*`, `bolt/*`, `jules-*`) that each rewrote a short array chain, `[...Set].some()`, `.split("/")` or a regex-less check into a hand-rolled loop or a precompiled regex, with benchmark claims such as "~10x faster" or "2.7s to 400ms".
- **Unexpected observation or failure:** Most claims were true for the isolated expression but irrelevant to the product: the code ran once per message, tool call, compaction or verification command over arrays of two to eight items. Several PRs duplicated one another (four PRs for the same non-ASCII regex, two Minimatch caches, three print-mode loops). One cache PR pushed a file from 288 to 301 lines, over the 300-line limit, and added a baseline entry.
- **Evidence:** A Node micro-benchmark on this machine: counting `U+FFFD` in a 4 KB preview with `[...text].filter(...)` took about 1.2 ms per call versus about 0.0001 ms for an `indexOf` loop, and the per-path sensitive-directory check took about 28 µs with `split`/`lowercase` versus about 3 µs with a precompiled regex. Both run for every file in code-index discovery. The remaining rewrites touched call sites that run once per user action or LLM turn.
- **Approaches tried:**
  - **Attempt:** Merge every PR whose benchmark showed a speedup.
    - **Outcome:** Did not work (rejected before trying)
    - **Why:** A speedup of an expression says nothing about the share of runtime it represents, and the loops were longer and harder to audit than the chains they replaced.
  - **Attempt:** Judge each PR by its call-site frequency and a quick benchmark of the real input size.
    - **Outcome:** Worked
    - **Why:** It separated the per-file discovery paths (kept) and one-line simplifications (kept) from per-turn code (closed).
- **Root cause:** The bot optimizes the smallest expression it can measure, without checking how often it runs, whether a simpler form exists, or whether another PR already did the same.
- **Resolution:** Kept the per-file discovery changes (`discover.ts` replacement-character count and sensitive-path regex), the one-regex non-ASCII check and the single-pass `getSessionStats`; closed the rest with a reason.
- **Verification:** Each kept change got a characterization test that also passes against the previous implementation, `npm run check`, and a green `build-check-test` on the exact head SHA.
- **Prevention/follow-up:** Treat bot performance PRs like any other change: accept only when the call site is a measured hot path or the rewrite is also simpler, give the release fragment a unique name, and do not carry over the bot journal in `.jules/bolt.md`.
- **Reusable learning:** Ask "how often does this run, and on how much data?" before accepting a micro-optimization; benchmark the real input size, and prefer the change that is both faster and shorter.
- **References:** `packages/code-index/src/discover.ts`, `packages/code-index/test/file-discovery-replacement-character-threshold.test.ts`, `packages/code-index/test/file-discovery-sensitive-path-segments.test.ts`, `packages/coding-agent/test/agent-session-stats-counts.test.ts`, `packages/coding-agent/test/project-instruction-non-ascii-conservative-scope.test.ts`.
