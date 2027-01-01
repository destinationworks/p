# 2026-12-16 — Recall queries need natural-language secret filtering

- **Status:** Resolved
- **Task/context:** Build compact retrieval queries from agent prompts without sending sensitive prompt content to Agent Memory.
- **Unexpected observation or failure:** Token-pattern filters left synthetic password phrases, bearer values, and account identifiers in natural-language queries. Removing a whole prompt whenever an assignment appeared also discarded unrelated useful technical terms.
- **Evidence:** `integrations/agent-memory/recall-relevance.test.js` checks synthetic secret and identity phrases, file URLs, wrappers, technical identifiers, and preservation of safe terms around a redacted assignment.
- **Approaches tried:**
  - **Attempt:** Strip only values matching common `key=value` forms.
    - **Outcome:** Did not work.
    - **Why:** Natural language and authorization headers do not always use that syntax.
  - **Attempt:** Remove high-confidence sensitive statements and redact bounded inline assignments before tokenization.
    - **Outcome:** Worked.
    - **Why:** Sensitive phrases are withheld while unrelated safe statements remain searchable.
- **Root cause:** Query sanitization relied on a narrow assignment regex and did not classify natural-language disclosures or labeled identifiers.
- **Resolution:** Query preparation removes common secret/customer/account statements, bearer and file URLs, and bounded inline secret assignments before extracting technical terms.
- **Verification:** `node --test integrations/agent-memory/recall-relevance.test.js` passed with sanitized synthetic cases.
- **Prevention/follow-up:** Add synthetic negative examples for natural-language secrets and labeled identifiers whenever prompt-derived query handling changes. Do not use real credentials or customer data in tests.
- **Reusable learning:** Retrieval prompts are still data disclosures, so sanitize natural-language secrets before selecting or transmitting search terms.
- **References:** `integrations/agent-memory/query-terms.js`, `integrations/agent-memory/query-stop-words.js`
