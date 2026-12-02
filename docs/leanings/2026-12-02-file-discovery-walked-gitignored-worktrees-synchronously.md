# 2026-12-02 — File discovery walked gitignored worktrees synchronously on every search

- **Status:** Resolved
- **Task/context:** Follow-up to [2026-11-21 — Qdrant requests reused keep-alive sockets that Qdrant had already closed](2026-11-21-qdrant-requests-reused-closed-keep-alive-sockets.md). That fix made Qdrant requests survive event-loop stalls. This one removes the stall: `semantic_search` on the p repository blocked the p process for seconds before every search.
- **Unexpected observation or failure:**
  - `WorkspaceCodeRagService.initialize({ checkFreshness: true })` runs on every search and in every daemon refresh. Each run blocked the event loop for 7–16 s on the p index, and for up to 40 s under heavy machine load.
  - `semantic_search` runs inside the p process, so the TUI froze for the same time.
- **Evidence:**
  - The p index lists 3,657 files, but the discovery glob enumerated 22,370 files.
  - `/Users/dst/dev/p/.gitignore` ignores `.claude/`, and `.claude/worktrees/` held several full checkouts of p. The glob ignored only `EXCLUDE_DIRS`, so it walked those checkouts. The per-file loop then called `realpathSync` and `statSync` on each file before `gitignore.ignores()` rejected it.
  - At load average 330: 22,370 files walked in 39.8 s; with `**/.claude/**` added to the glob ignores, 6,396 files in 10.8 s.
  - At load average 9, on the same checkout, all three variants returned the same 3,901 files:

    | Discovery | Total | Longest event-loop block |
    | --- | --- | --- |
    | Old synchronous | 4,606 ms | 4,606 ms |
    | Synchronous with pruning | 359 ms | 359 ms |
    | Asynchronous with pruning | 252 ms | 34 ms |

  - The BM25 vocabulary load (a 0.97 MB JSON parse into two Maps) took 1.4–3.8 s at load average 320. It is cached per index generation, so it runs once per process and is not the recurring stall.
- **Approaches tried:**
  - **Attempt:** Make discovery asynchronous only.
    - **Outcome:** Partial
    - **Why:** It no longer blocks the event loop, but it still walks every ignored file, so a search still waits seconds for the result.
  - **Attempt:** Prune only, keeping discovery synchronous.
    - **Outcome:** Partial
    - **Why:** It removes most of the work but still blocks for the remaining walk, which grows with the repository.
  - **Attempt:** Use `git ls-files` instead of the glob.
    - **Outcome:** Rejected
    - **Why:** It honours nested `.gitignore` files, which the current discovery does not. That would change the indexed file set and trigger reindexing of every repository.
- **Root cause:** Discovery applied `.gitignore` per file after a full synchronous walk. Large gitignored directories (worktrees, build outputs not covered by `EXCLUDE_DIRS`) were therefore walked and stat'ed on every freshness check, on the main thread.
- **Resolution:**
  - `gitignoreDirectoryPrunePatterns` turns literal root `.gitignore` entries into glob ignore patterns, so the walk skips those directories. Git never re-includes a file below an ignored directory, so pruning cannot change the result.
    - Only entries made of letters, digits, `_`, `-`, `.` and `/` are pruned. A `.gitignore` with any negation gets no pruning.
    - A first version also pruned braces and parentheses. picomatch read `{a,b}/` as "a or b" and `foo(1)/` as a group, so directories `a`, `b` and `foo1` vanished. The test critic caught it, and an equivalence test now covers it.
  - New `discoverFilesWithOptionsAsync` (tinyglobby `glob` plus `fs.promises`, at most 32 file calls in flight) shares its per-file filter with the synchronous version.
  - The freshness check and the refresh scan use the async version.
  - Because the freshness check now awaits, the service can change underneath it. It writes its result only when:
    - no refresh is running;
    - the service is not disposed;
    - the state is still `ready`, `stale` or `partial`;
    - the committed manifest version (`generation` and `updatedAt`) is unchanged.
  - Comparing the version rather than the object lets concurrent searches, which each reload the manifest from disk, share one result.
  - A file deleted between discovery and the stat pass counts as changed, not as an unavailable file system.
  - Known difference: pruning is lexical. A symlink inside an ignored directory that points to an admitted file is no longer listed. The per-file check used to admit it because its real path was outside the ignored directory. Git itself ignores that path.
- **Verification:**
  - `packages/code-index/test/rag-freshness-event-loop.test.ts`: 6 tests failed before the change, including the event-loop ordering test and the committed-manifest race. All pass after it, together with tests for each guard condition, concurrent searches and the deleted-file case.
  - `discover-async-walk.test.ts` records the tinyglobby calls. It shows that neither the freshness check nor the refresh scan walks synchronously, and that both walks receive the prune patterns.
  - `discover-async-equivalence.test.ts` checks that the asynchronous discovery returns exactly the synchronous result on a fixture with ignored directories, brace and parenthesis entries, sensitive files, binaries, oversized and unreadable files, and a symlink out of the root. The same holds on the real p checkout.
  - A mutation pass killed 11/11 mutations, after one test was strengthened.
- **Prevention/follow-up:**
  - Any code that walks a repository on a request path must prune ignored directories during the walk and must not run synchronously on the main thread.
  - The legacy CLI indexer keeps the synchronous variant, which now also prunes.
- **Reusable learning:**
  - Filtering a walk after the fact costs as much as walking everything.
  - Push ignore rules into the walker. In this repository that matters most for gitignored worktree folders inside a checkout.
  - Measure the event-loop block, not only total time.
- **References:** `packages/code-index/src/discover.ts`, `packages/code-index/src/discover-gitignore-pruning.ts`, `packages/code-index/src/bounded-concurrency.ts`, `packages/code-index/src/rag/service/workspacecoderagservice-methods/state-management.ts`.
