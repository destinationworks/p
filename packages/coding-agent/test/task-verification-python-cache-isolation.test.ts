import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Agent } from "@dst0/p-agent-core";
import { afterEach, describe, expect, it } from "vitest";
import { SessionManager } from "../src/core/session-manager.ts";
import {
  captureTestWorkspaceSnapshot,
  changedTestPaths,
} from "../src/core/task-verification/taskverificationcontroller-methods/test-workspace-snapshot.ts";
import { createRequirementAuditHarness } from "./task-requirement-audit-test-harness.ts";

const workspaces: string[] = [];

afterEach(async () => {
  await Promise.all(workspaces.splice(0).map((workspace) => rm(workspace, { recursive: true, force: true })));
});

async function runTool(
  agent: Agent,
  id: string,
  name: string,
  args: Record<string, unknown>,
  text: string,
  duringTool?: () => Promise<void>,
): Promise<string> {
  const toolCall = { type: "toolCall" as const, id, name, arguments: args };
  const before = await agent.beforeToolCall?.({ assistantMessage: {} as never, toolCall, args, context: {} as never });
  expect(before?.block).not.toBe(true);
  if (duringTool) await duringTool();
  const result = await agent.afterToolCall?.({
    assistantMessage: {} as never,
    toolCall,
    args,
    result: { content: [{ type: "text", text }], details: undefined },
    isError: false,
    context: {} as never,
  });
  return (
    result?.content
      ?.filter((part): part is Extract<NonNullable<typeof result.content>[number], { type: "text" }> => {
        return part.type === "text";
      })
      .map((part) => part.text)
      .join("\n") ?? ""
  );
}

describe("Python unittest end-to-end verification without Python cache contamination", () => {
  it("clears test debt and preserves mutationRevision when unittest writes gitignored Python caches", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "p-unittest-e2e-"));
    workspaces.push(cwd);
    await mkdir(join(cwd, "src"), { recursive: true });
    await mkdir(join(cwd, "tests"), { recursive: true });
    await writeFile(join(cwd, "src/circle.py"), "def area(r):\n    return 3.14 * r * r\n");
    await writeFile(join(cwd, ".gitignore"), "__pycache__/\n.pytest_cache/\n.mypy_cache/\n.ruff_cache/\n");
    execFileSync("git", ["init", "-q"], { cwd });
    execFileSync("git", ["config", "gc.auto", "0"], { cwd });
    execFileSync("git", ["config", "maintenance.auto", "false"], { cwd });
    execFileSync("git", ["add", "src/circle.py", ".gitignore"], { cwd });
    execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=t@e.invalid", "commit", "-qm", "init"], { cwd });

    const harness = createRequirementAuditHarness(SessionManager.inMemory(cwd));
    await runTool(
      harness.agent,
      "write-test",
      "write",
      { path: "tests/test_circle.py", content: "import unittest\n" },
      "wrote tests/test_circle.py",
      async () => {
        await writeFile(join(cwd, "tests/test_circle.py"), "import unittest\n");
      },
    );
    expect(harness.controller.currentState.unverifiedTestPaths).toEqual(["tests/test_circle.py"]);
    const revisionBeforeTest = harness.controller.currentState.mutationRevision;

    const discoverOutput = await runTool(
      harness.agent,
      "run-unittest-discover",
      "bash",
      { command: "python3 -m unittest discover -v" },
      "test_area (tests.test_circle.TestCircle) ... ok\n\n----------------------------------------------------------------------\nRan 1 test in 0.001s\n\nOK\n",
      async () => {
        await mkdir(join(cwd, "src/__pycache__"), { recursive: true });
        await mkdir(join(cwd, "tests/__pycache__"), { recursive: true });
        await mkdir(join(cwd, ".pytest_cache/v/cache"), { recursive: true });
        await mkdir(join(cwd, ".mypy_cache/3.12"), { recursive: true });
        await mkdir(join(cwd, ".ruff_cache"), { recursive: true });
        await writeFile(join(cwd, "src/__pycache__/circle.cpython-312.pyc"), "bytecode");
        await writeFile(join(cwd, "tests/__pycache__/test_circle.cpython-312.pyc"), "bytecode");
        await writeFile(join(cwd, ".pytest_cache/v/cache/nodeids"), "[]");
        await writeFile(join(cwd, ".mypy_cache/3.12/circle.meta.json"), "{}");
        await writeFile(join(cwd, ".ruff_cache/CACHEDIR.TAG"), "Signature");
      },
    );

    expect(discoverOutput).toContain("Verified the pending test-authoring batch: tests/test_circle.py");
    expect(harness.controller.currentState.unverifiedTestPaths).toEqual([]);
    expect(harness.controller.currentState.mutationRevision).toBe(revisionBeforeTest);
    expect(harness.controller.currentState.taskOwnedPaths).toEqual(["tests/test_circle.py"]);

    await runTool(
      harness.agent,
      "rewrite-test",
      "write",
      { path: "tests/test_circle.py", content: "import unittest\n# updated\n" },
      "wrote tests/test_circle.py",
      async () => {
        await writeFile(join(cwd, "tests/test_circle.py"), "import unittest\n# updated\n");
      },
    );
    expect(harness.controller.currentState.unverifiedTestPaths).toEqual(["tests/test_circle.py"]);
    const dottedOutput = await runTool(
      harness.agent,
      "run-unittest-dotted",
      "bash",
      { command: "python3 -m unittest tests.test_circle" },
      "Ran 1 test in 0.001s\n\nOK\n",
    );
    expect(dottedOutput).toContain("Verified the pending test-authoring batch: tests/test_circle.py");
    expect(harness.controller.currentState.unverifiedTestPaths).toEqual([]);
  });

  it("ignores Python cache writes in non-git workspaces without bumping mutationRevision", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "p-unittest-nongit-"));
    workspaces.push(cwd);
    await mkdir(join(cwd, "src"), { recursive: true });
    await mkdir(join(cwd, "tests"), { recursive: true });
    await writeFile(join(cwd, "src/circle.py"), "def area(r):\n    return 3.14 * r * r\n");

    const harness = createRequirementAuditHarness(SessionManager.inMemory(cwd));
    await runTool(
      harness.agent,
      "write-test",
      "write",
      { path: "tests/test_circle.py", content: "import unittest\n" },
      "wrote tests/test_circle.py",
      async () => {
        await writeFile(join(cwd, "tests/test_circle.py"), "import unittest\n");
      },
    );
    const revisionBeforeTest = harness.controller.currentState.mutationRevision;

    const discoverOutput = await runTool(
      harness.agent,
      "run-unittest-nongit",
      "bash",
      { command: "python3 -m unittest discover -v" },
      "Ran 1 test in 0.001s\n\nOK\n",
      async () => {
        await mkdir(join(cwd, "src/__pycache__"), { recursive: true });
        await mkdir(join(cwd, "tests/__pycache__"), { recursive: true });
        await writeFile(join(cwd, "src/__pycache__/circle.cpython-312.pyc"), "bytecode");
        await writeFile(join(cwd, "tests/__pycache__/test_circle.cpython-312.pyc"), "bytecode");
      },
    );

    expect(discoverOutput).toContain("Verified the pending test-authoring batch: tests/test_circle.py");
    expect(harness.controller.currentState.unverifiedTestPaths).toEqual([]);
    expect(harness.controller.currentState.mutationRevision).toBe(revisionBeforeTest);
    expect(harness.controller.currentState.taskOwnedPaths).toEqual(["tests/test_circle.py"]);
  });

  it("excludes untracked Python caches under tests/ from test workspace snapshots even without .gitignore", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "p-unittest-unignored-cache-"));
    workspaces.push(cwd);
    await mkdir(join(cwd, "tests"), { recursive: true });
    await writeFile(join(cwd, "tests/test_circle.py"), "import unittest\n");
    execFileSync("git", ["init", "-q"], { cwd });
    execFileSync("git", ["config", "gc.auto", "0"], { cwd });
    execFileSync("git", ["config", "maintenance.auto", "false"], { cwd });
    execFileSync("git", ["add", "tests/test_circle.py"], { cwd });
    execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=t@e.invalid", "commit", "-qm", "init"], { cwd });

    const before = await captureTestWorkspaceSnapshot(cwd);
    await mkdir(join(cwd, "tests/__pycache__"), { recursive: true });
    await mkdir(join(cwd, "tests/.pytest_cache/v"), { recursive: true });
    await writeFile(join(cwd, "tests/__pycache__/test_circle.cpython-312.pyc"), "bytecode");
    await writeFile(join(cwd, "tests/.pytest_cache/v/nodeids"), "[]");
    const after = await captureTestWorkspaceSnapshot(cwd);

    expect(before).toBeDefined();
    expect(after).toBeDefined();
    expect(changedTestPaths(before!, after!)).toEqual([]);
  });

  it("clears only matching tests/ debt when running scoped unittest discover -s tests", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "p-unittest-scoped-"));
    workspaces.push(cwd);
    await mkdir(join(cwd, "tests"), { recursive: true });
    await mkdir(join(cwd, "test"), { recursive: true });
    const harness = createRequirementAuditHarness(SessionManager.inMemory(cwd));

    for (const [id, path] of [
      ["write-a", "tests/test_a.py"],
      ["write-b", "test/test_b.py"],
    ] as const) {
      await runTool(harness.agent, id, "write", { path, content: "import unittest\n" }, `wrote ${path}`, async () => {
        await writeFile(join(cwd, path), "import unittest\n");
      });
    }
    expect(harness.controller.currentState.unverifiedTestPaths).toEqual(["tests/test_a.py", "test/test_b.py"]);

    await runTool(
      harness.agent,
      "run-scoped-tests",
      "bash",
      { command: "python3 -m unittest discover -s tests -v" },
      "Ran 1 test in 0.001s\n\nOK\n",
    );
    expect(harness.controller.currentState.unverifiedTestPaths).toEqual(["test/test_b.py"]);
  });
});
