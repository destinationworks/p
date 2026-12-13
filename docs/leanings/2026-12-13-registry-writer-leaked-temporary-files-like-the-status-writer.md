# 2026-12-13 — The registry writer leaked temporary files like the status writer

- **Status:** Resolved
- **Task/context:** Final p reinstall on the Mac after PR #216, which fixed temporary-file leaks of the indexing status writer (see `2026-12-13-indexing-daemon-left-temp-status-files-and-orphaned-repository-directories.md`).
- **Unexpected observation or failure:** `~/.p/agent` on the Mac still held `indexed-repos.json.<pid>.<ms>.tmp` (9.7 KB, October) from a writer that was gone. The status-file fix had not covered the second atomic writer in the same directory.
- **Evidence:** `saveIndexedRepos` in `packages/coding-agent/src/core/indexed-repos.ts` wrote `<registry>.<pid>.<ms>.tmp` and renamed it without any cleanup on failure. The daemon-start sweep only matched `<status>.<pid>.tmp`. Old zero-byte `model-discovery-cache.json.<pid>.tmp` files also sat there; no current p source writes that file, so they were removed by hand as leftovers of an older tool.
- **Approaches tried:**
  - **Attempt:** Fix only the failure path with try/catch.
    - **Outcome:** Partial
    - **Why:** A process killed between the write and the rename never reaches the catch, which is how the observed file was most likely left.
  - **Attempt:** Extend the daemon-start sweep to the registry name pattern, skipping files of live writers.
    - **Outcome:** Worked
    - **Why:** The registry has writers besides the daemon (every `p` process that changes an indexing decision), so the sweep must not rely on the daemon lock; the per-file pid liveness check already in the sweep keeps an in-flight write safe.
- **Root cause:** PR #216 fixed one atomic writer instead of auditing every writer of the agent directory.
- **Resolution:** Both writers now go through `writeFileThroughTemporary` (`core/indexing-atomic-file.ts`), which removes the temporary file on any failure and rethrows the original error even when that removal fails too (an independent test review found that the #216 cleanup could replace the real ENOSPC or rename error with the cleanup's own EACCES). `removeStaleIndexingTempFiles` (renamed from `removeStaleIndexingStatusTempFiles`) also removes `indexed-repos.json.<pid>.<ms>.tmp` files of gone writers at daemon start.
- **Verification:** `test/indexed-repos-temp-files.test.ts` failed 4 of 5 tests on the old code (rename failure, ENOSPC, sweep, daemon start) and passes after the fix. The two error-masking tests (registry and status writer) fail when the cleanup error is not swallowed and pass with the helper. The existing status temp-file and registry suites still pass.
- **Prevention/follow-up:** When fixing a leak in one atomic writer, grep the same directory's other writers (`grep -rn '\.tmp' packages/*/src`) and fix them in the same change.
- **Reusable learning:** Treat a temporary-file leak as a class: every write-then-rename writer needs failure cleanup, and a startup sweep with a writer-liveness check is the only defense against kills between write and rename.
