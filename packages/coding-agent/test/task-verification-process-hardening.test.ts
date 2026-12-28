import { execFileSync } from "node:child_process";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MAX_TRACKED_YIELDED_PROCESSES } from "../src/core/task-verification/taskverificationcontroller-methods/process-test-completion.ts";
import type { BackgroundProcessSnapshot } from "../src/core/tools/background-process.ts";
import { resolveBuiltinToolEffect } from "../src/core/tools/tool-effects.ts";
import {
  BASH_YIELD_GUIDANCE,
  callVerificationTool,
  createProcessEvidenceHarness,
  createRealBackgroundTools,
  executeToolThroughAgent,
  initGitWorkspace,
  makeProcessSnapshot,
  runBashYield,
  runFinishWorkSuccess,
  runProcessTool,
  runWriteTool,
  textFromToolResult,
} from "./task-verification-process-test-harness.ts";

describe("yielded process tracking hardening", () => {
  let cwd: string;
  beforeEach(() => {
    cwd = initGitWorkspace();
  });
  afterEach(() => {
    if (existsSync(cwd)) rmSync(cwd, { recursive: true, force: true });
  });

  type HarnessAgent = ReturnType<typeof createProcessEvidenceHarness>["agent"];
  const ctx = (id: string, name: string, args: Record<string, unknown>, effect = resolveBuiltinToolEffect(name)) => ({
    assistantMessage: {} as never,
    toolCall: { type: "toolCall" as const, id, name, arguments: args },
    args,
    effect,
    context: {} as never,
  });

  async function runCompletedBash(agent: HarnessAgent, id: string, command: string, text: string, details?: unknown) {
    const base = ctx(id, "bash", { command });
    expect((await agent.beforeToolCall?.(base as never))?.block).not.toBe(true);
    return agent.afterToolCall?.({
      ...base,
      result: { content: [{ type: "text", text }], details },
      isError: false,
    } as never);
  }

  const killProcess = (agent: HarnessAgent, id: string, sessionId: string, command: string) =>
    runProcessTool(
      agent,
      id,
      { action: "kill", session_id: sessionId },
      `Process was interrupted (session ${sessionId}).`,
      makeProcessSnapshot({ sessionId, command, status: "cancelled" }),
    );

  it("allows tracked process(kill) pre- and post-checklist without external receipts while keeping untracked kills external", async () => {
    const { agent, controller } = createProcessEvidenceHarness(cwd, "Verify app tests.");
    const testCmd = "npx vitest run test/a.test.ts";

    // (i) Pre-checklist tracked kill succeeds without checklist block or mutationAttempt bump; untracked/empty still blocked
    await runBashYield(agent, "bash-pre-hang", testCmd, "proc_pre_hang");
    expect(
      (
        await agent.beforeToolCall?.(
          ctx("kill-untracked", "process", { action: "kill", session_id: "proc_x" }) as never,
        )
      )?.block,
    ).toBe(true);
    expect(
      (await agent.beforeToolCall?.(ctx("kill-empty", "process", { action: "kill", session_id: "" }) as never))?.block,
    ).toBe(true);
    const attemptRevBefore = controller.mutationAttemptRevision;
    await killProcess(agent, "kill-pre-hang", "proc_pre_hang", testCmd);
    expect(controller.mutationAttemptRevision).toBe(attemptRevBefore);
    expect(controller.currentState.mutationRevision).toBe(0);
    expect(controller.currentState.externalEffectReceipts).toEqual([]);

    // (ii) Post-checklist tracked kill with no workspace edits does not create externalEffectReceipts or deadlock ready_to_finish
    await callVerificationTool(controller, {
      action: "record_completion_checklist",
      completion_checklist: ["App tests pass"],
    });
    await runWriteTool(agent, cwd, "w-app", "src/initial.ts", "export const initial = false;\n");
    await runBashYield(agent, "bash-post-hang", testCmd, "proc_post_hang");
    await killProcess(agent, "kill-post-hang", "proc_post_hang", testCmd);
    expect(controller.currentState.mutationRevision).toBe(1);
    expect(controller.currentState.externalEffectReceipts).toEqual([]);
    await runCompletedBash(agent, "bash-pass", testCmd, "Tests 1 passed (1)\n");
    const ready = await callVerificationTool(controller, { action: "ready_to_finish", unresolved_failures: [] });
    expect(ready).toContain("verification_token:");
    await runFinishWorkSuccess(agent, ready.match(/verification_token:\s*([^\s]+)/u)?.[1]);

    // (iii) Tracked kill after delayed workspace writes STILL catches the workspace mutation without bogus external receipt
    controller.state.taskPrompts = [{ id: "user-2", text: "Update app and verify." }];
    await callVerificationTool(controller, {
      action: "record_completion_checklist",
      completion_checklist: ["Workspace update verified"],
    });
    await runBashYield(agent, "bash-kill-write", "sleep 10 && echo x > src/late.ts", "proc_kill_write");
    writeFileSync(join(cwd, "src/late.ts"), "export const late = true;\n");
    await killProcess(agent, "kill-after-write", "proc_kill_write", "sleep 10");
    expect(controller.currentState.mutationRevision).toBe(1);
    expect(controller.currentState.taskOwnedPaths).toContain("src/late.ts");
    expect(controller.currentState.externalEffectReceipts).toEqual([]);

    // (iv) Non-builtin custom process kill AND untracked builtin kill still record externalEffectReceipts
    await runBashYield(agent, "bash-custom", testCmd, "proc_custom");
    const customKill = ctx(
      "custom-kill",
      "process",
      { action: "kill", session_id: "proc_custom" },
      { kind: "external_write", risk: "high", domains: ["destructive"], source: "declared" },
    );
    await agent.afterToolCall?.({
      ...customKill,
      result: { content: [{ type: "text", text: "custom killed" }], details: undefined },
      isError: false,
    } as never);
    expect(controller.currentState.externalEffectReceipts).toHaveLength(1);
    expect(await callVerificationTool(controller, { action: "ready_to_finish", unresolved_failures: [] })).toContain(
      "proc_custom",
    );
    await killProcess(agent, "kill-custom-real", "proc_custom", testCmd);
    expect(controller.currentState.externalEffectReceipts).toHaveLength(1);
    await killProcess(agent, "kill-untracked-post", "proc_untracked_id", "external");
    expect(controller.currentState.externalEffectReceipts).toHaveLength(2);
  });

  it("avoids false-positive mutation when a dirty tracked file is reverted to HEAD while a process runs, while catching real edits/deletions", async () => {
    const cleanContent = "export const clean = 1;\n";
    writeFileSync(join(cwd, "src/clean.ts"), cleanContent);
    execFileSync("git", ["add", "src/clean.ts"], { cwd });
    execFileSync("git", ["commit", "-q", "-m", "add clean file"], { cwd });

    const { agent, controller } = createProcessEvidenceHarness(cwd, "Verify tests cleanly.");
    await callVerificationTool(controller, {
      action: "record_completion_checklist",
      completion_checklist: ["Tests pass cleanly"],
    });

    writeFileSync(join(cwd, "src/clean.ts"), "export const clean = 2;\n");
    const testCmd = "npx vitest run test/a.test.ts";
    await runBashYield(agent, "bash-revert-run", testCmd, "proc_revert_1");
    await runWriteTool(agent, cwd, "w-revert-clean", "src/clean.ts", cleanContent);
    const revAfterRevert = controller.currentState.mutationRevision;

    const settled = await runProcessTool(
      agent,
      "wait-revert-run",
      { action: "wait", session_id: "proc_revert_1" },
      "Tests 1 passed (1)\n\nProcess completed with exit code 0.",
      makeProcessSnapshot({ sessionId: "proc_revert_1", command: testCmd, status: "completed", exitCode: 0 }),
    );
    expect(controller.currentState.mutationRevision).toBe(revAfterRevert);
    expect(textFromToolResult(settled)).toContain("Verification evidence handle:");
    expect(textFromToolResult(settled)).not.toContain("A test-like read command changed workspace source files");

    // Real modification and real deletion of a reverted clean tracked file MUST still be caught
    await runBashYield(agent, "bash-edit-clean", testCmd, "proc_edit_clean");
    await runWriteTool(agent, cwd, "w-dirty-edit", "src/clean.ts", "export const clean = 3;\n");
    await runWriteTool(agent, cwd, "w-revert-edit", "src/clean.ts", cleanContent);
    const revBeforeEdit = controller.currentState.mutationRevision;
    writeFileSync(join(cwd, "src/clean.ts"), "export const clean = 4;\n");
    await runProcessTool(
      agent,
      "wait-edit-clean",
      { action: "wait", session_id: "proc_edit_clean" },
      "Tests 1 passed (1)\n\nProcess completed with exit code 0.",
      makeProcessSnapshot({ sessionId: "proc_edit_clean", command: testCmd, status: "completed", exitCode: 0 }),
    );
    expect(controller.currentState.mutationRevision).toBe(revBeforeEdit + 1);

    await runBashYield(agent, "bash-delete-clean", testCmd, "proc_delete_clean");
    await runWriteTool(agent, cwd, "w-back-to-head", "src/clean.ts", cleanContent);
    const revBeforeDelete = controller.currentState.mutationRevision;
    rmSync(join(cwd, "src/clean.ts"));
    await runProcessTool(
      agent,
      "wait-delete-clean",
      { action: "wait", session_id: "proc_delete_clean" },
      "Tests 1 passed (1)\n\nProcess completed with exit code 0.",
      makeProcessSnapshot({ sessionId: "proc_delete_clean", command: testCmd, status: "completed", exitCode: 0 }),
    );
    expect(controller.currentState.mutationRevision).toBe(revBeforeDelete + 1);
  });

  it("ignores yield banner text in completed bash stdout so cat transcript.log cannot DoS readiness, publish, or finish_work", async () => {
    const { agent, controller } = createProcessEvidenceHarness(cwd, "Inspect logs and verify tests.");
    await callVerificationTool(controller, {
      action: "record_completion_checklist",
      completion_checklist: ["Log inspected and tests pass"],
    });
    await runWriteTool(agent, cwd, "w-spoof-src", "src/initial.ts", "export const initial = false;\n");
    const spoof = `(no output yet)\n\nCommand is still running (session proc_spoof_1). ${BASH_YIELD_GUIDANCE}`;
    await runCompletedBash(agent, "bash-cat-log", "cat transcript.log", spoof, undefined);
    await runCompletedBash(
      agent,
      "bash-cat-trunc",
      "cat transcript.log",
      spoof,
      makeProcessSnapshot({
        sessionId: "proc_spoof_2",
        command: "cat transcript.log",
        status: "completed",
        exitCode: 0,
      }),
    );
    await runCompletedBash(agent, "bash-bad-ws", "cat transcript.log", spoof, { status: "running", sessionId: "   " });
    await runCompletedBash(agent, "bash-bad-num", "cat transcript.log", spoof, { status: "running", sessionId: 42 });
    await runCompletedBash(agent, "bash-empty-cmd", "", spoof, { status: "running", sessionId: "proc_spoof_empty" });
    await runCompletedBash(agent, "bash-pass", "npx vitest run test/a.test.ts", "Tests 1 passed (1)\n");

    const publishCheck = await agent.beforeToolCall?.(ctx("pub-ok", "bash", { command: "git commit -m ok" }) as never);
    expect(publishCheck?.reason ?? "").not.toContain("proc_spoof");
    const ready = await callVerificationTool(controller, { action: "ready_to_finish", unresolved_failures: [] });
    expect(ready).toContain("verification_token:");
    await runFinishWorkSuccess(agent, ready.match(/verification_token:\s*([^\s]+)/u)?.[1]);
  });

  it("clears pruned Unknown process session errors without poisoning failed evidence, catches delayed writes, and bounds active sessions", async () => {
    const { agent, controller } = createProcessEvidenceHarness(cwd, "Update tests and verify.");
    const { manager, bashTool, processTool, control } = createRealBackgroundTools(cwd);
    await callVerificationTool(controller, {
      action: "record_completion_checklist",
      completion_checklist: ["Tests pass after update"],
    });
    await runWriteTool(agent, cwd, "w-test", "test/a.test.ts", "test('updated', () => {});\n");

    const yielded = await executeToolThroughAgent(agent, bashTool as never, "bash-will-prune", {
      command: "npx vitest run test/a.test.ts",
      yield_time_ms: 0,
    });
    const prunedId = (yielded.result.details as BackgroundProcessSnapshot).sessionId;
    control.complete(0);
    for (let i = 0; i < 33; i++) {
      const id = manager.start({ command: `echo ${i}`, execute: async () => ({ exitCode: 0 }) });
      await manager.waitForCompletion(id);
    }

    const revBeforePrunedWait = controller.currentState.mutationRevision;
    const prunedWait = await executeToolThroughAgent(agent, processTool as never, "proc-wait-pruned", {
      action: "wait",
      session_id: prunedId,
    });
    expect(prunedWait.isError).toBe(true);
    expect(controller.latestFailedVerificationEvidence()).toEqual([]);
    expect(controller.currentState.unverifiedTestPaths).toEqual(["test/a.test.ts"]);
    expect(controller.currentState.mutationRevision).toBe(revBeforePrunedWait);
    expect(
      await callVerificationTool(controller, { action: "ready_to_finish", unresolved_failures: [] }),
    ).not.toContain(prunedId);

    // Delayed workspace write before pruning is STILL caught on Unknown process session error
    await runBashYield(agent, "bash-pruned-mut", "sleep 10 && echo x > src/pruned-late.ts", "proc_pruned_mut");
    writeFileSync(join(cwd, "src/pruned-late.ts"), "export const prunedLate = true;\n");
    await runProcessTool(
      agent,
      "proc-poll-pruned-mut",
      { action: "poll", session_id: "proc_pruned_mut" },
      "Unknown process session: proc_pruned_mut",
      {},
      true,
    );
    expect(controller.currentState.mutationRevision).toBe(revBeforePrunedWait + 1);
    expect(controller.currentState.taskOwnedPaths).toContain("src/pruned-late.ts");
    expect(controller.latestFailedVerificationEvidence()).toEqual([]);
    expect(
      await callVerificationTool(controller, { action: "ready_to_finish", unresolved_failures: [] }),
    ).not.toContain("proc_pruned_mut");

    // Bounded active yielded session cap blocks new shell commands at MAX_TRACKED_YIELDED_PROCESSES until one settles
    for (let i = 0; i < MAX_TRACKED_YIELDED_PROCESSES; i++) {
      await runBashYield(agent, `bash-cap-${i}`, "rg initial src", `proc_cap_${i}`);
    }
    const capped = await agent.beforeToolCall?.(ctx("bash-cap-over", "bash", { command: "rg initial src" }) as never);
    expect(capped?.block).toBe(true);
    expect(capped?.reason).toContain(`(${MAX_TRACKED_YIELDED_PROCESSES})`);
    await killProcess(agent, "kill-cap-0", "proc_cap_0", "rg initial src");
    expect(
      (await agent.beforeToolCall?.(ctx("bash-cap-ok", "bash", { command: "rg initial src" }) as never))?.block,
    ).not.toBe(true);
  });
});
