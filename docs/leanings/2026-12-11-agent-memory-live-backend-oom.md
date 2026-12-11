# 2026-12-11 — Agent Memory live backend can fail independently of its hooks

- **Status:** Open
- **Task/context:** Verify installed learning capture through the shared gateway.
- **Unexpected observation or failure:** The installed hook emitted no context or learning marker for a synthetic request.
- **Evidence:** SSH reached the gateway host, but the backend loopback port had no listener. The user unit was failed with result `oom-kill`, four restarts, and sustained host memory pressure.
- **Approaches tried:**
  - **Attempt:** Run a scoped health request through the installed adapter and check the loopback service separately.
    - **Outcome:** Partial
    - **Why:** The adapter failure was traced to the backend rather than the hook registration. A restart under current memory pressure could affect other workloads.
- **Root cause:** The backend process was killed by memory pressure. The workload responsible for the pressure was not established.
- **Resolution:** Backend recovery and live read/write verification remain pending.
- **Verification:** The adapter and policy tests pass with synthetic backend responses. There is no live write receipt.
- **Prevention/follow-up:** Check available memory and active workloads before restarting the service. Verify health and a scoped synthetic save, readback, and cleanup after recovery.
- **Reusable learning:** A best effort hook can silently skip memory while the backend is unavailable. Verify the service, not just hook registration.
- **References:** `integrations/agent-memory/README.md`
