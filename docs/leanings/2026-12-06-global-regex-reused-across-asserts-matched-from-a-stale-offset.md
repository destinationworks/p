# 2026-12-06 — A global regex reused across asserts matched from a stale offset

- **Status:** Resolved
- **Task/context:** An unpushed change to `.github/workflows/build-binaries.yml` added lines to the `build` job header (runner selection) and nothing to `publish-npm`.
- **Unexpected observation or failure:** `scripts/release-workflow.test.js` ("downstream release jobs checkout only the validated SHA") failed on `publish-npm`. It said the job text lacked `ref: ${{ needs.validate.outputs.release_sha }}`, while the printed text contained it.
- **Evidence:** The test declared one `/g` regex and called `assert.match(build, shaCheckout)` and then `assert.match(publish, shaCheckout)`. `assert.match` uses `RegExp.prototype.test`, which for a `/g` regex starts at and updates `lastIndex`. On unchanged main, five comment lines added to the `build` job header, with `publish-npm` untouched, reproduce the failure. Padding after the build checkout does not, because only the checkout's offset inside the build job text matters.
- **Approaches tried:**
  - **Attempt:** Look for a real change in the publish job's checkout.
    - **Outcome:** Did not work
    - **Why:** The checkout was unchanged; only the build checkout's offset had grown past the checkout's position in `publish-npm`.
  - **Attempt:** Match each job with a non-global regex and keep a separate `/g` copy only for the whole-workflow count.
    - **Outcome:** Worked
    - **Why:** A non-global regex always searches from offset 0.
- **Root cause:** A `/g` regex was shared between `String.prototype.match`, which resets `lastIndex`, and repeated `RegExp.prototype.test` calls, which use it. The test passed only while the build checkout appeared earlier in its job than the publish checkout did in its own.
- **Resolution:** `assertChecksOutValidatedSha` matches with a non-global regex; the count uses its own global copy.
- **Verification:** On a header-padded `build` job the fixed test passes and the old one fails. A regression test checks a long text and then a short one; making the per-job regex global again fails it.
- **Prevention/follow-up:** Do not pass a `/g` or `/y` regex to `assert.match` or `regex.test` more than once. Count with `String.prototype.match`, and test with a non-global regex.
- **Reusable learning:** A global regex carries state between `test()` calls. Sharing one across assertions makes unrelated edits flip results.
- **References:** `scripts/release-workflow.test.js`.
