# 2026-11-21 — Reinstall rolls back when the embedding server misses its health timeout under load

- **Status:** Open
- **Task/context:** Running the pre-push gate for destinationworks/p#195 and #196 from a local integration checkout (`18397ad42` = main `e1fb9093a` + #195 + #196 + the unmerged tray-start fix `91e9aaaca`) on Dmytro's MacBook Air (24 GB). Several agent sessions were active at the same time.
- **Unexpected observation or failure:** `./reinstall.sh` built and relinked the new runtime, passed the real semantic-search smoke, installed the launchd job, and then failed in `scripts/indexing-service-health.js` with "Timed out waiting for the installed indexing daemon and its configured embedding backend". The central-install transaction restored the previous verified runtime (`91e9aaaca`), which relinked the global `p` at 05:19:16 local. The restore restarted the daemon, hit the same timeout, and printed "Failed to restore the previous p runtime; inspect CLI and service paths before retrying", although the CLI link and the launchd job did end up on `91e9aaaca`.
- **Evidence:**
  - Health probe: polls every 500 ms. It requires `indexing-service-status.json` with `running`, a live `pid` and a matching `runtimeConfigFingerprint`. While any repository is queued, initializing or updating, it also requires the embedding health endpoint to report `ready` with no fallback on the configured device (`mps`).
  - Timeout: `computeIndexingServiceReadyTimeoutMs` = `qdrantStartupTimeoutMs` (unset, default 5 min) + `embeddingStartupTimeoutMs` (600000 in `~/.p/agent/code-rag.json`, 10 min) + 60 s margin = 16 min. The daemon's own embedding startup limit is the same 10 min.
  - Timeline (local time, from `~/.p/agent/indexing-service/logs/service.log` and the reinstall log):
    - 04:16 reinstall starts. `npm install` in the new runtime takes 15 min ("added 321 packages ... in 15m").
    - About 04:45 plist written, semantic smoke passes, about 04:52 bootstrap and kickstart. 04:52:48 Qdrant process starts. No "Qdrant is ready" line follows.
    - By 05:14 `launchctl print gui/501/com.dst.p.code-index` reports "Could not find service". The status file was last written at 04:02 and names a dead pid. The first health wait could not pass whatever the embedding speed.
    - 05:19:16 rollback relinks `91e9aaaca`. 05:27:37 the restored daemon starts: "Qdrant is ready", "Starting embedding server on port 18742", no "Embedding server ready". `service-error.log`: "Code indexing service failed: Embedding server failed to start within timeout".
    - 05:47:27 launchd restarts the daemon. Same sequence, no ready line. The restore's health wait then times out.
  - Earlier starts of the same embedding server on this machine (02:50, 03:23 and before) logged "Embedding server ready" within the same minute.
  - Concurrent load during the window: another session's full `./test.sh` (04:21-05:13), my full `./test.sh` from the integration checkout (05:27-06:05), docker tests from an llm-orchestrator worktree, and other sessions' builds. macOS diagnostic reports that morning showed the indexing daemon dirtying 2.1 GB of file-backed memory in 2.3 h.
- **Approaches tried:**
  - **Attempt:** Wait for the reinstall to finish on its own.
    - **Outcome:** Did not work
    - **Why:** Both the install and the restore exhausted the 16 min health window.
  - **Attempt:** Check for a port conflict on the embedding port.
    - **Outcome:** Ruled out
    - **Why:** Nothing listened on 18742. An orphaned Python on 127.0.0.1:1234 is unrelated to the daemon.
  - **Attempt:** Check whether the daemon's reinstall-marker deferral exits the daemon.
    - **Outcome:** Ruled out
    - **Why:** `waitForIndexingReinstallMarkerClear` only polls; it does not exit or unload the job.
- **Root cause:** Not established. Two failure shapes overlap:
  1. Install attempt: the launchd job disappeared after the 04:52 kickstart. Who unloaded it is unknown. The reclaim-orphaned-qdrant session reports it never ran `launchctl`. The tray's Stop action runs `launchctl bootout gui/<uid>/com.dst.p.code-index` and is the leading unverified lead.
  2. Restore attempt: the embedding server did not report ready within 10 min, twice, under heavy concurrent CPU load. Load is the leading hypothesis; the embedding server's own stderr for those starts was not captured.
- **Resolution:** None in this change. The integration build was not installed; the live runtime moved on to another session's build. #195 and #196 were verified with the full suite (load timeouts that pass in isolation) and with smokes against builds containing the fixes.
- **Verification:** Not applicable until a fix exists.
- **Prevention/follow-up:** My assessment:
  - The 10 min embedding limit is generous on an idle machine. Here, "too tight" is a symptom: the real problem is what the installer does when the limit is missed.
  - Rolling back on this signal is the wrong call when the new runtime's real semantic-search smoke has just passed. A daemon that is still starting does not show a broken build. The rollback also restarts the daemon under the same load, so it predictably times out again and leaves a half-restored install with a misleading "Failed to restore" message.
  - Suggested follow-up (separate PR): keep the new runtime when the semantic smoke passed and report the daemon as still starting; make the timeout error name the failing condition (missing job, stale pid, fingerprint mismatch, embedding not ready); and capture the embedding server's stderr on startup failure.
  - Operators: avoid running `./reinstall.sh` while a full `./test.sh` or other heavy builds run on the same laptop.
- **Reusable learning:** An install health check that cannot tell "the new build is broken" from "the machine is too busy to finish starting" will roll back good builds, and its rollback suffers the same delay.
- **References:** `scripts/indexing-service-health.js`, `scripts/install-indexing-service.js` (`installDarwin`), `reinstall.sh` (health and activate steps), destinationworks/p#195, destinationworks/p#196.
