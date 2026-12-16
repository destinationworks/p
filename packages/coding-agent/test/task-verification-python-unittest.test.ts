import { describe, expect, it } from "vitest";
import { TEST_PATH_PATTERN, TEST_PATTERN } from "../src/core/task-verification/constants.ts";
import {
  commandContainsTestInvocation,
  focusedTestInvocation,
} from "../src/core/task-verification/taskverificationcontroller-methods/test-command-invocation.ts";
import {
  focusedRequirementSelectors,
  hasPositivePassingTestResult,
  testInvocationCovers,
  testInvocationSelection,
  unsupportedTestOptions,
} from "../src/core/task-verification/taskverificationcontroller-methods/test-invocation-selection.ts";

function parsedInvocation(command: string) {
  const parsed = focusedTestInvocation(command);
  expect(parsed, command).toBeDefined();
  return parsed!;
}

describe("Python unittest command classification and selection", () => {
  it("matches unittest commands in TEST_PATTERN and recognizes broad discovery runs", () => {
    const broadCommands = [
      "python3 -m unittest",
      "python3 -m unittest -v",
      "python -m unittest discover -v",
      "python3 -B -m unittest discover",
      "python3 -Bm unittest discover",
      "python3 -m unittest discover -v -s . -t . -p 'test_*.py' -f -b -c -q --locals --durations 5",
      "python3 -m unittest discover --start-directory=. --top-level-directory=. --pattern=test*.py --verbose --failfast --buffer --catch --quiet --durations=0",
      "python3 -m unittest discover -s . -p test_circle.py -p 'test_*.py'",
    ];

    for (const command of broadCommands) {
      expect(TEST_PATTERN.test(command), command).toBe(true);
      expect(commandContainsTestInvocation(command), command).toBe(true);
      const invocation = parsedInvocation(command);
      expect(invocation).toMatchObject({ allowsBareName: false, ecosystem: "python" });
      expect(testInvocationSelection(invocation), command).toEqual({
        broad: true,
        pathGlobs: [],
        pathSelectors: [],
        testNames: [],
        vacuous: false,
      });
      expect(unsupportedTestOptions(invocation), command).toEqual([]);
    }
  });

  it("normalizes focused file paths, dotted modules, classes, methods, and scoped discover filters", () => {
    expect(testInvocationSelection(parsedInvocation("python3 -m unittest -vfb tests/test_circle.py"))).toEqual({
      broad: false,
      pathGlobs: [],
      pathSelectors: ["tests/test_circle.py"],
      testNames: [],
      vacuous: false,
    });

    const dottedModule = parsedInvocation("python3 -m unittest tests.test_circle");
    expect(testInvocationSelection(dottedModule)).toEqual({
      broad: false,
      pathGlobs: [],
      pathSelectors: ["tests/test_circle.py"],
      testNames: [],
      vacuous: false,
    });
    expect(focusedRequirementSelectors(dottedModule)).toEqual(["test_circle.py"]);

    const bareModule = parsedInvocation("python3 -m unittest test_circle");
    expect(testInvocationSelection(bareModule)).toEqual({
      broad: false,
      pathGlobs: [],
      pathSelectors: ["test_circle.py"],
      testNames: [],
      vacuous: false,
    });
    expect(focusedRequirementSelectors(bareModule)).toEqual(["test_circle.py"]);

    const dottedMethod = parsedInvocation("python3 -m unittest tests.test_circle.TestCircle.test_area");
    expect(testInvocationSelection(dottedMethod)).toEqual({
      broad: false,
      pathGlobs: [],
      pathSelectors: ["tests/test_circle.py"],
      testNames: ["TestCircle.test_area"],
      vacuous: false,
    });
    expect(focusedRequirementSelectors(dottedMethod)).toEqual(["TestCircle.test_area"]);
    expect(testInvocationCovers(parsedInvocation("python3 -m unittest discover -s tests -v"), dottedMethod)).toBe(true);
    expect(testInvocationCovers(dottedModule, dottedMethod)).toBe(true);
    expect(testInvocationCovers(dottedMethod, dottedModule)).toBe(false);

    const subdirDiscover = parsedInvocation("python3 -m unittest discover -s tests/unit -v");
    expect(testInvocationSelection(subdirDiscover)).toEqual({
      broad: false,
      pathGlobs: ["tests/unit/**/test_*.py"],
      pathSelectors: [],
      testNames: [],
      vacuous: false,
    });
    expect(testInvocationCovers(subdirDiscover, parsedInvocation("python3 -m unittest tests/unit/test_a.py"))).toBe(
      true,
    );
    expect(testInvocationCovers(subdirDiscover, dottedModule)).toBe(false);

    // Repeated -p uses Python argparse last-wins semantics instead of accumulating earlier patterns.
    expect(
      testInvocationSelection(
        parsedInvocation("python3 -m unittest discover -s tests -p test_failing.py -p test_passing.py"),
      ),
    ).toEqual({
      broad: false,
      pathGlobs: [],
      pathSelectors: ["tests/test_passing.py"],
      testNames: [],
      vacuous: false,
    });

    for (const [command, expected] of [
      [
        "python3 -m unittest discover -s tests -k circle -v",
        {
          broad: false,
          pathGlobs: ["tests/**/test_*.py"],
          pathSelectors: [],
          testNames: ["circle"],
          vacuous: false,
        },
      ],
      [
        "python3 -m unittest discover -k=circle",
        { broad: false, pathGlobs: [], pathSelectors: [], testNames: ["circle"], vacuous: false },
      ],
      [
        "python3 -m unittest discover -s tests -p test_circle.py",
        { broad: false, pathGlobs: [], pathSelectors: ["tests/test_circle.py"], testNames: [], vacuous: false },
      ],
      [
        "python3 -m unittest discover -s tests --pattern=test_circle.py",
        { broad: false, pathGlobs: [], pathSelectors: ["tests/test_circle.py"], testNames: [], vacuous: false },
      ],
      [
        "python3 -m unittest discover -p test_circle.py -s tests",
        { broad: false, pathGlobs: [], pathSelectors: ["tests/test_circle.py"], testNames: [], vacuous: false },
      ],
      [
        "python3 -m unittest discover -p test_circle.py",
        { broad: false, pathGlobs: [], pathSelectors: ["test_circle.py"], testNames: [], vacuous: false },
      ],
      [
        "python3 -m unittest discover -s tests -p 'test_circle*.py'",
        { broad: false, pathGlobs: ["tests/**/test_circle*.py"], pathSelectors: [], testNames: [], vacuous: false },
      ],
      [
        "python3 -m unittest -v -- tests/test_circle.py",
        { broad: false, pathGlobs: [], pathSelectors: ["tests/test_circle.py"], testNames: [], vacuous: false },
      ],
      [
        "python3 -m unittest -v -- tests.test_circle.TestCircle",
        {
          broad: false,
          pathGlobs: [],
          pathSelectors: ["tests/test_circle.py"],
          testNames: ["TestCircle"],
          vacuous: false,
        },
      ],
    ] as const) {
      expect(testInvocationSelection(parsedInvocation(command)), command).toEqual(expected);
    }
  });

  it("rejects unsafe python pre-module flags and malformed, bypassing, or unsupported unittest options", () => {
    for (const command of [
      "python3 -c 'print(\"-m unittest\")'",
      "python3 -c'print(\"Ran 1 test in 0.001s\\n\\nOK\")' -m unittest",
      "python3 -Bc'print(\"Ran 1 test in 0.001s\\n\\nOK\")' -m unittest",
      "python3 -O -m unittest discover -s tests",
      "python3 -X -m unittest",
      "python3 -W -m unittest",
      "python3 -- -m unittest",
      "python3 - -m unittest",
      "python3 script.py -m unittest",
      "python3 -m http.server",
      "python3 -B",
    ]) {
      expect(focusedTestInvocation(command), command).toBeUndefined();
      expect(commandContainsTestInvocation(command), command).toBe(false);
    }

    const vacuousCommands = [
      "python3 -m unittest -v discover -s tests",
      "python3 -m unittest -s tests",
      "python3 -m unittest -t .",
      "python3 -m unittest -t=.",
      "python3 -m unittest discover -s",
      "python3 -m unittest discover -s -v",
      "python3 -m unittest discover -s ../outside",
      "python3 -m unittest discover -s /abs/tests",
      "python3 -m unittest discover -s C:/outside",
      "python3 -m unittest discover -s docs",
      "python3 -m unittest discover -s=tests/test_circle.py",
      "python3 -m unittest discover -t ../outside",
      "python3 -m unittest discover -t=../outside",
      "python3 -m unittest discover -t",
      "python3 -m unittest discover -s tests -p '*_test.py'",
      "python3 -m unittest discover -s tests -p 'TEST_*.py'",
      "python3 -m unittest discover -p '*.py'",
      "python3 -m unittest discover -p",
      "python3 -m unittest --durations abc tests/test_circle.py",
      "python3 -m unittest --durations=abc tests/test_circle.py",
      "python3 -m unittest --durations",
      "python3 -m unittest -k",
      "python3 -m unittest -k '.*'",
      "python3 -m unittest discover --bogus",
      "python3 -m unittest tests/test_circle.py --unknown",
      "python3 -m unittest discover extra",
      "python3 -m unittest discover tests/test_circle.py",
      "python3 -m unittest discover -- -v",
      "python3 -m unittest -v -- discover",
      "python3 -m unittest -v -- -v",
      "python3 -m unittest tests.helper",
      "python3 -m unittest src/circle.py",
    ];
    for (const command of vacuousCommands) {
      const invocation = parsedInvocation(command);
      expect(testInvocationSelection(invocation), command).toMatchObject({ broad: false, vacuous: true });
    }

    expect(unsupportedTestOptions(parsedInvocation("python3 -m unittest -s tests"))).toEqual(["-s"]);
    expect(unsupportedTestOptions(parsedInvocation("python3 -m unittest discover --bogus"))).toEqual(["--bogus"]);
    expect(unsupportedTestOptions(parsedInvocation("python3 -m unittest discover -s ../outside"))).toEqual(["-s"]);
    expect(unsupportedTestOptions(parsedInvocation("python3 -m unittest discover -t ../outside"))).toEqual([
      "--top-level-directory",
    ]);
    expect(unsupportedTestOptions(parsedInvocation("python3 -m unittest discover -t=../outside"))).toEqual([
      "--top-level-directory=../outside",
    ]);
    expect(TEST_PATH_PATTERN.test("tests/test_circle.py")).toBe(true);
    expect(TEST_PATH_PATTERN.test("tests/my__pycache__/test_a.py")).toBe(true);
    expect(TEST_PATH_PATTERN.test("tests/test_pycache.py")).toBe(true);
    expect(TEST_PATH_PATTERN.test("tests/__pycache__/test_circle.cpython-312.pyc")).toBe(false);
    expect(TEST_PATH_PATTERN.test("tests/.pytest_cache/v/cache/nodeids")).toBe(false);
    expect(TEST_PATH_PATTERN.test("tests/.mypy_cache/3.12/test_circle.meta.json")).toBe(false);
    expect(TEST_PATH_PATTERN.test("tests/.ruff_cache/CACHEDIR.TAG")).toBe(false);
  });
});

describe("Python unittest output parsing", () => {
  it("recognizes passing unittest summaries including CRLF, ANSI color, partial skips, and expected failures", () => {
    expect(
      hasPositivePassingTestResult(
        "test_area (tests.test_circle.TestCircle) ... ok\n\n----------------------------------------------------------------------\nRan 20 tests in 0.001s\n\nOK\n",
      ),
    ).toBe(true);
    expect(hasPositivePassingTestResult("Ran 1 test in 0.000s\n\nOK")).toBe(true);
    expect(hasPositivePassingTestResult("Ran 2 tests in 0.001s\r\n\r\nOK\r\n")).toBe(true);
    expect(hasPositivePassingTestResult("Ran 5 tests in 0.002s\n\n\x1b[32mOK\x1b[0m\n")).toBe(true);
    expect(hasPositivePassingTestResult("Ran 3 tests in 0.001s\n\nOK (skipped=2)\n")).toBe(true);
    expect(hasPositivePassingTestResult("Ran 3 tests in 0.001s\n\nOK (expected failures=1)\n")).toBe(true);
    expect(hasPositivePassingTestResult("Ran 3 tests in 0.001s\n\nOK (skipped=1, expected failures=1)\n")).toBe(true);
    expect(hasPositivePassingTestResult("Ran 1 test in 0.000s\n\nOK (skipped=1)\nRan 2 tests in 0.001s\n\nOK\n")).toBe(
      true,
    );
  });

  it("rejects zero-test, all-skipped, expected-failure-only, invalid-qualifier, failed, and errored unittest outputs", () => {
    expect(hasPositivePassingTestResult("Ran 0 tests in 0.000s\n\nNO TESTS RAN\n")).toBe(false);
    expect(hasPositivePassingTestResult("Ran 0 tests in 0.000s\n\nOK\n")).toBe(false);
    expect(hasPositivePassingTestResult("Ran 0 tests in 0.000s\n\nOK (skipped=1)\n")).toBe(false);
    expect(hasPositivePassingTestResult("Ran 2 tests in 0.001s\n\nOK (skipped=2)\n")).toBe(false);
    expect(hasPositivePassingTestResult("Ran 1 test in 0.001s\n\nOK (expected failures=1)\n")).toBe(false);
    expect(hasPositivePassingTestResult("Ran 2 tests in 0.001s\n\nOK (skipped=1, expected failures=1)\n")).toBe(false);
    expect(hasPositivePassingTestResult("Ran 2 tests in 0.001s\n\nOK (unexpected successes=2)\n")).toBe(false);
    expect(hasPositivePassingTestResult("Ran 1 test in 0.001s\n\nOK (dry-run)\n")).toBe(false);
    expect(hasPositivePassingTestResult("Ran 2 tests in 0.001s\n\nFAILED (failures=1)\n")).toBe(false);
    expect(hasPositivePassingTestResult("Ran 2 tests in 0.001s\n\nFAILED (errors=1)\n")).toBe(false);
    expect(hasPositivePassingTestResult("1 test passed\nRan 2 tests in 0.001s\n\nFAILED (errors=1)\n")).toBe(false);
    expect(hasPositivePassingTestResult("Ran 2 tests in 0.001s\n\nFAILED (unexpected successes=1)\n")).toBe(false);
    expect(
      hasPositivePassingTestResult("FAIL: test_area (tests.test_circle.TestCircle)\nRan 1 test in 0.001s\n\nOK\n"),
    ).toBe(false);
  });
});
