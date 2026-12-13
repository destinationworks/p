# 2026-12-13 — CodeQL ReDoS alerts need measured attack strings before triage

- **Status:** Resolved
- **Task/context:** Triage of the CodeQL `js/redos` and `js/polynomial-redos` alerts on the public repository after code scanning was enabled.
- **Unexpected observation or failure:** CodeQL rated every flagged regex the same way, but their real cost differed by orders of magnitude. One requirement-source cue regex hangs the agent: a task prompt with `use` followed by about 40 spaces before a file path never finishes task verification. Other alerts were quadratic only when a long line held a carriage return, and two never backtracked because nothing after the ambiguous loop can fail.
- **Evidence:** Timings of the original regexes on CodeQL's suggested strings: `SOURCE_LIST_CUE_BEFORE_PATTERN` went from 2 ms to 349 ms between 16 and 24 spaces (about 16x per 4 spaces) inside a 120-character window. `/\/+$/`, `/\([^)]*\)\s*$/`, `/[*:]+$/`, the plan-item, heading and diff-line regexes and the JSON string-literal regex each took about 1 s (3 s for JSON) at 40,000 characters and grew 4x per doubling. The skill-block regex and the governed-artifact regex stayed under 1 ms at 20,000 repetitions.
- **Approaches tried:**
  - **Attempt:** Use CodeQL's own suggested attack string verbatim for every alert.
    - **Outcome:** Partial
    - **Why:** For `\s+(.+)$`-style regexes the suggested suffix is a character that `\s` also matches, so the match succeeds quickly. The real worst case needs a line terminator after the first non-space, because `.` cannot match it and `$` then fails.
  - **Attempt:** Rewrite each regex as an unambiguous regex or a short scanner, then compare the old and new versions on 200,000 random inputs per function.
    - **Outcome:** Worked
    - **Why:** The fuzz comparison found no difference, so the fixes change only the running time.
- **Root cause:** Overlapping quantifiers (`(\s+|...)*`, `\s+(.+)$`, `[^,\s]+\.md` inside `*`) and unanchored end-only patterns (`/\/+$/`) let the backtracking engine retry the same text many times. An unterminated JSON string makes every later quote rescan to the end of the input.
- **Resolution:** The exponential cue regex now matches each file name up to a separator. Line regexes require `\S` after the separator. Trailing-character strips use backwards scans, and the skill-block, diff-line and JSON comment parsers are linear scanners that keep the old results.
- **Verification:** New tests run each worst case under a `node:vm` execution deadline (`test/helpers/time-budget.ts`) and fail on the original code with `ERR_SCRIPT_EXECUTION_TIMEOUT`. Separate tests pin the exact results the old regexes produced.
- **Prevention/follow-up:** Run ReDoS regression tests under a vm deadline so a hang fails fast. Do not depend on wall-clock assertions.
- **Reusable learning:** Before fixing or dismissing a ReDoS alert, time the regex on an input that forces a final failure: a line terminator for `.`, an unclosed delimiter, or a run of the repeated character followed by one other character. Measure at least three sizes, and fuzz any rewrite against the old regex.
- **References:** `packages/coding-agent/test/requirement-source-cue-backtracking.test.ts`, `packages/coding-agent/test/compaction-structured-state-linear-parsing.test.ts`, `packages/coding-agent/test/json-comment-stripping.test.ts`, `packages/coding-agent/test/diff-line-rendering.test.ts`, `packages/coding-agent/test/skill-block-parsing.test.ts`.
