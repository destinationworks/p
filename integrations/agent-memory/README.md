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
- Codex and Claude Code use `UserPromptSubmit`. Codex requires trusting the installed hook in `/hooks` and verifies the exact hook hash. Antigravity uses `PreInvocation` and checks policy during subsequent invocations.
- Orust's built-in provider reads the same client configuration before model requests once the companion source change is installed. Orust routes that delegate model execution to another harness need that harness's active hook. The separate personal-preference store is outside project memory.
- An unbound global MCP connector exposes only the health check. Explicit tools in a project-local MCP declaration require an operator-pinned absolute `AGENT_MEMORY_MCP_WORKSPACE`. The terminal command can be run from the active checkout and reads its argument JSON from stdin.

The default storage path saves explicit durable facts. The old P extension's automatic transcript snippets and unstructured observations are outside this policy path. The gateway searches durable memories. It never returns backend administration metadata or unrestricted observations. Lexical ranking takes place after policy filtering, before a result limit is applied.

The adapters fail closed on unavailable policy. If the current session has already been bound, a changed policy or workspace requires a fresh session. Conversations created before cutover can already contain prior memory and should be closed before working in an isolated scope. A direct OS administrator or an independent legacy client with the upstream credential retains its previous service access.

See [the design and acceptance checklist](DESIGN.md). Installation modifies existing hook files in place and stores their prior versions in private Brotli Q6 backups. The one-copy local and remote entrypoints use Node 24 or newer. No Node package or new Agent Memory service is installed by the gateway.
