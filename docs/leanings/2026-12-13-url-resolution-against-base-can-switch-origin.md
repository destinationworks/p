# 2026-12-13 — Resolving a request path against an upstream URL can switch origin

- **Status:** Resolved
- **Task/context:** Triage of the CodeQL `js/request-forgery` alert on the certified benchmark egress proxy (`benchmarks/src/harness/certified-egress-proxy.ts`) and of the `js/incomplete-url-substring-sanitization` alerts on OpenAI-compatible provider detection.
- **Unexpected observation or failure:** The proxy accepted only `<base path>/chat/completions` and `<base path>/models`, so the client could not choose the target. It still built the upstream URL with `new URL(request.url, upstream)`. When the configured upstream path starts with `//` (for example `http://127.0.0.1:8080//127.0.0.1:9090/v1`), the exact accepted path is a network-path reference. URL resolution then sends the request, with the proxy's bearer key, to `127.0.0.1:9090` instead of the configured origin.
- **Evidence:** `benchmarks/test/harness/certified-egress-proxy-upstream-origin.test.ts` fails on the old code: the second server receives the completion request.
- **Approaches tried:**
  - **Attempt:** Treat the alert as a false positive because the path is limited to two fixed endpoints.
    - **Outcome:** Did not work
    - **Why:** The allowed path comes from the configured base path, and URL resolution reads that path's `//` prefix as a host.
  - **Attempt:** Copy the configured upstream URL and set `pathname` to `<base path>/<fixed endpoint>`.
    - **Outcome:** Worked
    - **Why:** Setting `pathname` never changes the origin, and the endpoint is a constant rather than client text.
- **Root cause:** `new URL(relative, base)` resolves the reference before using it as a path. A reference that starts with `//` replaces the host.
- **Resolution:** The proxy builds the forwarded URL from the configured upstream plus a constant endpoint name. Provider compatibility detection now compares the parsed base URL host, including subdomains, instead of searching the URL text, so a provider domain in a proxy path or a look-alike host no longer selects that provider's request format.
- **Verification:** New proxy regression tests and `packages/ai/test/openai-completions-compat-host-detection.test.ts`. Both fail on the old code.
- **Prevention/follow-up:** None outstanding.
- **Reusable learning:** To forward to a fixed upstream, copy the upstream `URL` and assign `pathname`. Never call `new URL(requestPath, upstream)`, even with an allow-listed path. Match provider or host identity on `new URL(x).hostname` (equal to the domain or ending in `.domain`), never with `includes()` on the URL text.
- **References:** `benchmarks/test/harness/certified-egress-proxy-upstream-origin.test.ts`, `packages/ai/src/providers/openai-completions/base-url-host.ts`.
