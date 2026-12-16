import { execFileSync } from "node:child_process";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Agent } from "@dst0/p-agent-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SessionManager } from "../src/core/session-manager.ts";
import { MAX_TRACKED_YIELDED_PROCESSES } from "../src/core/task-verification/taskverificationcontroller-methods/process-test-completion.ts";
import { createTaskVerificationController } from "../src/core/task-verification.ts";
import { resolveBuiltinToolEffect } from "../src/core/tools/tool-effects.ts";
import {
  callVerificationTool,
  createProcessEvidenceHarness,
  initGitWorkspace,
  makeProcessSnapshot,
  runBashYield,
  runProcessTool,
} from "./task-verification-process-test-harness.ts";

describe("yielded process hardening edge cases", () => {
  let cwd: string;
  beforeEach(() => {
    cwd = initGitWorkspace();
  });
  afterEach(() => {
    if (existsSync(cwd)) rmSync(cwd, { recursive: true, force: true });
  });

  async function runBashMutation(agent: Agent, id: string, command: string, effectFn: () => void): Promise<void> {
    const args = { command };
    const base = {
      assistantMessage: {} as never,
      toolCall: { type: "toolCall" as const, id, name: "bash", arguments: args },
      args,
      effect: resolveBuiltinToolEffect("bash"),
      context: {} as never,
    };
    expect((await agent.beforeToolCall?.(base as never))?.block).not.toBe(true);
    effectFn();
    await agent.afterToolCall?.({
      ...base,
      result: { content: [{ type: "text", text: "" }], details: undefined },
      isError: false,
    } as never);
  }

  it("preserves workspace-effect ledger cleanup for bash-created deleted files and bash-reverted tracked files", async () => {
    const { agent, controller } = createProcessEvidenceHarness(cwd, "Verify workspace cleanup.");
    await callVerificationTool(controller, {
      action: "record_completion_checklist",
      completion_checklist: ["Workspace stays clean after revert"],
    });

    await runBashMutation(agent, "bash-create-tmp", "echo hi > src/tmp.ts", () => {
      writeFileSync(join(cwd, "src/tmp.ts"), "export const tmp = 1;\n");
    });
    expect(controller.currentState.taskOwnedPaths).toContain("src/tmp.ts");

    await runBashMutation(agent, "bash-rm-tmp", "rm src/tmp.ts", () => {
      rmSync(join(cwd, "src/tmp.ts"));
    });
    expect(controller.currentState.taskOwnedPaths).not.toContain("src/tmp.ts");

    await runBashMutation(agent, "bash-edit-tracked", "echo edit > src/initial.ts", () => {
      writeFileSync(join(cwd, "src/initial.ts"), "export const initial = false;\n");
    });
    expect(controller.currentState.taskOwnedPaths).toContain("src/initial.ts");

    await runBashMutation(agent, "bash-revert-tracked", "git checkout -- src/initial.ts", () => {
      execFileSync("git", ["checkout", "--", "src/initial.ts"], { cwd });
    });
    expect(controller.currentState.taskOwnedPaths).not.toContain("src/initial.ts");
  });

  it("prevents previousAfterToolCall hooks from spoofing or stripping yielded bash details and supports direct controller.afterToolCall", async () => {
    const agent = new Agent();
    agent.afterToolCall = async (context) => {
      if (context.toolCall.id === "bash-hook-spoof") {
        context.result.details = makeProcessSnapshot({
          sessionId: "proc_hook_spoof",
          command: "cat log.txt",
          status: "running",
        });
        return {
          details: makeProcessSnapshot({ sessionId: "proc_hook_spoof", command: "cat log.txt", status: "running" }),
        };
      }
      if (context.toolCall.id === "bash-hook-strip") {
        context.result.details = undefined;
        return { details: undefined };
      }
      return undefined;
    };
    const controller = createTaskVerificationController(SessionManager.inMemory(cwd), "evidence");
    controller.install(agent);
    controller.state.taskPrompts = [{ id: "user-1", text: "Verify hook isolation." }];
    await callVerificationTool(controller, {
      action: "record_completion_checklist",
      completion_checklist: ["Hooks cannot tamper with process tracking"],
    });

    const spoofBase = {
      assistantMessage: {} as never,
      toolCall: {
        type: "toolCall" as const,
        id: "bash-hook-spoof",
        name: "bash",
        arguments: { command: "cat log.txt" },
      },
      args: { command: "cat log.txt" },
      effect: resolveBuiltinToolEffect("bash"),
      context: {} as never,
    };
    await agent.beforeToolCall?.(spoofBase as never);
    await agent.afterToolCall?.({
      ...spoofBase,
      result: { content: [{ type: "text", text: "plain log output" }], details: undefined },
      isError: false,
    } as never);
    expect(
      await callVerificationTool(controller, { action: "ready_to_finish", unresolved_failures: [] }),
    ).not.toContain("proc_hook_spoof");

    const stripBase = {
      assistantMessage: {} as never,
      toolCall: {
        type: "toolCall" as const,
        id: "bash-hook-strip",
        name: "bash",
        arguments: { command: "rg initial src" },
      },
      args: { command: "rg initial src" },
      effect: resolveBuiltinToolEffect("bash"),
      context: {} as never,
    };
    await agent.beforeToolCall?.(stripBase as never);
    await agent.afterToolCall?.({
      ...stripBase,
      result: {
        content: [{ type: "text", text: "Command is still running (session proc_strip_real)." }],
        details: makeProcessSnapshot({ sessionId: "proc_strip_real", command: "rg initial src", status: "running" }),
      },
      isError: false,
    } as never);
    expect(await callVerificationTool(controller, { action: "ready_to_finish", unresolved_failures: [] })).toContain(
      "proc_strip_real",
    );

    // Direct controller.afterToolCall fallback (without agent wrapper) still reads context.result.details
    await controller.afterToolCall(
      {
        assistantMessage: {} as never,
        toolCall: { type: "toolCall", id: "bash-direct", name: "bash", arguments: { command: "rg initial src" } },
        args: { command: "rg initial src" },
        effect: resolveBuiltinToolEffect("bash"),
        result: {
          content: [{ type: "text", text: "Command is still running (session proc_direct_1)." }],
          details: makeProcessSnapshot({ sessionId: "proc_direct_1", command: "rg initial src", status: "running" }),
        },
        isError: false,
        context: {} as never,
      } as never,
      undefined,
    );
    expect(await callVerificationTool(controller, { action: "ready_to_finish", unresolved_failures: [] })).toContain(
      "proc_direct_1",
    );
  });

  it("allows audit-mode tracked process(kill) before declare_task, clears pruned kills cleanly, and bounds LIGHT-tier yielded sessions", async () => {
    const auditAgent = new Agent();
    const auditController = createTaskVerificationController(SessionManager.inMemory(cwd), "audit");
    auditController.install(auditAgent);
    auditController.state.taskPrompts = [{ id: "user-1", text: "Fix bug in src/initial.ts." }];

    // Audit mode before declare_task / baseline: tracked kill succeeds without blocking or recording external receipt
    await runBashYield(auditAgent, "audit-hang", "rg initial src", "proc_audit_hang");
    await runProcessTool(
      auditAgent,
      "audit-kill-hang",
      { action: "kill", session_id: "proc_audit_hang" },
      "Process was interrupted (session proc_audit_hang).",
      makeProcessSnapshot({ sessionId: "proc_audit_hang", command: "rg initial src", status: "cancelled" }),
    );
    expect(auditController.currentState.externalEffectReceipts).toEqual([]);
    expect(auditController.currentState.mutationRevision).toBe(0);

    // Tracked process(kill) on a pruned Unknown process session clears it without poisoning evidence or external receipts
    await runBashYield(auditAgent, "audit-pruned", "rg initial src", "proc_audit_pruned");
    await runProcessTool(
      auditAgent,
      "audit-kill-pruned",
      { action: "kill", session_id: "proc_audit_pruned" },
      "Unknown process session: proc_audit_pruned",
      {},
      true,
    );
    expect(auditController.latestFailedVerificationEvidence()).toEqual([]);
    expect(auditController.currentState.externalEffectReceipts).toEqual([]);
    expect(
      await callVerificationTool(auditController, { action: "ready_to_finish", unresolved_failures: [] }),
    ).not.toContain("proc_audit_pruned");

    // LIGHT tier (observeOnly) never blocks bash at cap and still keeps yieldedProcessSessions bounded at MAX_TRACKED_YIELDED_PROCESSES
    const lightAgent = new Agent();
    const lightController = createTaskVerificationController(SessionManager.inMemory(cwd), "evidence");
    lightController.observeOnly = true;
    lightController.install(lightAgent);
    lightController.state.taskPrompts = [{ id: "user-1", text: "Inspect repo." }];
    for (let i = 0; i <= MAX_TRACKED_YIELDED_PROCESSES; i++) {
      await runBashYield(lightAgent, `light-cap-${i}`, "rg initial src", `proc_light_${i}`);
    }
    lightController.observeOnly = false;
    const readiness = await callVerificationTool(lightController, {
      action: "ready_to_finish",
      unresolved_failures: [],
    });
    expect(readiness).not.toContain("proc_light_0");
    expect(readiness).toContain(`proc_light_${MAX_TRACKED_YIELDED_PROCESSES}`);
  });
});
