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

- P loads the managed extension. It performs recall on input and attaches the result before model startup. It offers explicit search, save and forget tools using the active session directory. A prompt queued during an active turn is refused with an instruction to resend after that turn. This keeps queued prompts from bypassing the preflight.
- Codex and Claude Code use `UserPromptSubmit`. Claude Code also uses `Stop` to save one marked learning, correlated to the same `prompt_id`. Codex requires trusting the installed hook in `/hooks` and verifies the exact hook hash. Antigravity uses `PreInvocation` and checks policy during subsequent invocations.
- Orust's built-in provider reads the same client configuration before model requests once the companion source change is installed. Orust routes that delegate model execution to another harness need that harness's active hook. The separate personal-preference store is outside project memory.
- An unbound global MCP connector exposes only the health check. Explicit tools in a project-local MCP declaration require an operator-pinned absolute `AGENT_MEMORY_MCP_WORKSPACE`. The terminal command can be run from the active checkout and reads its argument JSON from stdin.

The explicit save path remains available. Codex, Claude Code, Antigravity, and Orust's built-in route can also save one verified reusable fact after a completed turn. The model marks the fact with the current turn's identifier. Claude Code correlates `UserPromptSubmit` and `Stop` through Claude's `prompt_id`; Codex uses `turn_id`. The handler extracts only that line and checks its length and content locally. Orust sends only the marked line to the helper. Antigravity reads up to 128 KiB from the current conversation's compact transcript and requires a matching user turn and a completed final response. If the transcript is missing, late, truncated, or ambiguous, it skips the write.

Antigravity App, CLI and IDE have separate [conversation directories](https://antigravity.google/docs/hooks/). If the event identifies the full log, the adapter reads only its compact sibling in the same conversation directory. It accepts the exact prompt or the host's wrapped request with matching text. It skips a missing compact log, ambiguous request, mismatched conversation or symlink.

The same gateway verifies that the project and policy generation still match the turn. The local helper claims each exact project and note once before applying the change. It does not retry after an unconfirmed write. Saved notes follow the project visibility policy. The marker line can appear in the agent's reply. Models may omit it, and content checks reject some valid facts. No extra model call runs.

Propose only generic technical facts for automatic learning. The local helper and gateway both reject common personal and credential terms, long identifiers and grouped numbers. These filters cannot identify every sensitive sentence. Keep confidential material out of marked lines. When a write is uncertain, check for the fact with a scoped search before considering an explicit save. The same note stays suppressed on this machine even if the original call failed locally.

Update the gateway files `gateway.js`, `memory-service.js`, and `learning-content.js` together under the existing policy lock. Install the local runtime before registering Codex, Claude Code, and Antigravity's `Stop` hooks. To add only these registrations to existing profiles, run `install-local.py codex-stop`, `install-local.py claude-stop`, and `install-local.py antigravity-stop`. Review and trust the new Codex definition through `/hooks`. Orust requires a build with the completion callback.

The old P extension's automatic transcript snippets and unstructured observations are outside this policy path. The gateway searches durable memories. It never returns backend administration metadata or unrestricted observations. Lexical ranking takes place after policy filtering, before a result limit is applied.

If the policy cannot be verified, the agent may continue without any new memory context. P drops the previous context even when its warning UI is disconnected. The gateway still rejects unauthorized reads and writes. Start a fresh session after changing the policy or workspace to avoid reusing memory already present in the original conversation. Conversations created before cutover can already contain prior memory and should be closed before working in an isolated scope. A direct OS administrator or an independent legacy client with the upstream credential retains its previous service access.

See [the design and acceptance checklist](DESIGN.md). Installation modifies existing hook files in place and stores their prior versions in private Brotli Q6 backups. The one-copy local and remote entrypoints use Node 24 or newer. No Node package or new Agent Memory service is installed by the gateway.
