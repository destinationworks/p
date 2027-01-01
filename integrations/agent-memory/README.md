# Agent Memory for managed coding agents

The mini-PC gateway applies one policy to managed clients. Open projects can read durable memory from all open projects. An isolated project can read only its own memory. Other projects cannot read its records. Forget operations always require the owner project. A plain-text historical alias or checkout root is accepted only when it identifies one project.

## Change a project policy

Run the command from the project's checkout. Pass previous project IDs or old names as optional arguments.

```sh
node "$HOME/.local/lib/agent-memory-policy/memory-cli.js" scope isolated old-project-name
node "$HOME/.local/lib/agent-memory-policy/memory-cli.js" scope shared
node "$HOME/.local/lib/agent-memory-policy/memory-cli.js" scope list
```

The command records the Git origin and current checkout root. If a legacy checkout is elsewhere, run the command from that checkout too, using the same origin and mode. An unknown historical record is withheld when any project is isolated. Existing chats can retain previously supplied context. Start a new chat after changing the policy. The policy command is an operator workflow. It uses the trusted SSH account, which can also administer the underlying service.

## Client operation

- P loads the managed extension. It performs recall on input and attaches the result before model startup. It offers explicit search, save and forget tools using the active session directory. Search defaults to all records visible under the project's policy, and `scope: "project"` narrows a manual search to records with proven ownership. A prompt queued during an active turn is refused with an instruction to resend after that turn. This keeps queued prompts from bypassing the preflight.
- P binds a random turn ID at input and saves a learning only from the terminal `agent_end` event for the same session, when the last assistant message stopped successfully and ends with the current marker. It sends only that marked line to the helper. Error, aborted, stale-session, tool-call, unmarked, or malformed completions do not write.
- Codex and Claude Code use `UserPromptSubmit` and `Stop`. Codex requires trusting the installed hook in `/hooks` and verifies the exact hook hash. Antigravity uses `PreInvocation` once for an explicit user step. It ignores later invocations of that step. At `Stop` it checks the final reply against the original step, allowing the SDK's intervening memory message and completed tool work.
- Orust's built-in provider reads the same client configuration before model requests once the companion source change is installed. Orust routes that delegate model execution to another harness need that harness's active hook. The separate personal-preference store is outside project memory.
- An unbound global MCP connector exposes only the health check. Explicit tools in a project-local MCP declaration require an operator-pinned absolute `AGENT_MEMORY_MCP_WORKSPACE`. The terminal command can be run from the active checkout and reads its argument JSON from stdin.

The explicit save path remains available. P, Codex, Claude Code, Antigravity, and Orust's built-in route can also save one verified reusable fact after a completed turn. The model marks the fact with the current turn's identifier. P and Codex use `turn_id`; Claude Code correlates `UserPromptSubmit` and `Stop` through Claude's `prompt_id`. The handler extracts only that line and checks its length and content locally. Orust sends only the marked line to the helper. Antigravity reads up to 128 KiB from the current conversation's compact transcript and requires a matching user turn and a completed final response. If the transcript is missing, late, truncated, or ambiguous, it skips the write.

Antigravity App, CLI and IDE have separate [conversation directories](https://antigravity.google/docs/hooks/). If the event identifies the full log, the adapter reads only its compact sibling in the same conversation directory. Before recall, the latest transcript step must be an untruncated explicit user input that exactly matches the request after removing only known host wrappers. It skips a missing or malformed transcript, substring-only match, mismatched conversation, invalid workspace, or symlink. Learning receipts also bind to that exact user step.

The same gateway verifies that the project and policy generation still match the turn. The local helper claims each exact project and note once before applying the change. It does not retry after an unconfirmed write. Saved notes follow the project visibility policy. The marker line can appear in the agent's reply. Models may omit it, and content checks reject some valid facts. No extra model call runs.

Propose only generic technical facts for automatic learning. The local helper and gateway both reject common personal and credential terms, long identifiers and grouped numbers. These filters cannot identify every sensitive sentence. Keep confidential material out of marked lines. When a write is uncertain, check for the fact with a scoped search before considering an explicit save. The same note stays suppressed on this machine even if the original call failed locally.

Update the gateway under its existing exclusive policy lock. Stage `package.json`, `private-io.js`, `project-policy.js`, `policy-admin.js`, `learning-content.js`, `query-stop-words.js`, `query-terms.js`, `memory-service.js` and `gateway.js` from the same revision. Check that the entry point loads with its dependencies before activation. Keep a verified rollback copy and leave the project policy in place.

Run `python3 install-local.py runtime` before registering clients. The installer checks TypeBox and all targets, then compresses and verifies the previous bytes of changed helpers under `~/.config/agent-memory-policy/rollback` before the first replacement. A retry skips identical files. After an interrupted upgrade, verify the installed hashes and restore changed files from the matching private backups as a set if necessary. Run `install-local.py` separately for each desired stage (`p`, `codex`, `claude`, `antigravity`, `codex-stop`, `claude-stop`, `antigravity-stop`). Review and trust new Codex definitions through `/hooks`. Orust requires a build with the completion callback.

The old P extension's automatic transcript snippets and unstructured observations are outside this policy path. The gateway searches durable memories. It never returns backend administration metadata or unrestricted observations. Lexical ranking takes place after policy filtering, before a result limit is applied.

If the policy cannot be verified, the agent may continue without any new memory context. P drops the previous context even when its warning UI is disconnected. The gateway still rejects unauthorized reads and writes. Start a fresh session after changing the policy or workspace to avoid reusing memory already present in the original conversation. Conversations created before cutover can already contain prior memory and should be closed before working in an isolated scope. A direct OS administrator or an independent legacy client with the upstream credential retains its previous service access.

See [the design and acceptance checklist](DESIGN.md). Installation modifies existing hook files in place and stores their prior versions in private Brotli Q6 backups. The one-copy local and remote entrypoints use Node 24 or newer. No Node package or new Agent Memory service is installed by the gateway.
