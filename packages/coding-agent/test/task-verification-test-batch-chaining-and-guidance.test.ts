import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Agent, AgentToolResult } from "@dst0/p-agent-core";
import { afterEach, describe, expect, it } from "vitest";
import { SessionManager } from "../src/core/session-manager.ts";
import type { TaskVerificationController } from "../src/core/task-verification.ts";
import {
  createRequirementAuditHarness,
  defineSingleDirectPromptRequirement,
  sendAuditUserPrompt,
} from "./task-requirement-audit-test-harness.ts";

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

describe("task verification chained test diagnostics and guidance formatting", () => {
  it("emits a diagnostic when passing test output is masked by pipes, redirections, or chained statements", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "p-chained-test-diag-"));
    workspaces.push(cwd);
    const harness = createRequirementAuditHarness(SessionManager.inMemory(cwd));

    await runToolWithText(
      harness.agent,
      "w1",
      "write",
      { path: "tests/a.test.js", content: "test('a',()=>{});" },
      "ok",
    );

    for (const [id, command, output] of [
      ["chained-exit", 'npx vitest run tests/a.test.js; echo "EXIT=$?"', "Tests 4 passed (4)"],
      ["piped-tail", "npm test 2>&1 | tail -15", "82 tests passed"],
      ["chained-and", "npm test && echo done", "82 tests passed"],
      ["redirected", "npm test > out.log", "82 tests passed"],
    ] as const) {
      const result = await runToolWithText(harness.agent, id, "bash", { command }, output);
      expect(result.output, command).toContain("chaining shell statements");
      expect(result.output, command).toContain("Rerun the test command directly");
      expect(pendingPaths(harness.controller), command).toEqual(["tests/a.test.js"]);
    }

    const npxNode = await runToolWithText(
      harness.agent,
      "npx-node",
      "bash",
      { command: "npx node --test tests/a.test.js" },
      "1 test passed",
    );
    expect(npxNode.output).toContain('"npx node"');
    expect(npxNode.output).not.toContain("chaining shell statements");

    for (const [id, name, args, output, isError] of [
      ["non-test-pipe", "bash", { command: "cat tests/a.test.js | head" }, "Tests 4 passed (4)", false],
      ["errored-pipe", "bash", { command: "npm test | tail -15" }, "82 tests passed", true],
      ["silent-pipe", "bash", { command: "npm test | tail -15" }, "completed silently", false],
      ["read-tool", "read", { path: "tests/a.test.js" }, "Tests 4 passed (4)", false],
    ] as const) {
      const result = await runToolWithText(harness.agent, id, name, args, output, isError);
      expect(result.output, id).not.toContain("chaining shell statements");
    }

    const directPass = await runToolWithText(
      harness.agent,
      "direct-pass",
      "bash",
      { command: "npx vitest run tests/a.test.js" },
      "Tests 4 passed (4)",
    );
    expect(directPass.output).toContain("Verified the pending test-authoring batch: tests/a.test.js");
    expect(pendingPaths(harness.controller)).toEqual([]);

    const noDebtChained = await runToolWithText(
      harness.agent,
      "no-debt-chained",
      "bash",
      { command: 'npx vitest run; echo "EXIT=$?"' },
      "Tests 4 passed (4)",
    );
    expect(noDebtChained.output).not.toContain("chaining shell statements");
  });

  it("emits the chaining diagnostic on real overflow and suppresses it when opted out", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "p-overflow-chained-diag-"));
    workspaces.push(cwd);
    const harness = createRequirementAuditHarness(SessionManager.inMemory(cwd));

    const genArgs = { command: "node gen.js" };
    await callBeforeTool(harness.agent, "gen4", "bash", genArgs);
    await mkdir(join(cwd, "tests"), { recursive: true });
    for (const file of ["a.test.js", "b.test.js", "c.test.js", "d.test.js"]) {
      await writeFile(join(cwd, "tests", file), "test('x',()=>{});\n");
    }
    await harness.agent.afterToolCall?.({
      assistantMessage: {} as never,
      toolCall: { type: "toolCall", id: "gen4", name: "bash", arguments: genArgs },
      args: genArgs,
      result: { content: [{ type: "text", text: "ok" }], details: undefined },
      isError: false,
      context: {} as never,
    });
    expect((harness.controller.currentState as TestDebtState).unverifiedTestPathOverflow).toBe(true);

    const overflowChained = await runToolWithText(
      harness.agent,
      "overflow-chained",
      "bash",
      { command: 'npx vitest run; echo "EXIT=$?"' },
      "Tests 4 passed (4)",
    );
    expect(overflowChained.output).toContain("chaining shell statements");

    await sendAuditUserPrompt(harness, "Do not run the tests.", 200);
    const optedOutChained = await runToolWithText(
      harness.agent,
      "opted-out-chained",
      "bash",
      { command: 'npx vitest run; echo "EXIT=$?"' },
      "Tests 4 passed (4)",
    );
    expect(optedOutChained.output).not.toContain("chaining shell statements");

    // Also cover unbounded workspace snapshot when opted out (missing directory)
    const missingDir = join(tmpdir(), `p-optout-missing-${Date.now()}`);
    const optOutMissing = createRequirementAuditHarness(SessionManager.inMemory(missingDir));
    await sendAuditUserPrompt(optOutMissing, "Touch generated.test.js. Do not run the tests.", 300);
    await defineSingleDirectPromptRequirement(
      optOutMissing,
      "Touch generated.test.js without running tests",
      "generated.test.js is touched without running tests",
    );
    const missingResult = await runToolWithText(
      optOutMissing.agent,
      "touch-missing",
      "bash",
      { command: "touch generated.test.js" },
      "ok",
    );
    expect(missingResult.block).toBe(false);
    expect(missingResult.output).not.toContain("pathless mutation could not be bounded");
    expect(optOutMissing.controller.currentState.mutationRevision).toBe(1);
    expect((optOutMissing.controller.currentState as TestDebtState).unverifiedTestPathOverflow).not.toBe(true);
  });

  it("prefixes appended test mutation guidance with a newline only when trailing text lacks one", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "p-guidance-newline-"));
    workspaces.push(cwd);
    const harness = createRequirementAuditHarness(SessionManager.inMemory(cwd));

    const writeRaw = async (id: string, path: string, priorContent: AgentToolResult<unknown>["content"]) => {
      const args = { path, content: "test('x',()=>{});\n" };
      await callBeforeTool(harness.agent, id, "write", args);
      return harness.agent.afterToolCall?.({
        assistantMessage: {} as never,
        toolCall: { type: "toolCall", id, name: "write", arguments: args },
        args,
        result: { content: priorContent, details: undefined },
        isError: false,
        context: {} as never,
      });
    };

    const withoutNewline = await writeRaw("w-no-nl", "tests/a.test.py", [
      { type: "text", text: "Successfully wrote 1455 bytes to tests/a.test.py" },
    ]);
    const joinedNoNl = (withoutNewline?.content ?? [])
      .filter((part): part is { type: "text"; text: string } => part.type === "text")
      .map((part) => part.text)
      .join("");
    expect(joinedNoNl).toContain("tests/a.test.py\nUnverified test paths");

    const trailingEmptyAfterText = await writeRaw("w-empty-after-text", "tests/a.test.py", [
      { type: "text", text: "wrote a" },
      { type: "text", text: "" },
    ]);
    const appendedAfterEmpty = trailingEmptyAfterText?.content?.at(-1);
    expect(appendedAfterEmpty?.type === "text" && appendedAfterEmpty.text.startsWith("\n")).toBe(true);

    const withNewline = await writeRaw("w-nl", "tests/b.test.py", [
      { type: "text", text: "Successfully wrote 1455 bytes to tests/b.test.py\n" },
    ]);
    const appendedWithNl = withNewline?.content?.at(-1);
    expect(appendedWithNl?.type === "text" && appendedWithNl.text.startsWith("\n")).toBe(false);

    const trailingImage = await writeRaw("w-image", "tests/b.test.py", [
      { type: "text", text: "Wrote chart" },
      { type: "image", data: "AA==", mimeType: "image/png" },
    ]);
    const appendedAfterImage = trailingImage?.content?.at(-1);
    expect(appendedAfterImage?.type === "text" && appendedAfterImage.text.startsWith("\n")).toBe(false);

    const emptyPrior = await writeRaw("w-empty", "tests/c.test.py", [{ type: "text", text: "" }]);
    const appendedEmpty = emptyPrior?.content?.at(-1);
    expect(appendedEmpty?.type === "text" && appendedEmpty.text.startsWith("\n")).toBe(false);
  });

  it("clears only matching pending python test paths when a test command selects pathGlobs", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "p-glob-test-clearing-"));
    workspaces.push(cwd);
    const harness = createRequirementAuditHarness(SessionManager.inMemory(cwd));
    const write = (id: string, path: string, content = "def test_x(): pass\n") =>
      runToolWithText(harness.agent, id, "write", { path, content }, "ok");
    const run = (id: string, command: string, output: string) =>
      runToolWithText(harness.agent, id, "bash", { command }, output);

    await write("w-unit", "tests/unit/test_a.py");
    await write("w-other", "tests/other/test_b.py");
    expect(pendingPaths(harness.controller)).toEqual(["tests/unit/test_a.py", "tests/other/test_b.py"]);

    // Filtered -k runs and subdirectory cd runs must not clear unrelated or root pathGlobs debt.
    await run("unittest-k", "python3 -m unittest discover -s tests/unit -k test_only_a", "Ran 1 test in 0.001s\n\nOK");
    await run(
      "unittest-cd",
      "cd other_dir && python3 -m unittest discover -s tests/unit -v",
      "Ran 1 test in 0.001s\n\nOK",
    );
    expect(pendingPaths(harness.controller)).toEqual(["tests/unit/test_a.py", "tests/other/test_b.py"]);

    const discoverRun = await run(
      "unittest-unit",
      "python3 -m unittest discover -s tests/unit -v",
      "Ran 1 test in 0.001s\n\nOK",
    );
    expect(discoverRun.output).toContain("Verified test path(s): tests/unit/test_a.py");
    expect(discoverRun.output).toContain("Still unverified: tests/other/test_b.py");
    expect(pendingPaths(harness.controller)).toEqual(["tests/other/test_b.py"]);

    await write("w-circle", "tests/math/test_circle_area.py");
    const globRun = await run("pytest-circle", "pytest tests/**/test_circle*.py", "1 passed in 0.02s");
    expect(globRun.output).toContain("Verified test path(s): tests/math/test_circle_area.py");
    expect(pendingPaths(harness.controller)).toEqual(["tests/other/test_b.py"]);

    await write("w-js", "tests/unit/a.test.ts", "test('a',()=>{});\n");
    await run("node-glob", "node --test 'tests/unit/*.test.ts'", "Tests 1 passed (1)");
    expect(pendingPaths(harness.controller)).toEqual(["tests/other/test_b.py", "tests/unit/a.test.ts"]);
  });
});
