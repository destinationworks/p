import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { hasHighRiskDomainSemantics, withoutCodeModulePaths } from "../src/core/task-verification/requirement-risk.ts";
import {
  afterEvidenceTool,
  beforeEvidenceTool,
  callEvidenceVerification,
  createEvidenceHarness,
  evidenceHandle,
  evidenceToolCall,
} from "./task-verification-evidence-test-harness.ts";

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

async function startHarness(prompt: string, checklist: string[]) {
  const cwd = mkdtempSync(join(tmpdir(), "p-high-risk-checklist-mask-"));
  temporaryDirectories.push(cwd);
  const harness = createEvidenceHarness(cwd);
  await harness.emit({ type: "turn_start" });
  await harness.emit({ type: "message_end", message: { role: "user", content: prompt, timestamp: 100 } });
  await callEvidenceVerification(harness.controller, {
    action: "record_completion_checklist",
    completion_checklist: checklist,
  });
  return { ...harness, cwd };
}

async function writeSingleModule(
  harness: ReturnType<typeof createEvidenceHarness>,
  cwd: string,
  path: string,
  content = "export const ok = true;\n",
): Promise<void> {
  mkdirSync(join(cwd, "src"), { recursive: true });
  const args = { path, content };
  const call = evidenceToolCall("write", args);
  await beforeEvidenceTool(harness.agent, "write", args, call);
  writeFileSync(join(cwd, path), content);
  await afterEvidenceTool(harness.agent, "write", args, `wrote ${path}`, call);
}

describe("task verification high-risk checklist masking, rollback phrasing, and opt-out", () => {
  it("exposes domain-masked risk semantics without matching filenames or domainless runtime-state phrasing", () => {
    expect(hasHighRiskDomainSemantics("src/truncate.js preserves state on error")).toBe(false);
    expect(hasHighRiskDomainSemantics("Failed update leaves state unchanged")).toBe(false);
    expect(hasHighRiskDomainSemantics("src/auth.ts validates input and rejects tampered payloads")).toBe(true);
    expect(hasHighRiskDomainSemantics("Failed import rolls back partial writes")).toBe(true);
    expect(withoutCodeModulePaths("src/auth.ts rejects tampered payloads")).not.toContain("auth");
  });

  it("does not deadlock runtime-state criteria whose filename contains a high-risk word like truncate.js", async () => {
    const harness = await startHarness("Ensure src/truncate.js preserves state on error.", [
      "src/truncate.js preserves state on error",
    ]);
    await writeSingleModule(harness, harness.cwd, "src/truncate.js");

    evidenceHandle(
      await afterEvidenceTool(
        harness.agent,
        "bash",
        { command: 'node --test --test-name-pattern "preserves state on error" tests/truncate.test.js' },
        "Tests 1 passed",
      ),
    );
    const ready = await callEvidenceVerification(harness.controller, {
      action: "ready_to_finish",
      unresolved_failures: [],
    });
    expect(ready).toContain("verification_token:");
  });

  it("masks code filenames before selector matching so src/auth.ts does not require a fake auth domain", async () => {
    const harness = await startHarness("Update src/auth.ts to validate input and reject tampered payloads.", [
      "src/auth.ts validates input and rejects tampered payloads",
    ]);
    await writeSingleModule(harness, harness.cwd, "src/auth.ts");

    evidenceHandle(await afterEvidenceTool(harness.agent, "bash", { command: "npm test" }, "Tests 4 passed"));
    const genericBlocked = await callEvidenceVerification(harness.controller, {
      action: "ready_to_finish",
      unresolved_failures: [],
    });
    expect(genericBlocked).toContain("requires a relevant focused passing test");

    evidenceHandle(
      await afterEvidenceTool(
        harness.agent,
        "bash",
        {
          command:
            'node --test --test-name-pattern "validates input and rejects tampered payloads" tests/payload.test.js',
        },
        "Tests 1 passed",
      ),
    );
    const ready = await callEvidenceVerification(harness.controller, {
      action: "ready_to_finish",
      unresolved_failures: [],
    });
    expect(ready).toContain("verification_token:");
  });

  it("does not pollute relevantTerms with the filename placeholder on short criteria", async () => {
    const harness = await startHarness("Update src/auth.ts to reject tampered payloads.", [
      "src/auth.ts rejects tampered payloads",
    ]);
    await writeSingleModule(harness, harness.cwd, "src/auth.ts");

    evidenceHandle(
      await afterEvidenceTool(
        harness.agent,
        "bash",
        { command: 'node --test --test-name-pattern "rejects tampered payloads" tests/payload.test.js' },
        "Tests 1 passed",
      ),
    );
    const ready = await callEvidenceVerification(harness.controller, {
      action: "ready_to_finish",
      unresolved_failures: [],
    });
    expect(ready).toContain("verification_token:");
  });

  it.each([
    ['Config has "rollback": "secret" and rejects tampered payloads', "config rejects tampered payloads"],
    ["Rejects tampered payloads and recovers by running npm test", "rejects tampered payloads"],
  ])(
    "masks static rollback properties and procedural recovery fallbacks in checklist selector matching: %s",
    async (criterion, selector) => {
      const harness = await startHarness(`Implement ${criterion}.`, [criterion]);
      await writeSingleModule(harness, harness.cwd, "src/validator.js");

      evidenceHandle(
        await afterEvidenceTool(
          harness.agent,
          "bash",
          { command: `node --test --test-name-pattern "${selector}" tests/validator.test.js` },
          "Tests 1 passed",
        ),
      );
      const ready = await callEvidenceVerification(harness.controller, {
        action: "ready_to_finish",
        unresolved_failures: [],
      });
      expect(ready).toContain("verification_token:");
    },
  );

  it("requires focused proof for two-word rollback phrasing such as rolls back", async () => {
    const harness = await startHarness("Ensure failed import rolls back partial writes.", [
      "Failed import rolls back partial writes",
    ]);
    await writeSingleModule(harness, harness.cwd, "src/import.js");

    evidenceHandle(await afterEvidenceTool(harness.agent, "bash", { command: "npm test" }, "Tests 5 passed"));
    const genericBlocked = await callEvidenceVerification(harness.controller, {
      action: "ready_to_finish",
      unresolved_failures: [],
    });
    expect(genericBlocked).toContain("requires a relevant focused passing test");

    evidenceHandle(
      await afterEvidenceTool(
        harness.agent,
        "bash",
        { command: 'node --test --test-name-pattern "failed import rolls back partial writes" tests/import.test.js' },
        "Tests 1 passed",
      ),
    );
    const ready = await callEvidenceVerification(harness.controller, {
      action: "ready_to_finish",
      unresolved_failures: [],
    });
    expect(ready).toContain("verification_token:");
  });

  it("waives high-risk focused test requirements when the user explicitly opts out of tests", async () => {
    const harness = await startHarness(
      "Create src/truncate.js with export function truncate(s, max). Do not run tests.",
      ["src/truncate.js exports function truncate(s, max)"],
    );
    const content = "export function truncate(s, max) { return s.slice(0, max); }\n";
    await writeSingleModule(harness, harness.cwd, "src/truncate.js", content);
    await afterEvidenceTool(harness.agent, "read", { path: "src/truncate.js" }, content);

    const ready = await callEvidenceVerification(harness.controller, {
      action: "ready_to_finish",
      unresolved_failures: [],
    });
    expect(ready).toContain("verification_token:");
  });
});
