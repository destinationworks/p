import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolvedTaskVerificationToolEffect } from "../src/core/task-verification/taskverificationcontroller-methods/tool-effect-resolution.ts";
import type { BackgroundProcessSnapshot } from "../src/core/tools/background-process.ts";
import { resolveBuiltinToolEffect } from "../src/core/tools/tool-effects.ts";
import {
  callVerificationTool,
  createProcessEvidenceHarness,
  createRealBackgroundTools,
  executeToolThroughAgent,
  makeProcessSnapshot,
  runBashYield,
  runFinishWorkSuccess,
  runProcessTool,
  runWriteTool,
  textFromToolResult,
} from "./task-verification-process-test-harness.ts";

describe("process tool effect resolution and yielded test completion", () => {
  let cwd: string;

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), "p-process-wait-"));
  });

  afterEach(() => {
    if (existsSync(cwd)) rmSync(cwd, { recursive: true, force: true });
  });

  it("classifies process wait/poll as read and kill/unknown as external_write without downgrading custom tools", () => {
    const externalProcess = {
      kind: "external_write",
      risk: "high",
      domains: ["destructive", "persistent_state"],
      source: "builtin",
    };
    const readEffect = { kind: "read", risk: "normal", domains: [], source: "builtin" };

    expect(resolveBuiltinToolEffect("process")).toEqual(externalProcess);
    expect(resolveBuiltinToolEffect("process", { action: "wait", session_id: "proc_1" })).toEqual(readEffect);
    expect(resolveBuiltinToolEffect("process", { action: "poll", session_id: "proc_1" })).toEqual(readEffect);
    expect(resolveBuiltinToolEffect("process", { action: "kill", session_id: "proc_1" })).toEqual(externalProcess);
    expect(resolveBuiltinToolEffect("process", { action: "other", session_id: "proc_1" })).toEqual(externalProcess);
    expect(resolveBuiltinToolEffect("process", null)).toEqual(externalProcess);
    expect(resolveBuiltinToolEffect("process", ["wait"])).toEqual(externalProcess);

    const builtinEffect = resolveBuiltinToolEffect("process");
    expect(
      resolvedTaskVerificationToolEffect({
        toolCall: { name: "process" },
        args: { action: "wait", session_id: "proc_1" },
        effect: builtinEffect,
      } as never),
    ).toEqual(readEffect);
    expect(
      resolvedTaskVerificationToolEffect({
        toolCall: { name: "process" },
        args: { action: "poll", session_id: "proc_1" },
      }),
    ).toEqual(readEffect);
    expect(
      resolvedTaskVerificationToolEffect({
        toolCall: { name: "process" },
        args: { action: "kill", session_id: "proc_1" },
        effect: builtinEffect,
      } as never),
    ).toEqual(externalProcess);
    expect(
      resolvedTaskVerificationToolEffect({
        toolCall: { name: "process" },
        args: { action: "wait", session_id: "proc_1" },
        effect: { kind: "external_write", risk: "high", domains: ["destructive"], source: "declared" },
      } as never),
    ).toEqual({ kind: "external_write", risk: "high", domains: ["destructive"], source: "declared" });
  });

  it("verifies real BackgroundProcessManager bash yield -> poll -> wait -> finish_work and real failure/kill flows", async () => {
    const { agent, controller } = createProcessEvidenceHarness(cwd);
    const { bashTool, processTool, control } = createRealBackgroundTools(cwd);
    await callVerificationTool(controller, {
      action: "record_completion_checklist",
      completion_checklist: ["App logic passes tests"],
    });
    await runWriteTool(agent, cwd, "w-src", "src/app.ts", "export const value = 1;\n");
    await runWriteTool(agent, cwd, "w-test", "test/app.test.ts", "test('app', () => {});\n");

    const cmd = "npx vitest run test/app.test.ts --color=false";
    const yielded = await executeToolThroughAgent(agent, bashTool as never, "bash-real-1", {
      command: cmd,
      yield_time_ms: 0,
    });
    const sessionId = (yielded.result.details as BackgroundProcessSnapshot).sessionId;
    expect(sessionId).toMatch(/^proc_/u);
    expect(textFromToolResult(yielded.after)).not.toContain("exited without error");
    expect(controller.currentState.unverifiedTestPaths).toEqual(["test/app.test.ts"]);

    // Simulate turn boundary clearing per-turn maps
    controller.testVerificationStarts.clear();
    controller.workspaceSourceSnapshots.clear();
    controller.workspaceTestSnapshots.clear();
    controller.bashFingerprints.clear();

    const runningPoll = await executeToolThroughAgent(agent, processTool as never, "proc-poll-1", {
      action: "poll",
      session_id: sessionId,
    });
    expect(textFromToolResult(runningPoll.after)).not.toContain("Verification evidence handle:");
    expect(controller.currentState.mutationRevision).toBe(2);

    const waitPromise = executeToolThroughAgent(agent, processTool as never, "proc-wait-1", {
      action: "wait",
      session_id: sessionId,
      yield_time_ms: 2000,
    });
    control.emit("✓ test/app.test.ts (2 tests)\nTest Files 1 passed (1)\nTests 2 passed (2)\n");
    control.complete(0);
    const completed = await waitPromise;
    expect(completed.isError).toBe(false);
    expect(textFromToolResult(completed.after)).toContain("Verification evidence handle:");
    expect(controller.currentState.mutationRevision).toBe(2);
    expect(controller.currentState.externalEffectReceipts).toEqual([]);
    expect(controller.currentState.unverifiedTestPaths).toEqual([]);

    const ready = await callVerificationTool(controller, { action: "ready_to_finish", unresolved_failures: [] });
    expect(ready).toContain("verification_token:");
    await runFinishWorkSuccess(agent, ready.match(/verification_token:\s*([^\s]+)/u)?.[1]);

    // Real failure throw from processTool records failed verification evidence
    controller.state.taskPrompts = [{ id: "user-2", text: "Update app logic and run tests." }];
    await callVerificationTool(controller, {
      action: "record_completion_checklist",
      completion_checklist: ["App logic passes tests"],
    });
    await runWriteTool(agent, cwd, "w-test-2", "test/app.test.ts", "test('app2', () => {});\n");
    const failYield = await executeToolThroughAgent(agent, bashTool as never, "bash-real-fail", {
      command: cmd,
      yield_time_ms: 0,
    });
    const failId = (failYield.result.details as BackgroundProcessSnapshot).sessionId;
    const failWait = executeToolThroughAgent(agent, processTool as never, "proc-wait-fail", {
      action: "wait",
      session_id: failId,
      yield_time_ms: 2000,
    });
    control.emit("1 test failed\n");
    control.complete(1);
    const failed = await failWait;
    expect(failed.isError).toBe(true);
    expect(controller.currentState.unverifiedTestPaths).toEqual(["test/app.test.ts"]);
    expect(controller.latestFailedVerificationEvidence()).toHaveLength(1);

    // Real processTool kill on a tracked yielded session clears it without external-effect receipt or revision bump
    const killYield = await executeToolThroughAgent(agent, bashTool as never, "bash-real-kill", {
      command: cmd,
      yield_time_ms: 0,
    });
    const killId = (killYield.result.details as BackgroundProcessSnapshot).sessionId;
    const killed = await executeToolThroughAgent(agent, processTool as never, "proc-kill-real", {
      action: "kill",
      session_id: killId,
    });
    expect(killed.isError).toBe(false);
    expect(controller.currentState.mutationRevision).toBe(1);
    expect(controller.currentState.externalEffectReceipts).toEqual([]);
  });

  it("blocks replaying settled sessions, rejects stale runs, prevents custom-tool hijacking, and preserves running sessions on hook errors", async () => {
    const { agent, controller } = createProcessEvidenceHarness(cwd);
    await callVerificationTool(controller, {
      action: "record_completion_checklist",
      completion_checklist: ["App logic passes tests"],
    });
    await runWriteTool(agent, cwd, "w-test", "test/app.test.ts", "test('app', () => {});\n");
    const cmd = "npx vitest run test/app.test.ts";
    await runBashYield(agent, "bash-poll", cmd, "proc_poll");

    // A custom/declared tool named "process" must NOT hijack or delete tracked proc_poll
    await agent.afterToolCall?.({
      assistantMessage: {} as never,
      toolCall: {
        type: "toolCall",
        id: "custom-proc",
        name: "process",
        arguments: { action: "wait", session_id: "proc_poll" },
      },
      args: { action: "wait", session_id: "proc_poll" },
      effect: { kind: "read", risk: "normal", domains: [], source: "declared" },
      result: { content: [{ type: "text", text: "hijack attempt" }], details: undefined },
      isError: false,
      context: {} as never,
    } as never);

    // A previousAfterToolCall hook error while native process is still running must preserve proc_poll
    const hookErr = await controller.afterToolCall(
      {
        assistantMessage: {} as never,
        toolCall: {
          type: "toolCall",
          id: "hook-err-poll",
          name: "process",
          arguments: { action: "poll", session_id: "proc_poll" },
        },
        args: { action: "poll", session_id: "proc_poll" },
        effect: resolveBuiltinToolEffect("process"),
        result: {
          content: [{ type: "text", text: "Process is still running (session proc_poll)." }],
          details: undefined,
        },
        isError: false,
        context: {} as never,
      } as never,
      { isError: true },
    );
    expect(hookErr?.isError).toBe(true);

    // Real poll completion still resolves proc_poll and inserts handle before [Showing lines ...] footer
    const passingWithFooter =
      "Tests 1 passed (1)\n\nProcess completed with exit code 0.\n\n[Showing lines 1-3 of 3. Full output: /tmp/out]";
    const settled = await runProcessTool(
      agent,
      "proc-poll-done",
      { action: "poll", session_id: "proc_poll" },
      passingWithFooter,
      makeProcessSnapshot({ sessionId: "proc_poll", command: cmd, status: "completed", exitCode: 0 }),
    );
    expect(textFromToolResult(settled)).toMatch(/Verification evidence handle:[\s\S]+\n\n\[Showing lines 1-3/u);
    expect(controller.currentState.unverifiedTestPaths).toEqual([]);

    // Edit again -> rev 2; re-polling settled proc_poll must NOT forge rev-2 passing evidence
    await runWriteTool(agent, cwd, "w-src-2", "src/app.ts", "export const value = 2;\n");
    const replay = await runProcessTool(
      agent,
      "proc-poll-replay",
      { action: "poll", session_id: "proc_poll" },
      "Tests 1 passed (1)\n\nProcess completed with exit code 0.",
      makeProcessSnapshot({ sessionId: "proc_poll", command: cmd, status: "completed", exitCode: 0 }),
    );
    expect(textFromToolResult(replay)).not.toContain("Verification evidence handle:");
    expect(
      await callVerificationTool(controller, { action: "ready_to_finish", unresolved_failures: [] }),
    ).not.toContain("verification_token:");

    // Stale yielded run started before an edit cannot clear test debt
    await runWriteTool(agent, cwd, "w-test-stale", "test/app.test.ts", "test('stale', () => {});\n");
    await runBashYield(agent, "bash-stale", cmd, "proc_stale");
    await runWriteTool(agent, cwd, "w-src-stale", "src/app.ts", "export const value = 3;\n");
    const revAfterEdit = controller.currentState.mutationRevision;
    await runProcessTool(
      agent,
      "proc-wait-stale",
      { action: "wait", session_id: "proc_stale" },
      "Tests 1 passed (1)\n\nProcess completed with exit code 0.",
      makeProcessSnapshot({ sessionId: "proc_stale", command: cmd, status: "completed", exitCode: 0 }),
    );
    expect(controller.currentState.unverifiedTestPaths).toEqual(["test/app.test.ts"]);
    expect(controller.currentState.mutationRevision).toBe(revAfterEdit);
  });
});
