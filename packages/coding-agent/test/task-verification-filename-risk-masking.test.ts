import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  hasHighRiskRequirementSemantics,
  isHighRiskText,
  requirementRisk,
} from "../src/core/task-verification/requirement-risk.ts";
import { requirementSourceClauses } from "../src/core/task-verification/requirement-source-clauses.ts";
import {
  afterEvidenceTool,
  beforeEvidenceTool,
  callEvidenceVerification,
  createEvidenceHarness,
  evidenceHandle,
  evidenceToolCall,
} from "./task-verification-evidence-test-harness.ts";

const MODULE_LIST_CRITERION =
  "src/ contains exactly five ESM modules: slugify.js, wrap.js, truncate.js, titlecase.js, wordcount.js, each exporting one well-named function";

describe("task verification code module filename risk masking", () => {
  it.each([
    MODULE_LIST_CRITERION,
    "Create src/truncate.js.",
    "Create src/truncate.js...",
    "Does src/truncate.js? Yes, truncate.js: exports one helper",
    "Export helpers from slugify.js,truncate.js,wrap.js",
    "Add modules `src/truncate.ts`, 'tests/truncate.test.js', and \"./lib/hash.py\"",
    "Implement (src/atomic.js), [src/persist.rs](src/persist.rs), {src/auth.go}, and **src/secret.php**",
    "Verify ../core/rollback.rb, /repo/src/recovery.java, src\\lease.cs, and entry=src/clock.swift",
    "Inspect C:\\repo\\src\\truncate.js, @acme/utils/truncate.js, and packages/@scope/auth.ts",
    "Render |src/truncate.js|, <src/truncate.js>, ~~src/truncate.js~~, and truncate.js—formats strings",
    "Add src/retry.kt, src/tamper.mjs, src/encrypt.cjs, src/integrity.tsx, and src/immutable.jsx",
    "Organize modules under src/truncate/index.js and tests/recovery.spec.ts",
    "Create src/rollback/truncate.js, src/rollback-truncate.js, rollback.truncate.js, and rollback-auth.ts",
    "Create tests/rollback/hash.test.ts and src\\rollback\\truncate.js",
    "Remove state.ts and delete history.js after moving helpers",
    "Run rollback.ts and after rollback.js, update exports",
    "Deep src/truncate.js copy utility and access src/auth.ts control panel",
    "Preserve src/state.ts data formatting helper",
    "Recover with node --test tests/truncate.test.js after editing src/truncate.js",
    "Recover with pytest tests/hash.py after updating src/hash.py",
    "Recover with vitest --run truncate.rb auth.java after updating src/truncate.js",
  ])("does not classify code/test module filenames as high-risk invariants: %s", (text) => {
    expect(hasHighRiskRequirementSemantics(text)).toBe(false);
    expect(isHighRiskText(text)).toBe(false);
  });

  it("masks HIGH_RISK_PATTERN-only module filenames such as migration.ts and daemon.js", () => {
    expect(isHighRiskText("Create src/migration.ts and src/daemon.js")).toBe(false);
    expect(isHighRiskText("Apply migration.sql")).toBe(true);
  });

  it.each([
    "Rejects truncated frames",
    "Rejects truncated payload",
    "Does not truncate log output",
    "Does not truncate stream",
    "src/truncate.js rejects truncated frames",
    "tests/truncate.test.js confirms writer does not truncate log output",
    "src/hash.ts rejects tampered entries",
    "src/atomic.js performs atomic writes and rolls back on failure",
    "src/truncate.js ends with a terminal newline",
    "exact_file_bytes matches output.txt",
    "Update manifest.json fields",
    "Validate recovery.md",
    "Rotate secrets.env",
    "Check truncate.js.bak",
    "auth.go() checks input",
    "hash.c() returns a digest",
    "Fetch token from https://auth.rs/login",
    "Connect to auth.rs:443",
    "Call auth.rs?token=1",
    "Notify mailto:auth.rs",
    "Does not truncate.Go to next step",
    "Does not truncate...go to next",
    "Mutates state.c when invalid",
    "Preserves history.h on failure",
  ])("preserves high-risk detection for real behavior prose, URIs, and non-code paths: %s", (text) => {
    expect(hasHighRiskRequirementSemantics(text)).toBe(true);
  });

  it("masks code filenames in requirementRisk source clauses without weakening real prose clauses", () => {
    const clauses = requirementSourceClauses([
      { id: "prompt", text: "Implement the requested modules." },
      {
        id: "spec-modules",
        kind: "referenced_file",
        path: "MODULES.md",
        text: "Create src/truncate.js and tests/truncate.test.js.",
      },
      {
        id: "spec-behavior",
        kind: "referenced_file",
        path: "BEHAVIOR.md",
        text: "Import rejects truncated frames without partial mutation.",
      },
    ]);
    const moduleClause = clauses.find((clause) => clause.sourcePromptIndex === 2);
    const behaviorClause = clauses.find((clause) => clause.sourcePromptIndex === 3);
    expect(moduleClause).toBeDefined();
    expect(behaviorClause).toBeDefined();

    expect(
      requirementRisk("Create src/truncate.js", MODULE_LIST_CRITERION, [1, 2], [moduleClause!.id], clauses),
    ).toEqual({ highRisk: false, sourcePromptIndexes: [] });

    expect(
      requirementRisk("Create src/truncate.js", "All module exports work", [1, 3], [behaviorClause!.id], clauses),
    ).toEqual({ highRisk: true, sourcePromptIndexes: [3] });
  });

  it("allows ready_to_finish for the five-module checklist containing truncate.js once suite tests pass", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "p-filename-risk-modules-"));
    try {
      const harness = await startChecklistHarness(
        cwd,
        "Create five ESM string utility modules in src/: slugify.js, wrap.js, truncate.js, titlecase.js, wordcount.js.",
        [MODULE_LIST_CRITERION, "tests/truncate.test.js and sibling module tests cover all five exported utilities"],
      );
      await writeModuleFiles(harness, cwd);

      evidenceHandle(
        await afterEvidenceTool(
          harness.agent,
          "bash",
          { command: "node --test tests/slugify.test.js" },
          "Tests 4 passed",
        ),
      );
      evidenceHandle(await afterEvidenceTool(harness.agent, "bash", { command: "npm test" }, "Tests 20 passed"));

      const ready = await callEvidenceVerification(harness.controller, {
        action: "ready_to_finish",
        unresolved_failures: [],
      });
      expect(ready).toContain("verification_token:");
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it.each([
    [
      "rejects truncated payload",
      "src/parser.js rejects truncated payload without retaining partial state",
      'node --test --test-name-pattern "parser rejects truncated payload without retaining partial state" tests/parser.test.js',
    ],
    [
      "does not truncate stream",
      "Stream writer does not truncate stream output on backpressure",
      'node --test --test-name-pattern "stream writer does not truncate stream output on backpressure" tests/stream.test.js',
    ],
    [
      "active rollback invariant",
      "A rollback leaves state unchanged after a failed batch",
      'node --test --test-name-pattern "rollback leaves state unchanged after failed batch" tests/batch.test.js',
    ],
  ])("still requires focused proof for real high-risk criteria: %s", async (_label, criterion, focusedCommand) => {
    const cwd = mkdtempSync(join(tmpdir(), "p-filename-risk-real-invariant-"));
    try {
      const harness = await startChecklistHarness(cwd, `Implement ${criterion}.`, [criterion]);
      await writeSingleModule(harness, cwd, "src/impl.js");

      evidenceHandle(await afterEvidenceTool(harness.agent, "bash", { command: "npm test" }, "Tests 12 passed"));
      const genericFeedback = await callEvidenceVerification(harness.controller, {
        action: "ready_to_finish",
        unresolved_failures: [],
      });
      expect(genericFeedback).toContain("requires a relevant focused passing test");

      evidenceHandle(
        await afterEvidenceTool(
          harness.agent,
          "bash",
          { command: "node --test tests/unrelated.test.js" },
          "Tests 1 passed",
        ),
      );
      const incompleteFeedback = await callEvidenceVerification(harness.controller, {
        action: "ready_to_finish",
        unresolved_failures: [],
      });
      expect(incompleteFeedback).toContain("focused test selectors do not collectively cover the complete invariant");

      evidenceHandle(await afterEvidenceTool(harness.agent, "bash", { command: focusedCommand }, "Tests 1 passed"));
      const ready = await callEvidenceVerification(harness.controller, {
        action: "ready_to_finish",
        unresolved_failures: [],
      });
      expect(ready).toContain("verification_token:");
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("uses semantic high-risk checks in checklist validation for static rollback metadata", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "p-filename-risk-rollback-semantics-"));
    try {
      const harness = await startChecklistHarness(cwd, "Generate handoff.json with static rollback description.", [
        'handoff.json contains "rollback": "restore state on error"',
      ]);
      await writeSingleModule(harness, cwd, "src/handoff.js");
      evidenceHandle(await afterEvidenceTool(harness.agent, "bash", { command: "npm test" }, "Tests 3 passed"));

      const staticReady = await callEvidenceVerification(harness.controller, {
        action: "ready_to_finish",
        unresolved_failures: [],
      });
      expect(staticReady).toContain("verification_token:");
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("does not deadlock domainless runtime-state-only checklist criteria", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "p-filename-risk-domainless-state-"));
    try {
      const harness = await startChecklistHarness(cwd, "Ensure failed updates leave state unchanged.", [
        "Failed update leaves state unchanged",
      ]);
      await writeSingleModule(harness, cwd, "src/update.js");
      evidenceHandle(
        await afterEvidenceTool(
          harness.agent,
          "bash",
          { command: 'node --test --test-name-pattern "failed update leaves state unchanged" tests/update.test.js' },
          "Tests 1 passed",
        ),
      );

      const ready = await callEvidenceVerification(harness.controller, {
        action: "ready_to_finish",
        unresolved_failures: [],
      });
      expect(ready).toContain("verification_token:");
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});

async function startChecklistHarness(cwd: string, prompt: string, checklist: string[]) {
  const harness = createEvidenceHarness(cwd);
  await harness.emit({ type: "turn_start" });
  await harness.emit({ type: "message_end", message: { role: "user", content: prompt, timestamp: 100 } });
  await callEvidenceVerification(harness.controller, {
    action: "record_completion_checklist",
    completion_checklist: checklist,
  });
  return harness;
}

async function writeModuleFiles(harness: ReturnType<typeof createEvidenceHarness>, cwd: string): Promise<void> {
  mkdirSync(join(cwd, "src"), { recursive: true });
  for (const name of ["slugify.js", "wrap.js", "truncate.js", "titlecase.js", "wordcount.js"]) {
    await writeSingleModule(harness, cwd, `src/${name}`);
  }
}

async function writeSingleModule(
  harness: ReturnType<typeof createEvidenceHarness>,
  cwd: string,
  path: string,
): Promise<void> {
  mkdirSync(join(cwd, "src"), { recursive: true });
  const args = { path, content: "export const ok = true;\n" };
  const call = evidenceToolCall("write", args);
  await beforeEvidenceTool(harness.agent, "write", args, call);
  writeFileSync(join(cwd, path), args.content);
  await afterEvidenceTool(harness.agent, "write", args, `wrote ${path}`, call);
}
