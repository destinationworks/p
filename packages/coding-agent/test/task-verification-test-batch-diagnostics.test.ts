import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Agent } from "@dst0/p-agent-core";
import { afterEach, describe, expect, it } from "vitest";
import { SessionManager } from "../src/core/session-manager.ts";
import { focusedTestInvocation } from "../src/core/task-verification/taskverificationcontroller-methods/test-command-invocation.ts";
import type { TaskVerificationController } from "../src/core/task-verification.ts";
import { createRequirementAuditHarness } from "./task-requirement-audit-test-harness.ts";

interface TestDebtState {
  unverifiedTestPathOverflow?: boolean;
  unverifiedTestPaths?: string[];
}

const workspaces: string[] = [];

afterEach(async () => {
  await Promise.all(workspaces.splice(0).map((workspace) => rm(workspace, { recursive: true, force: true })));
});

async function callBeforeTool(agent: Agent, id: string, name: string, args: Record<string, unknown>) {
  const toolCall = { type: "toolCall" as const, id, name, arguments: args };
  return agent.beforeToolCall?.({ assistantMessage: {} as never, toolCall, args, context: {} as never });
}

async function runToolWithText(
  agent: Agent,
  id: string,
  name: string,
  args: Record<string, unknown>,
  text: string,
  isError = false,
): Promise<{ block?: boolean; output: string }> {
  const before = await callBeforeTool(agent, id, name, args);
  if (before?.block) return { block: true, output: before.reason ?? "" };
  const toolCall = { type: "toolCall" as const, id, name, arguments: args };
  const result = await agent.afterToolCall?.({
    assistantMessage: {} as never,
    toolCall,
    args,
    result: { content: [{ type: "text", text }], details: undefined },
    isError,
    context: {} as never,
  });
  const output =
    result?.content
      ?.filter((part): part is Extract<NonNullable<typeof result.content>[number], { type: "text" }> => {
        return part.type === "text";
      })
      .map((part) => part.text)
      .join("\n") ?? "";
  return { block: false, output };
}

function pendingPaths(controller: TaskVerificationController): string[] {
  return (controller.currentState as TestDebtState).unverifiedTestPaths ?? [];
}

describe("task verification test-batch clearing diagnostics", () => {
  it("clears the 3-path test batch on ANSI output and emits specific diagnostics for blocked runs", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "p-ansi-batch-gate-"));
    workspaces.push(cwd);
    const harness = createRequirementAuditHarness(SessionManager.inMemory(cwd));

    await runToolWithText(
      harness.agent,
      "w1",
      "write",
      { path: "tests/level.test.js", content: "test('a',()=>{});" },
      "ok",
    );
    await runToolWithText(
      harness.agent,
      "w2",
      "write",
      { path: "tests/physics.test.js", content: "test('b',()=>{});" },
      "ok",
    );
    await runToolWithText(
      harness.agent,
      "w3",
      "write",
      { path: "tests/audio.test.js", content: "test('c',()=>{});" },
      "ok",
    );
    expect(
      (await callBeforeTool(harness.agent, "w4-blocked", "write", { path: "tests/game.test.js", content: "" }))?.block,
    ).toBe(true);

    const unsupported = await runToolWithText(
      harness.agent,
      "run-unsupported",
      "bash",
      {
        command: `cd "${cwd}" && npx vitest run tests/level.test.js tests/physics.test.js tests/audio.test.js --bogus-flag`,
      },
      "Tests 22 passed",
    );
    expect(unsupported.output).toContain("--bogus-flag");
    expect(pendingPaths(harness.controller)).toEqual([
      "tests/level.test.js",
      "tests/physics.test.js",
      "tests/audio.test.js",
    ]);

    const narrowed = await runToolWithText(
      harness.agent,
      "run-narrowed",
      "bash",
      { command: `cd "${cwd}" && npm --workspace app test` },
      "Tests 22 passed",
    );
    expect(narrowed.output).toContain("unresolved or vacuous");

    const unrecognized = await runToolWithText(
      harness.agent,
      "run-unrecognized",
      "bash",
      { command: `cd "${cwd}" && npx vitest run tests/level.test.js tests/physics.test.js tests/audio.test.js` },
      "completed silently",
    );
    expect(unrecognized.output).toContain("no recognized passing test summary");

    const mismatched = await runToolWithText(
      harness.agent,
      "run-mismatch",
      "bash",
      { command: `cd "${cwd}" && npx vitest run tests/other.test.js` },
      "Tests 1 passed",
    );
    expect(mismatched.output).not.toContain("Verified");
    expect(pendingPaths(harness.controller)).toHaveLength(3);

    const partial = await runToolWithText(
      harness.agent,
      "run-partial",
      "bash",
      { command: `cd "${cwd}" && npx vitest run tests/level.test.js --color=always` },
      "\x1b[2m Tests \x1b[22m \x1b[1m\x1b[32m8 passed\x1b[39m\x1b[22m",
    );
    expect(partial.output).toContain("Still unverified: tests/physics.test.js, tests/audio.test.js");

    const coloredRun = await runToolWithText(
      harness.agent,
      "run-ansi",
      "bash",
      { command: `cd "${cwd}" && npx vitest run tests/physics.test.js tests/audio.test.js` },
      "\x1b[2m      Tests \x1b[22m \x1b[1m\x1b[32m14 passed\x1b[39m\x1b[22m\x1b[90m (14)\x1b[39m",
    );
    expect(coloredRun.output).toContain("Verified the pending test-authoring batch");
    expect(pendingPaths(harness.controller)).toEqual([]);

    const colorFalseWrite = await runToolWithText(
      harness.agent,
      "w4-finish",
      "write",
      { path: "tests/game.test.js", content: "test('d',()=>{});" },
      "ok",
    );
    expect(colorFalseWrite.block).toBe(false);
    const colorFlagCmd = `cd "${cwd}" && NO_COLOR=1 npx vitest run tests/game.test.js --color=false`;
    expect(focusedTestInvocation(colorFlagCmd)?.args).toEqual(["tests/game.test.js", "--color=false"]);
    const clearWithColorFalse = await runToolWithText(
      harness.agent,
      "run-color-false",
      "bash",
      { command: colorFlagCmd },
      "Tests 4 passed (4)",
    );
    expect(clearWithColorFalse.output).toContain("Verified the pending test-authoring batch: tests/game.test.js");
    expect(pendingPaths(harness.controller)).toEqual([]);
  });

  it("keeps requiring a broad run when overflow is active even after all named pending paths pass", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "p-ansi-overflow-"));
    workspaces.push(cwd);
    await writeFile(join(cwd, "seed.js"), "export const x = 1;\n");
    execFileSync("git", ["init", "-q"], { cwd });
    execFileSync("git", ["add", "seed.js"], { cwd });
    execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=t@e.invalid", "commit", "-qm", "init"], { cwd });
    const harness = createRequirementAuditHarness(SessionManager.inMemory(cwd));

    const genArgs = { command: "cp seed.js tests/a.test.js" };
    await callBeforeTool(harness.agent, "gen4", "bash", genArgs);
    await mkdir(join(cwd, "tests"));
    for (const file of ["a.test.js", "b.test.js", "c.test.js", "d.test.js"]) {
      await writeFile(join(cwd, "tests", file), "test('x',()=>{});\n");
    }
    await harness.agent.afterToolCall?.({
      assistantMessage: {} as never,
      toolCall: { type: "toolCall" as const, id: "gen4", name: "bash", arguments: genArgs },
      args: genArgs,
      result: { content: [{ type: "text", text: "ok" }], details: undefined },
      isError: false,
      context: {} as never,
    });

    const tracked = pendingPaths(harness.controller);
    expect(tracked).toHaveLength(3);
    expect((harness.controller.currentState as TestDebtState).unverifiedTestPathOverflow).toBe(true);

    const focusedPass = await runToolWithText(
      harness.agent,
      "run-focused-overflow",
      "bash",
      { command: `cd "${cwd}" && npx vitest run ${tracked.join(" ")}` },
      "\x1b[32m8 passed\x1b[39m",
    );
    expect(focusedPass.output).toContain("Run a direct broad test command");
    expect((harness.controller.currentState as TestDebtState).unverifiedTestPathOverflow).toBe(true);

    const unfocusedPass = await runToolWithText(
      harness.agent,
      "run-unfocused-overflow",
      "bash",
      { command: `cd "${cwd}" && npx vitest run tests/other.test.js` },
      "\x1b[32m1 passed\x1b[39m",
    );
    expect(unfocusedPass.output).toContain("overflowed exact tracking");

    const broadPass = await runToolWithText(
      harness.agent,
      "run-broad-overflow",
      "bash",
      { command: `cd "${cwd}" && npm test` },
      "\x1b[32m9 passed\x1b[39m",
    );
    expect(broadPass.output).toContain("Cleared remaining workspace test-authoring debt");
    expect((harness.controller.currentState as TestDebtState).unverifiedTestPathOverflow).toBe(false);
  });
});
