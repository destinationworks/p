# 2026-12-15 — Claude Code completed-turn learning correlation

- **Status:** Resolved
- **Task/context:** Add automatic Agent Memory learning after completed Claude Code turns to the shared project-policy lifecycle.
- **Unexpected observation or failure:** Claude Code already received project recall on `UserPromptSubmit`, but the completion hook and installer stage were missing, so marked learnings were not automatically saved after Claude turns.
- **Evidence:** Claude's documented common hook input supplies `prompt_id`; its `Stop` event supplies `last_assistant_message` and `stop_hook_active`. Before the change, Claude was excluded from the Stop lifecycle and learning instruction surface allowlist.
- **Approaches tried:**
  - **Attempt:** Correlate completion using the Codex `turn_id` field.
    - **Outcome:** Did not work.
    - **Why:** Claude's hook uses `prompt_id`; without it the preflight marker cannot be scoped to the corresponding completed prompt.
  - **Attempt:** Register Claude Stop with no explicit completion-state check.
    - **Outcome:** Did not work.
    - **Why:** Re-entrant or incomplete Stop events must not save.
- **Root cause:** Claude Code's input schema differs from Codex's, and its Stop registration was omitted even though Claude already had pre-model recall.
- **Resolution:** Use `prompt_id` in preflight and Stop, save only when `stop_hook_active === false`, add an idempotent `claude-stop` installer stage, and document the lifecycle.
- **Verification:** Focused lifecycle tests exercise marker correlation, a mismatched or missing `prompt_id`, a missing completion flag, active re-entrant Stop, and one successful save. The installer test checks the exact executable, installed hook path, surface argument, command type, idempotence, and preservation of unrelated settings.
- **Prevention/follow-up:** Keep hook-specific schemas explicit and fail closed when correlation or completion fields are absent. Run the full integration and repository gates before publishing.
- **Reusable learning:** Similar lifecycle events across agents do not guarantee identical payload fields; correlate each host with its documented per-turn identifier and require an explicit completed-turn signal before learning.
- **References:** [Claude Code Hooks documentation](https://code.claude.com/docs/en/hooks); `integrations/agent-memory/learning-lifecycle.test.js`; `integrations/agent-memory/install-local.test.js`.
