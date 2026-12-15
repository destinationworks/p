import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { TestCommandInvocation } from "../src/core/task-verification/taskverificationcontroller-methods/test-command-invocation.ts";
import { classifyTestEvidence } from "../src/core/task-verification/taskverificationcontroller-methods/test-evidence-outcome.ts";
import {
  focusedRequirementSelectors,
  hasPositivePassingTestResult,
  hasRuntimeAssertionFailure,
  testInvocationSelection,
  unsupportedTestOptions,
} from "../src/core/task-verification/taskverificationcontroller-methods/test-invocation-selection.ts";
import { summarizeOutput } from "../src/core/task-verification/tool-classification.ts";

const workspaces: string[] = [];

afterEach(async () => {
  await Promise.all(workspaces.splice(0).map((workspace) => rm(workspace, { recursive: true, force: true })));
});

function javascriptInvocation(args: string[], overrides: Partial<TestCommandInvocation> = {}): TestCommandInvocation {
  return { args, allowsBareName: false, ecosystem: "javascript", workingDirectories: [], ...overrides };
}

describe("task verification ANSI output parsing and color flags", () => {
  it("strips SGR, 24-bit CSI, and OSC ANSI sequences across JS, Rust, Node, Go, and pytest outputs", () => {
    const vitestAnsiPass = [
      "\x1b[1m\x1b[30m\x1b[46m RUN \x1b[49m\x1b[39m\x1b[22m \x1b[36mv5.1.2 \x1b[39m/workspace",
      "\x1b[2K\x1b]8;;file:///workspace/tests/physics.test.js\x07tests/physics.test.js\x1b]8;;\x07",
      "\x1b[2m Test Files \x1b[22m \x1b[1m\x1b[32m3 passed\x1b[39m\x1b[22m\x1b[90m (3)\x1b[39m",
      "\x1b[2m      Tests \x1b[22m \x1b[1m\x1b[32m22 passed\x1b[39m\x1b[22m\x1b[90m (22)\x1b[39m",
    ].join("\n");
    const rustAnsi = "test result: \x1b[32mok\x1b[0m. \x1b[38;2;0;255;0m3 passed\x1b[39m; 0 failed";
    const nodeAnsi = "\x1b[34mℹ tests 3\x1b[39m\n\x1b[32mℹ pass 3\x1b[39m\n\x1b[39mℹ fail 0";
    const goAnsi = "\x1b[32m--- PASS: TestLoop (0.00s)\x1b[0m\nPASS";
    const pytestAnsi = "\x1b[32m=== \x1b[1m4 passed\x1b[0m\x1b[32m in 0.12s ===\x1b[0m";

    expect(hasPositivePassingTestResult(vitestAnsiPass)).toBe(true);
    expect(hasPositivePassingTestResult(rustAnsi)).toBe(true);
    expect(hasPositivePassingTestResult(nodeAnsi)).toBe(true);
    expect(hasPositivePassingTestResult(goAnsi)).toBe(true);
    expect(hasPositivePassingTestResult(pytestAnsi)).toBe(true);

    expect(hasPositivePassingTestResult("\x1b[2m Test Files \x1b[22m \x1b[1m\x1b[32m3 passed\x1b[39m\x1b[22m")).toBe(
      false,
    );
    expect(
      hasPositivePassingTestResult("\x1b[2m Tests \x1b[22m \x1b[31m1 failed\x1b[39m | \x1b[32m21 passed\x1b[39m"),
    ).toBe(false);
    expect(hasPositivePassingTestResult("\x1b[31mFAIL\x1b[39m tests/level.test.js\n\x1b[32m22 passed\x1b[39m")).toBe(
      false,
    );
    expect(hasPositivePassingTestResult("\x1b[31mℹ fail 1\x1b[39m\n\x1b[32mℹ pass 2\x1b[39m")).toBe(false);
    expect(hasRuntimeAssertionFailure("\x1b[31mAssertion failed: boom\x1b[39m")).toBe(true);
    expect(hasPositivePassingTestResult("22 passed\n\x1b[31mAssertion failed: boom\x1b[39m")).toBe(false);
  });

  it("accepts assigned and space-separated color flags without creating vacuous or bogus bare selectors", () => {
    const flags = [
      "--color",
      "--colors",
      "--no-color",
      "--no-colors",
      "--color=false",
      "--color=true",
      "--color=never",
      "--color=always",
      "--color=auto",
      "--color=yes",
      "--color=no",
      "--colors=false",
      "--colors=always",
    ];
    for (const flag of flags) {
      const invocation = javascriptInvocation(["tests/level.test.js", flag]);
      expect(testInvocationSelection(invocation)).toEqual({
        broad: false,
        pathGlobs: [],
        pathSelectors: ["tests/level.test.js"],
        testNames: [],
        vacuous: false,
      });
      expect(focusedRequirementSelectors(invocation)).toEqual(["level.test.js"]);
      expect(unsupportedTestOptions(invocation)).toEqual([]);
    }

    const cargoSpaceColor = javascriptInvocation(["--color", "never"], { allowsBareName: true, ecosystem: "rust" });
    expect(testInvocationSelection(cargoSpaceColor)).toEqual({
      broad: true,
      pathGlobs: [],
      pathSelectors: [],
      testNames: [],
      vacuous: false,
    });
    expect(focusedRequirementSelectors(cargoSpaceColor)).toBeUndefined();

    for (const badFlag of ["--color=invalid", "--unknown-flag"]) {
      const invocation = javascriptInvocation(["tests/level.test.js", badFlag]);
      expect(testInvocationSelection(invocation).vacuous).toBe(true);
      expect(focusedRequirementSelectors(invocation)).toBeUndefined();
      expect(unsupportedTestOptions(invocation)).toEqual([badFlag]);
    }

    const withPostSeparatorFlag = javascriptInvocation([
      "--no-color",
      "--bogus",
      "value",
      "--",
      "--ignored",
      "-t",
      "only",
    ]);
    expect(unsupportedTestOptions(withPostSeparatorFlag)).toEqual(["--bogus"]);
    expect(testInvocationSelection(withPostSeparatorFlag).vacuous).toBe(true);
    expect(
      unsupportedTestOptions(
        javascriptInvocation(["-t", "parses alpha", "--runTestsByPath", "tests/a.test.js", "--passWithNoTests"]),
      ),
    ).toEqual([]);
  });

  it("accepts non-hiding reporter flags while keeping summary-hiding or invalid reporter flags vacuous", () => {
    for (const args of [
      ["tests/library.test.js", "--reporter=verbose"],
      ["tests/library.test.js", "--reporter", "verbose"],
      ["tests/library.test.js", "--reporter=default"],
      ["tests/library.test.js", "--reporter", "default"],
      ["tests/library.test.js", "--reporter=basic"],
      ["tests/library.test.js", "--reporter", "basic"],
      ["--reporter", "verbose", "tests/library.test.js"],
    ]) {
      const invocation = javascriptInvocation(args);
      expect(testInvocationSelection(invocation), args.join(" ")).toEqual({
        broad: false,
        pathGlobs: [],
        pathSelectors: ["tests/library.test.js"],
        testNames: [],
        vacuous: false,
      });
      expect(focusedRequirementSelectors(invocation), args.join(" ")).toEqual(["library.test.js"]);
      expect(unsupportedTestOptions(invocation), args.join(" ")).toEqual([]);
    }

    expect(testInvocationSelection(javascriptInvocation(["--reporter=verbose"]))).toEqual({
      broad: true,
      pathGlobs: [],
      pathSelectors: [],
      testNames: [],
      vacuous: false,
    });

    for (const [args, expectedUnsupported] of [
      [["tests/library.test.js", "--reporter=dot"], ["--reporter=dot"]],
      [["tests/library.test.js", "--reporter", "dot"], ["--reporter"]],
      [["tests/library.test.js", "--reporter=silent"], ["--reporter=silent"]],
      [["tests/library.test.js", "--reporter=json"], ["--reporter=json"]],
      [["tests/library.test.js", "--reporter=invalid"], ["--reporter=invalid"]],
      [["tests/library.test.js", "--reporter"], ["--reporter"]],
    ] as const) {
      const invocation = javascriptInvocation([...args]);
      expect(testInvocationSelection(invocation), args.join(" ")).toMatchObject({ broad: false, vacuous: true });
      expect(focusedRequirementSelectors(invocation), args.join(" ")).toBeUndefined();
      expect(unsupportedTestOptions(invocation), args.join(" ")).toEqual([...expectedUnsupported]);
    }
  });

  it("strips ANSI codes before summarizing long output and detecting missing-script failures", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "p-ansi-missing-script-"));
    workspaces.push(cwd);
    await writeFile(join(cwd, "package.json"), JSON.stringify({ name: "pkg", scripts: {} }));

    const ansiMissingScript = [
      '\x1b[31mnpm error\x1b[39m Missing script: \x1b[1m"test"\x1b[22m',
      "\x1b[90mnpm error\x1b[39m",
      "\x1b[90mnpm error To see a list of scripts, run:\x1b[39m",
      "\x1b[90mnpm error   npm run\x1b[39m",
    ].join("\n");
    expect(classifyTestEvidence("npm test", ansiMissingScript, true, cwd)).toEqual({
      isError: true,
      testOutcome: "unconfirmed",
      verificationFailureKind: "missing_test_script",
    });

    const paddedAnsi = `${"\x1b[32m".repeat(120)}ok${"\x1b[39m".repeat(120)}`;
    expect(paddedAnsi.length).toBeGreaterThan(500);
    expect(summarizeOutput([{ type: "text", text: paddedAnsi }])).toBe("ok");
  });
});
