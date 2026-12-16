import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent, createFinishWorkTool, resolveToolEffect } from "@dst0/p-agent-core";
import { expect } from "vitest";
import { SessionManager } from "../src/core/session-manager.ts";
import { createTaskVerificationController, type TaskVerificationController } from "../src/core/task-verification.ts";
import { BackgroundProcessManager, type BackgroundProcessSnapshot } from "../src/core/tools/background-process.ts";
import { type BashOperations, createBashTool } from "../src/core/tools/bash.ts";
import { createProcessTool } from "../src/core/tools/process.ts";
import { resolveBuiltinToolEffect } from "../src/core/tools/tool-effects.ts";

export const BASH_YIELD_GUIDANCE =
  "Use process action=wait to wake on output/completion, poll to inspect, or kill to interrupt.";

export function initGitWorkspace(): string {
  const cwd = mkdtempSync(join(tmpdir(), "p-process-mutation-"));
  execFileSync("git", ["init", "-q"], { cwd });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd });
  execFileSync("git", ["config", "user.name", "Test"], { cwd });
  execFileSync("git", ["config", "gc.auto", "0"], { cwd });
  mkdirSync(join(cwd, "src"), { recursive: true });
  mkdirSync(join(cwd, "test"), { recursive: true });
  writeFileSync(join(cwd, "tsconfig.json"), JSON.stringify({ compilerOptions: { strict: true, noEmit: true } }));
  writeFileSync(join(cwd, "src/initial.ts"), "export const initial = true;\n");
  writeFileSync(join(cwd, "test/a.test.ts"), "test('a', () => {});\n");
  execFileSync("git", ["add", "."], { cwd });
  execFileSync("git", ["commit", "-q", "-m", "initial"], { cwd });
  return cwd;
}

export function makeProcessSnapshot(
  overrides: Partial<BackgroundProcessSnapshot> & Pick<BackgroundProcessSnapshot, "sessionId" | "command" | "status">,
): BackgroundProcessSnapshot {
  return { output: "", newOutput: true, revision: 1, startedAt: 1000, ...overrides };
}

export function textFromToolResult(
  result: { content?: ReadonlyArray<{ type: string; text?: string }> } | undefined,
): string {
  return (result?.content ?? [])
    .filter((part): part is { type: "text"; text: string } => part.type === "text" && typeof part.text === "string")
    .map((part) => part.text)
    .join("\n");
}

export async function callVerificationTool(
  controller: TaskVerificationController,
  params: Record<string, unknown>,
): Promise<string> {
  const result = await controller.toolDefinition.execute(
    "verification-call",
    params as never,
    undefined,
    undefined,
    {} as never,
  );
  return textFromToolResult(result);
}

export function createProcessEvidenceHarness(cwd: string, taskText = "Update app logic and run tests.") {
  const agent = new Agent();
  const controller = createTaskVerificationController(SessionManager.inMemory(cwd), "evidence");
  controller.install(agent);
  controller.state.taskPrompts = [{ id: "user-1", text: taskText }];
  return { agent, controller };
}

export interface ControlledBackgroundRun {
  emit(data: string): void;
  complete(exitCode?: number): void;
}

export function createRealBackgroundTools(cwd: string) {
  const manager = new BackgroundProcessManager();
  let currentEmit: ((data: Buffer) => void) | undefined;
  let currentFinish: ((result: { exitCode: number | null }) => void) | undefined;
  const operations: BashOperations = {
    exec: (_command, _cwd, { onData, signal }) =>
      new Promise((resolve) => {
        currentEmit = onData;
        currentFinish = resolve;
        signal?.addEventListener("abort", () => resolve({ exitCode: null }), { once: true });
      }),
  };
  const bashTool = createBashTool(cwd, { operations, processManager: manager });
  const processTool = createProcessTool({ manager });
  const control: ControlledBackgroundRun = {
    emit(data: string) {
      if (!currentEmit) throw new Error("Background process has not started");
      currentEmit(Buffer.from(data));
    },
    complete(exitCode = 0) {
      if (!currentFinish) throw new Error("Background process has not started");
      currentFinish({ exitCode });
    },
  };
  return { manager, bashTool, processTool, control };
}

export async function executeToolThroughAgent<TArgs extends Record<string, unknown>>(
  agent: Agent,
  tool: {
    name: string;
    effect?: unknown;
    execute: (id: string, args: never) => Promise<{ content: unknown[]; details: unknown }>;
  },
  id: string,
  args: TArgs,
) {
  const toolCall = { type: "toolCall" as const, id, name: tool.name, arguments: args };
  const effect = tool.effect ?? resolveBuiltinToolEffect(tool.name);
  const before = await agent.beforeToolCall?.({
    assistantMessage: {} as never,
    toolCall,
    args,
    effect,
    context: {} as never,
  } as never);
  expect(before?.block).not.toBe(true);
  let result: { content: unknown[]; details: unknown };
  let isError = false;
  try {
    result = await tool.execute(id, args as never);
  } catch (error) {
    isError = true;
    result = { content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }], details: {} };
  }
  const after = await agent.afterToolCall?.({
    assistantMessage: {} as never,
    toolCall,
    args,
    effect,
    result,
    isError,
    context: {} as never,
  } as never);
  return { result, after, isError: after?.isError ?? isError };
}

export async function runWriteTool(
  agent: Agent,
  cwd: string,
  id: string,
  relPath: string,
  content: string,
): Promise<void> {
  const args = { path: relPath, content };
  const toolCall = { type: "toolCall" as const, id, name: "write", arguments: args };
  const effect = resolveBuiltinToolEffect("write");
  const before = await agent.beforeToolCall?.({
    assistantMessage: {} as never,
    toolCall,
    args,
    effect,
    context: {} as never,
  } as never);
  expect(before?.block).not.toBe(true);
  const fullPath = join(cwd, relPath);
  mkdirSync(join(fullPath, ".."), { recursive: true });
  writeFileSync(fullPath, content);
  await agent.afterToolCall?.({
    assistantMessage: {} as never,
    toolCall,
    args,
    effect,
    result: { content: [{ type: "text", text: `wrote ${relPath}` }], details: undefined },
    isError: false,
    context: {} as never,
  } as never);
}

export async function runBashYield(
  agent: Agent,
  id: string,
  command: string,
  sessionId: string,
  mutateBeforeYield?: () => void,
): Promise<string> {
  const args = { command };
  const toolCall = { type: "toolCall" as const, id, name: "bash", arguments: args };
  const effect = resolveBuiltinToolEffect("bash");
  const before = await agent.beforeToolCall?.({
    assistantMessage: {} as never,
    toolCall,
    args,
    effect,
    context: {} as never,
  } as never);
  expect(before?.block).not.toBe(true);
  mutateBeforeYield?.();
  const after = await agent.afterToolCall?.({
    assistantMessage: {} as never,
    toolCall,
    args,
    effect,
    result: {
      content: [
        {
          type: "text",
          text: `(no output yet)\n\nCommand is still running (session ${sessionId}). ${BASH_YIELD_GUIDANCE}`,
        },
      ],
      details: makeProcessSnapshot({ sessionId, command, status: "running" }),
    },
    isError: false,
    context: {} as never,
  } as never);
  return textFromToolResult(after);
}

export async function runProcessTool(
  agent: Agent,
  id: string,
  args: { action: "wait" | "poll" | "kill"; session_id: string },
  resultText: string,
  details: unknown,
  isError = false,
) {
  const toolCall = { type: "toolCall" as const, id, name: "process", arguments: args };
  const effect = resolveBuiltinToolEffect("process");
  const before = await agent.beforeToolCall?.({
    assistantMessage: {} as never,
    toolCall,
    args,
    effect,
    context: {} as never,
  } as never);
  expect(before?.block).not.toBe(true);
  return agent.afterToolCall?.({
    assistantMessage: {} as never,
    toolCall,
    args,
    effect,
    result: { content: [{ type: "text", text: resultText }], details },
    isError,
    context: {} as never,
  } as never);
}

export async function runFinishWorkSuccess(agent: Agent, token: string | undefined): Promise<void> {
  const args = { status: "success", verification_token: token };
  const toolCall = { type: "toolCall" as const, id: "finish-1", name: "finish_work", arguments: args };
  const effect = resolveToolEffect(createFinishWorkTool().effect);
  const before = await agent.beforeToolCall?.({
    assistantMessage: {} as never,
    toolCall,
    args,
    effect,
    context: {} as never,
  } as never);
  expect(before?.block).not.toBe(true);
  await agent.afterToolCall?.({
    assistantMessage: {} as never,
    toolCall,
    args,
    effect,
    result: { content: [{ type: "text", text: "finished" }], details: {} },
    isError: false,
    context: {} as never,
  } as never);
}
