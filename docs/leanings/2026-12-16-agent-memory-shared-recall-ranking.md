# 2026-12-16 — Shared recall must apply visibility before ranking

- **Status:** Resolved
- **Task/context:** Preserve shared-by-default Agent Memory access while supporting optional project-only search and automatic recall.
- **Unexpected observation or failure:** An extra project-only condition on automatic recall prevented open projects from retrieving relevant records owned by other open projects. Ranking tests could also pass without asserting the complete expected result set.
- **Evidence:** `integrations/agent-memory/recall-relevance.test.js` verifies cross-project recall under shared policy, exclusion of isolated records before ranking, explicit project-only scope, and exact ranked results.
- **Approaches tried:**
  - **Attempt:** Force every automatic query to the caller's project even after central policy authorization.
    - **Outcome:** Did not work.
    - **Why:** It silently changed the shared default into project-only access.
  - **Attempt:** Apply `canRead` as the policy boundary, then rank all visible records. Keep `scope: "project"` as an explicit narrower option for manual searches.
    - **Outcome:** Worked.
    - **Why:** Open projects share by default, isolated records remain excluded, and explicit narrowing does not change the global policy.
- **Root cause:** Query scope and project visibility were treated as the same control even though one is an optional search preference and the other is the authorization boundary.
- **Resolution:** The service filters every record through the project policy before indexing, ranking, and limiting results. Shared is the default. Explicit project scope uses proven ownership.
- **Verification:** `node --test integrations/agent-memory/recall-relevance.test.js integrations/agent-memory/memory-service.test.js` passed.
- **Prevention/follow-up:** Assert both exact IDs and ordering in ranking tests. Never let a caller-selected scope replace the central policy filter.
- **Reusable learning:** Apply authorization before relevance ranking, while leaving shared-project access intact unless the user opts into project-only search.
- **References:** `integrations/agent-memory/memory-service.js`, `integrations/agent-memory/recall-relevance.test.js`
