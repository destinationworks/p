# 2026-12-10 — Agent Memory lists advertise totals without cursors

- **Status:** Resolved
- **Task/context:** Apply one project access policy to Agent Memory integrations.
- **Unexpected observation or failure:** Search failed when the installed service did not include the next cursor despite listing a full page from a larger corpus.
- **Evidence:** Authenticated loopback listing returned HTTP 200 with a total greater than the page size and no cursor. The gateway health check passed independently.
- **Approaches tried:**
  - **Attempt:** Read the next cursor from each response.
    - **Outcome:** Did not work.
    - **Why:** The installed runtime used the limit and offset contract.
  - **Attempt:** Page by explicit offsets and attest total, page size, and unique record IDs.
    - **Outcome:** Worked.
    - **Why:** The installed endpoint accepts offsets and supplies a consistent total.
- **Root cause:** The active list API did not provide the cursor shape found in the cached package source.
- **Resolution:** Use bounded offset paging and reject unstable or malformed pages before returning results.
- **Verification:** Synthetic tests force allowed results onto a later page behind restricted entries. A live synthetic search through the gateway succeeded.
- **Prevention/follow-up:** Repeat the read-only gateway smoke after upstream service upgrades.
- **Reusable learning:** Probe the installed list contract and verify pagination before using its results as the authority for visibility.
- **References:** `integrations/agent-memory/memory-service.js` and `integrations/agent-memory/memory-service.test.js`.
