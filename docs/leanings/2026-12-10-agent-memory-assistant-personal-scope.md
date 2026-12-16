# 2026-12-10 — Keep the Assistant's personal preferences out of project recall

- **Status:** Resolved
- **Task/context:** Implement shared-by-default project Agent Memory with optional isolation.
- **Unexpected observation or failure:** A synthetic Assistant preference record could pass the default open-project visibility decision.
- **Evidence:** The visibility regression reproduced with an Assistant namespace and an empty project policy. The Assistant helper writes personal preference envelopes into the same upstream durable store.
- **Approaches tried:**
  - **Attempt:** Apply only the project policy to the shared store.
    - **Outcome:** Did not work.
    - **Why:** Some upstream records belong to an unrelated personal preference namespace.
  - **Attempt:** Reject Assistant namespaces and identifiable personal preference envelopes before project resolution.
    - **Outcome:** Worked.
    - **Why:** The separate privacy boundary applies even in an otherwise open project policy.
- **Root cause:** The upstream store contains more than project records.
- **Resolution:** Skip reserved personal records during project recall, and refuse project deletion of those records.
- **Verification:** Synthetic regression covers the default namespace and a custom namespace envelope while keeping an eligible project memory.
- **Prevention/follow-up:** Keep the fixture aligned with the Assistant envelope schema when the helper evolves.
- **Reusable learning:** Global project access does not imply access to unrelated namespaces in a shared backing store.
- **References:** `integrations/agent-memory/project-policy.js` and `integrations/agent-memory/memory-service.test.js`.
