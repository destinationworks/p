import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Agent } from "@dst0/p-agent-core";
import { afterEach, describe, expect, it } from "vitest";
import { SessionManager } from "../src/core/session-manager.ts";
import { captureWorkspaceFingerprint } from "../src/core/workspace-fingerprint.ts";
import { createRequirementAuditHarness } from "./task-requirement-audit-test-harness.ts";

const workspaces: string[] = [];

afterEach(async () => {
  await Promise.all(workspaces.splice(0).map((workspace) => rm(workspace, { recursive: true, force: true })));
});

async function initUnignoredPythonRepo(prefix: string): Promise<string> {
  const cwd = await mkdtemp(join(tmpdir(), prefix));
  workspaces.push(cwd);
  await mkdir(join(cwd, "src"), { recursive: true });
  await mkdir(join(cwd, "tests"), { recursive: true });
  await writeFile(join(cwd, "src/__init__.py"), "");
  await writeFile(join(cwd, "src/circle.py"), "def area(r):\n    return 3.14 * r * r\n");
  await writeFile(join(cwd, "tests/__init__.py"), "");
  execFileSync("git", ["init", "-q"], { cwd });
  execFileSync("git", ["config", "gc.auto", "0"], { cwd });
  execFileSync("git", ["config", "maintenance.auto", "false"], { cwd });
  execFileSync("git", ["add", "src/__init__.py", "src/circle.py", "tests/__init__.py"], { cwd });
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=t@e.invalid", "commit", "-qm", "init"], { cwd });
  return cwd;
}

async function runTool(
  agent: Agent,
  id: string,
  name: string,
  args: Record<string, unknown>,
  execute: () => Promise<{ isError?: boolean; text: string }>,
): Promise<string> {
  const toolCall = { type: "toolCall" as const, id, name, arguments: args };
  const before = await agent.beforeToolCall?.({ assistantMessage: {} as never, toolCall, args, context: {} as never });
  expect(before?.block).not.toBe(true);
  const outcome = await execute();
  const result = await agent.afterToolCall?.({
    assistantMessage: {} as never,
    toolCall,
    args,
    result: { content: [{ type: "text", text: outcome.text }], details: undefined },
    isError: outcome.isError ?? false,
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

describe("Workspace fingerprint Python cache exclusion without .gitignore", () => {
  it("ignores root and nested Python cache directories while still detecting real Python file edits", async () => {
    const cwd = await initUnignoredPythonRepo("p-fp-python-cache-");
    const baseline = await captureWorkspaceFingerprint(cwd);
    expect(baseline).toBeDefined();

    await mkdir(join(cwd, "__pycache__"), { recursive: true });
    await mkdir(join(cwd, "src/__pycache__"), { recursive: true });
    await mkdir(join(cwd, ".pytest_cache/v/cache"), { recursive: true });
    await mkdir(join(cwd, "tests/.pytest_cache"), { recursive: true });
    await mkdir(join(cwd, ".mypy_cache/3.12"), { recursive: true });
    await mkdir(join(cwd, "pkg/.mypy_cache/3.12"), { recursive: true });
    await mkdir(join(cwd, ".ruff_cache"), { recursive: true });
    await mkdir(join(cwd, "pkg/.ruff_cache"), { recursive: true });
    await writeFile(join(cwd, "__pycache__/foo.cpython-312.pyc"), "bytecode");
    await writeFile(join(cwd, "src/__pycache__/circle.cpython-312.pyc"), "bytecode");
    await writeFile(join(cwd, ".pytest_cache/v/cache/nodeids"), "[]");
    await writeFile(join(cwd, "tests/.pytest_cache/README.md"), "cache");
    await writeFile(join(cwd, ".mypy_cache/3.12/circle.meta.json"), "{}");
    await writeFile(join(cwd, "pkg/.mypy_cache/3.12/mod.meta.json"), "{}");
    await writeFile(join(cwd, ".ruff_cache/CACHEDIR.TAG"), "Signature");
    await writeFile(join(cwd, "pkg/.ruff_cache/CACHEDIR.TAG"), "Signature");

    const afterCaches = await captureWorkspaceFingerprint(cwd);
    expect(afterCaches).toBe(baseline);

    await writeFile(join(cwd, "session.jsonl"), '{"type":"event"}\n');
    expect(await captureWorkspaceFingerprint(cwd, [join(cwd, "session.jsonl")])).toBe(baseline);
    await rm(join(cwd, "session.jsonl"));

    await writeFile(join(cwd, "src/circle.py"), "def area(r):\n    return 3.14159 * r * r\n");
    const afterTrackedEdit = await captureWorkspaceFingerprint(cwd);
    expect(afterTrackedEdit).toBeDefined();
    expect(afterTrackedEdit).not.toBe(baseline);

    await mkdir(join(cwd, "tests/my__pycache__"), { recursive: true });
    await writeFile(join(cwd, "tests/my__pycache__/test_real.py"), "import unittest\n");
    const afterLookalikeDir = await captureWorkspaceFingerprint(cwd);
    expect(afterLookalikeDir).toBeDefined();
    expect(afterLookalikeDir).not.toBe(afterTrackedEdit);

    await mkdir(join(cwd, "tests/__pycache__2"), { recursive: true });
    await writeFile(join(cwd, "tests/__pycache__2/test_real.py"), "import unittest\n");
    const afterSuffixLookalike = await captureWorkspaceFingerprint(cwd);
    expect(afterSuffixLookalike).toBeDefined();
    expect(afterSuffixLookalike).not.toBe(afterLookalikeDir);

    await writeFile(join(cwd, "tests/__pycache__"), "not-a-directory\n");
    const afterRegularFile = await captureWorkspaceFingerprint(cwd);
    expect(afterRegularFile).toBeDefined();
    expect(afterRegularFile).not.toBe(afterSuffixLookalike);
  });

  it("verifies a real python3 -m unittest bash run through TaskVerificationController without .gitignore", async () => {
    const cwd = await initUnignoredPythonRepo("p-fp-unittest-real-");
    const testSource = [
      "import unittest",
      "from src.circle import area",
      "",
      "class TestCircle(unittest.TestCase):",
      "    def test_area(self):",
      "        self.assertAlmostEqual(area(2), 12.56)",
      "",
    ].join("\n");

    const harness = createRequirementAuditHarness(SessionManager.inMemory(cwd));
    await runTool(
      harness.agent,
      "write-test",
      "write",
      { path: "tests/test_circle.py", content: testSource },
      async () => {
        await writeFile(join(cwd, "tests/test_circle.py"), testSource);
        return { text: "wrote tests/test_circle.py" };
      },
    );
    expect(harness.controller.currentState.unverifiedTestPaths).toEqual(["tests/test_circle.py"]);
    const revisionBeforeTest = harness.controller.currentState.mutationRevision;

    const testOutput = await runTool(
      harness.agent,
      "run-real-unittest",
      "bash",
      { command: "python3 -m unittest discover -v" },
      async () => {
        const env = { ...process.env };
        delete env.PYTHONDONTWRITEBYTECODE;
        const proc = spawnSync("python3", ["-m", "unittest", "discover", "-v"], {
          cwd,
          encoding: "utf8",
          env,
        });
        expect(proc.error).toBeUndefined();
        expect(proc.status).toBe(0);
        return { text: `${proc.stdout ?? ""}${proc.stderr ?? ""}` };
      },
    );

    const srcCacheEntries = await readdir(join(cwd, "src/__pycache__"));
    const testCacheEntries = await readdir(join(cwd, "tests/__pycache__"));
    expect(srcCacheEntries.some((entry) => entry.endsWith(".pyc"))).toBe(true);
    expect(testCacheEntries.some((entry) => entry.endsWith(".pyc"))).toBe(true);

    expect(testOutput).toContain("Verified the pending test-authoring batch: tests/test_circle.py");
    expect(harness.controller.currentState.unverifiedTestPaths).toEqual([]);
    expect(harness.controller.currentState.mutationRevision).toBe(revisionBeforeTest);
    expect(harness.controller.currentState.taskOwnedPaths).toEqual(["tests/test_circle.py"]);
  });
});
