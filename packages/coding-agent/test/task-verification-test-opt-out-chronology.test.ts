import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SessionManager } from "../src/core/session-manager.ts";
import { TEST_OPT_OUT_PATTERN } from "../src/core/task-verification/constants.ts";
import { testsRequested } from "../src/core/task-verification/requirement-checks.ts";
import { testVerificationOptedOut } from "../src/core/task-verification/taskverificationcontroller-methods/test-authoring-gate.ts";
import { createRequirementAuditHarness, sendAuditUserPrompt } from "./task-requirement-audit-test-harness.ts";
import {
  afterEvidenceTool,
  beforeEvidenceTool,
  callEvidenceVerification,
  createEvidenceHarness,
  evidenceToolCall,
} from "./task-verification-evidence-test-harness.ts";

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function createWorkspaceHarness() {
  const cwd = mkdtempSync(join(tmpdir(), "p-opt-out-chronology-"));
  temporaryDirectories.push(cwd);
  return { ...createEvidenceHarness(cwd), cwd };
}

async function sendPrompt(harness: ReturnType<typeof createWorkspaceHarness>, content: string): Promise<void> {
  await harness.emit({ type: "turn_start" });
  await harness.emit({
    type: "message_end",
    message: { role: "user", content, timestamp: Date.now() },
  });
}

describe("task verification test opt-out chronology and pattern boundaries", () => {
  it("enforces test evidence after a later prompt revokes an initial opt-out even when unverifiedTestPaths is empty", async () => {
    const harness = createWorkspaceHarness();
    await sendPrompt(harness, "Do not run the tests. Add test/feature.test.ts.");
    await callEvidenceVerification(harness.controller, {
      action: "record_completion_checklist",
      completion_checklist: ["test/feature.test.ts contains the requested test"],
    });

    const args = { path: "test/feature.test.ts", content: "test('ok', () => {});\n" };
    const call = evidenceToolCall("write", args);
    expect(await beforeEvidenceTool(harness.agent, "write", args, call)).toBeUndefined();
    mkdirSync(join(harness.cwd, "test"), { recursive: true });
    writeFileSync(join(harness.cwd, args.path), args.content);
    await afterEvidenceTool(harness.agent, "write", args, "wrote test", call);
    await afterEvidenceTool(harness.agent, "read", { path: "test/feature.test.ts" }, args.content);
    expect(harness.controller.currentState.unverifiedTestPaths).toEqual([]);

    await sendPrompt(harness, "Actually, run the tests before finishing.");
    await callEvidenceVerification(harness.controller, {
      action: "record_completion_checklist",
      completion_checklist: ["test/feature.test.ts passes before finishing"],
    });
    expect(testVerificationOptedOut(harness.controller)).toBe(false);
    expect(testsRequested(harness.controller.taskText())).toBe(true);

    const blocked = await callEvidenceVerification(harness.controller, {
      action: "ready_to_finish",
      unresolved_failures: [],
    });
    expect(blocked).toContain("explicitly requires tests");

    await afterEvidenceTool(
      harness.agent,
      "bash",
      { command: "node --test test/feature.test.ts" },
      "Tests 1 passed (1)",
    );
    const ready = await callEvidenceVerification(harness.controller, {
      action: "ready_to_finish",
      unresolved_failures: [],
    });
    expect(ready).toContain("verification_token:");
  });

  it.each([
    "Fix src/app.ts. Never finish without tests.",
    "Fix src/app.ts. Do not merge without tests.",
    "Never commit without tests.",
    "Don't push without tests.",
    "Do not release without running tests.",
    "Never deploy without tests.",
    "Do not close the PR without tests.",
    "Never submit without tests.",
    "Never finish, commit, or merge without tests.",
    "Do not skip running the tests.",
    "Do not skip writing tests.",
    "Never skip adding tests.",
    "You should not skip tests.",
    "You should not finish without tests.",
  ])("never treats negated-requirement wording as an opt-out: %s", async (prompt) => {
    const harness = createWorkspaceHarness();
    await sendPrompt(harness, prompt);
    expect(testVerificationOptedOut(harness.controller)).toBe(false);
    expect(testsRequested(prompt)).toBe(true);
    expect(testsRequested(harness.controller.taskText())).toBe(true);
  });

  it.each(["Не завершай без тестов.", "Нельзя коммитить без тестов."])(
    "never treats Russian negated-requirement wording as an opt-out: %s",
    async (prompt) => {
      const harness = createWorkspaceHarness();
      await sendPrompt(harness, prompt);
      expect(testVerificationOptedOut(harness.controller)).toBe(false);
    },
  );

  it.each([
    "Refactor src/foo.ts and update tests/foo.test.ts to avoid test flakiness.",
    "Ensure src/app.ts works without test helpers.",
    "Keep utils clean without test fixtures.",
    "Run the unit tests, avoid tests that hit production.",
    "Run the unit tests, skip tests requiring Docker.",
    "Run the unit tests, skip tests in e2e/.",
    "Run the unit tests and skip tests in e2e/.",
    "Run the unit tests, do not run tests in e2e/.",
    "Run the unit tests. Skip tests in e2e/.",
    "Do not run tests that hit production.",
    "без тестовых хелперов",
  ])("does not false-positive opt-out on normal prose or scoped filters: %s", async (prompt) => {
    const harness = createWorkspaceHarness();
    await sendPrompt(harness, prompt);
    expect(testVerificationOptedOut(harness.controller)).toBe(false);
  });

  it.each([
    "Do not run tests",
    "Skip tests for now",
    "Implement the change without running tests.",
    "Do not run the tests.",
    "Skip test execution for now.",
    "No need to run tests.",
    "Do not run the test.",
    "Do not run the test, just update docs.",
    "Run the unit tests, actually skip tests for now.",
    "не запускай тесты",
    "без тестов",
  ])("preserves genuine opt-out directives: %s", async (prompt) => {
    const harness = createWorkspaceHarness();
    await sendPrompt(harness, prompt);
    expect(TEST_OPT_OUT_PATTERN.test(prompt)).toBe(true);
    expect(testVerificationOptedOut(harness.controller)).toBe(true);
    expect(testsRequested(prompt)).toBe(false);
  });

  it("handles same-sentence comma revocation after an opt-out", () => {
    const prompt = "Do not run tests, actually run the tests.";
    expect(testsRequested(prompt)).toBe(true);
  });

  it("does not allow a model-authored task_summary opt-out to waive the user's explicit test request", async () => {
    const harness = createWorkspaceHarness();
    await sendPrompt(harness, "Implement src/app.ts and run tests.");
    await callEvidenceVerification(harness.controller, {
      action: "declare_task",
      task_kind: "feature",
      task_summary: "Implement src/app.ts. Do not run tests.",
    });
    await callEvidenceVerification(harness.controller, {
      action: "record_completion_checklist",
      completion_checklist: ["src/app.ts exports the requested value"],
    });
    const args = { path: "src/app.ts", content: "export const v = 1;\n" };
    const call = evidenceToolCall("write", args);
    await beforeEvidenceTool(harness.agent, "write", args, call);
    mkdirSync(join(harness.cwd, "src"), { recursive: true });
    writeFileSync(join(harness.cwd, args.path), args.content);
    await afterEvidenceTool(harness.agent, "write", args, "wrote src/app.ts", call);
    await afterEvidenceTool(harness.agent, "read", { path: "src/app.ts" }, args.content);

    expect(testVerificationOptedOut(harness.controller)).toBe(false);
    const blocked = await callEvidenceVerification(harness.controller, {
      action: "ready_to_finish",
      unresolved_failures: [],
    });
    expect(blocked).toContain("explicitly requires tests");
  });

  it("suppresses the unsupported npx node diagnostic when test verification is opted out", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "p-opt-out-npx-node-"));
    temporaryDirectories.push(cwd);
    const harness = createRequirementAuditHarness(SessionManager.inMemory(cwd));

    const writeArgs = { path: "tests/a.test.js", content: "test('a',()=>{});\n" };
    const writeCall = { type: "toolCall" as const, id: "w1", name: "write", arguments: writeArgs };
    await harness.agent.beforeToolCall?.({
      assistantMessage: {} as never,
      toolCall: writeCall,
      args: writeArgs,
      context: {} as never,
    });
    await harness.agent.afterToolCall?.({
      assistantMessage: {} as never,
      toolCall: writeCall,
      args: writeArgs,
      result: { content: [{ type: "text", text: "ok" }], details: undefined },
      isError: false,
      context: {} as never,
    });

    await sendAuditUserPrompt(harness, "Do not run the tests.", 200);
    const bashArgs = { command: "npx node --test tests/a.test.js" };
    const bashCall = { type: "toolCall" as const, id: "npx1", name: "bash", arguments: bashArgs };
    await harness.agent.beforeToolCall?.({
      assistantMessage: {} as never,
      toolCall: bashCall,
      args: bashArgs,
      context: {} as never,
    });
    const result = await harness.agent.afterToolCall?.({
      assistantMessage: {} as never,
      toolCall: bashCall,
      args: bashArgs,
      result: { content: [{ type: "text", text: "1 test passed" }], details: undefined },
      isError: false,
      context: {} as never,
    });
    const output = (result?.content ?? [])
      .filter((part): part is { type: "text"; text: string } => part.type === "text")
      .map((part) => part.text)
      .join("\n");
    expect(output).not.toContain('"npx node"');
  });
});
