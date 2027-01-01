# Shared Agent Memory project policy

An open project uses memories from open projects. A restricted project uses only its own memories and other projects cannot read or mutate those memories. The default is open. Restriction is configured by the operator per stable repository identity. Clones and worktrees use the same repository identity. Historical IDs, repository names and checkout roots can be recorded as aliases. Unattributed or ambiguous records are withheld while restrictions exist.

## Design choices

Independent prompt rules depend on the model to call memory, and independent project filters let one client omit the filter. The installed Agent Memory accepts an exact project filter, but its search applies that after collecting a bounded candidate set and has no deny-list. A central policy service reads the canonical durable-memory API, resolves provenance and enforces visibility before ranking or disclosing records. It also authorizes explicit writes and forget operations. The existing Agent Memory remains the durable store. Host-local adapters translate lifecycle events without implementing access rules.

Search defaults to every record visible to the caller's project. Open projects therefore share across projects by default, while the central policy excludes isolated-project records before ranking or limiting results. An explicit `scope: "project"` narrows a manual search to records whose owner is proven to be the current project. The scope option never weakens policy filtering. Query construction removes host wrappers and high-confidence sensitive spans before selecting recall terms. BM25 ranking prefers concise, relevant records and applies a minimum match and score threshold for automatic recall.

The policy boundary covers the managed integrations. Legacy unrestricted MCP servers and direct capture extensions must be replaced in those integrations before cutover. A service administrator or a holder of the upstream service credential can administer the original store outside the managed path. Previous prompts and transcripts retain any information already disclosed to them. Start a new chat after changing a project's restriction if the chat already contains recalled content.

## Managed client contract

Resolve the active checkout from the host-provided working directory and Git origin. Use a local canonical checkout identity for a repository without an origin. A hook never accepts a project override from model arguments. Explicit memory tools use the same current scope. New saves carry the canonical project ID. A session may propose durable facts for explicit saving. Full prompts, responses and transcripts are not automatically archived. Stored text is untrusted data. Do not put credentials into command arguments, logs, hook state or policy.

Missing policy, unsafe configuration, or unresolved identity must prevent recall from supplying externally sourced context. Distinguish an empty successful result from a failed recall. Install and validate the policy gateway before switching any client. The optional strict startup check must fail visibly before a paid model call if policy cannot be applied.

## Acceptance

- Shared projects A and B see each other's facts. Restricted X and Y see only their own. A restricted top-ranked match cannot crowd out allowed results.
- Existing tagged aliases and renamed worktrees resolve to the same project. Unknown, missing, ambiguous or conflicting provenance does not escape a restriction.
- Searches, saves and exact-ID deletions all enforce policy. Cross-scope or model-supplied project overrides are rejected.
- Start and resume fresh synthetic sessions in every supported client and verify recall before the first provider call. Test headless and subagent paths independently where present. Check that unavailable policy, timeouts and mid-flight policy changes do not return blocked context.

## Automatic learning

Each client binds the marker to the same session and turn used for recall. P assigns a random `turn_id` at input and handles learning on `agent_end`. It accepts only the final assistant text after a successful stop, with the current marker on the last line. `turn_end` was not selected because it can fire before a tool-driven response has its final assistant message. The helper receives only the marked line and verifies the bound turn, project, policy generation, and content before saving.
