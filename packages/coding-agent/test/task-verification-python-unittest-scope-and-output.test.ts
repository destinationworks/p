import { describe, expect, it } from "vitest";
import {
  commandContainsTestInvocation,
  focusedTestInvocation,
} from "../src/core/task-verification/taskverificationcontroller-methods/test-command-invocation.ts";
import {
  hasPositivePassingTestResult,
  testInvocationCovers,
  testInvocationSelection,
} from "../src/core/task-verification/taskverificationcontroller-methods/test-invocation-selection.ts";

function parsedInvocation(command: string) {
  const parsed = focusedTestInvocation(command);
  expect(parsed, command).toBeDefined();
  return parsed!;
}

describe("Python unittest discover -s scope isolation", () => {
  it("scopes -s test, -s tests, -s __tests__, and subdirectories instead of marking them broad", () => {
    const scopedCases: Array<readonly [string, string]> = [
      ["python3 -m unittest discover -s test", "test/**/test_*.py"],
      ["python3 -m unittest discover -s tests -v", "tests/**/test_*.py"],
      ["python3 -B -m unittest discover -s tests", "tests/**/test_*.py"],
      ["python3 -Bm unittest discover -s tests", "tests/**/test_*.py"],
      ["python3 -m unittest discover -s ./tests/ -t . -p 'test_*.py'", "tests/**/test_*.py"],
      ["python3 -m unittest discover --start-directory=tests --pattern=test*.py", "tests/**/test_*.py"],
      ["python3 -m unittest discover -s __tests__", "__tests__/**/test_*.py"],
      ["python3 -m unittest discover -s packages/api/tests", "packages/api/tests/**/test_*.py"],
      ["python3 -m unittest discover -s . -s tests", "tests/**/test_*.py"],
      ["python3 -m unittest discover -s tests -p 'test_auth*.py'", "tests/**/test_auth*.py"],
    ];

    for (const [command, expectedGlob] of scopedCases) {
      expect(testInvocationSelection(parsedInvocation(command)), command).toEqual({
        broad: false,
        pathGlobs: [expectedGlob],
        pathSelectors: [],
        testNames: [],
        vacuous: false,
      });
    }
  });

  it("rejects cross-directory coverage while allowing same-directory and bare broad discovery", () => {
    const discoverTest = parsedInvocation("python3 -m unittest discover -s test");
    const discoverTests = parsedInvocation("python3 -m unittest discover -s tests");
    const discoverDunderTests = parsedInvocation("python3 -m unittest discover -s __tests__");
    const discoverPackageTests = parsedInvocation("python3 -m unittest discover -s packages/api/tests");
    const discoverPattern = parsedInvocation("python3 -m unittest discover -s tests -p 'test_auth*.py'");
    const discoverBroad = parsedInvocation("python3 -m unittest discover");
    const discoverDot = parsedInvocation("python3 -m unittest discover -s .");
    const discoverDotSlash = parsedInvocation("python3 -m unittest discover -s ./");
    const discoverResetBroad = parsedInvocation("python3 -m unittest discover -s tests -s .");

    const pytestTestAuth = parsedInvocation("pytest test/test_auth.py");
    const pytestTestsAuth = parsedInvocation("pytest tests/test_auth.py");
    const pytestTestsNestedAuth = parsedInvocation("pytest tests/unit/test_auth.py");
    const pytestDunderAuth = parsedInvocation("pytest __tests__/test_auth.py");
    const pytestPackageAuth = parsedInvocation("pytest packages/api/tests/test_auth.py");
    const pytestTestsOther = parsedInvocation("pytest tests/test_other.py");

    expect(testInvocationCovers(discoverTest, pytestTestAuth)).toBe(true);
    expect(testInvocationCovers(discoverTest, pytestTestsAuth)).toBe(false);
    expect(testInvocationCovers(discoverTest, pytestPackageAuth)).toBe(false);

    expect(testInvocationCovers(discoverTests, pytestTestsAuth)).toBe(true);
    expect(testInvocationCovers(discoverTests, pytestTestsNestedAuth)).toBe(true);
    expect(testInvocationCovers(discoverTests, pytestTestAuth)).toBe(false);
    expect(testInvocationCovers(discoverTests, pytestPackageAuth)).toBe(false);

    expect(testInvocationCovers(discoverDunderTests, pytestDunderAuth)).toBe(true);
    expect(testInvocationCovers(discoverDunderTests, pytestTestsAuth)).toBe(false);

    expect(testInvocationCovers(discoverPackageTests, pytestPackageAuth)).toBe(true);
    expect(testInvocationCovers(discoverPackageTests, pytestTestsAuth)).toBe(false);

    expect(testInvocationCovers(discoverPattern, pytestTestsAuth)).toBe(true);
    expect(testInvocationCovers(discoverPattern, pytestTestsNestedAuth)).toBe(true);
    expect(testInvocationCovers(discoverPattern, pytestTestAuth)).toBe(false);
    expect(testInvocationCovers(discoverPattern, pytestTestsOther)).toBe(false);

    const discoverDoubleStar = parsedInvocation("python3 -m unittest discover -s tests -p 'test_foo**.py'");
    expect(testInvocationSelection(discoverDoubleStar)).toMatchObject({ broad: false, vacuous: true });
    expect(testInvocationCovers(discoverDoubleStar, parsedInvocation("pytest tests/test_foo/test_bar.py"))).toBe(false);

    const discoverPatternWithDotReset = parsedInvocation("python3 -m unittest discover -s tests -p test_auth.py -s .");
    expect(testInvocationSelection(discoverPatternWithDotReset)).toEqual({
      broad: false,
      pathGlobs: [],
      pathSelectors: ["test_auth.py"],
      testNames: [],
      vacuous: false,
    });

    for (const broad of [discoverBroad, discoverDot, discoverDotSlash, discoverResetBroad]) {
      expect(testInvocationSelection(broad).broad).toBe(true);
      expect(testInvocationCovers(broad, pytestTestsAuth)).toBe(true);
      expect(testInvocationCovers(broad, pytestPackageAuth)).toBe(true);
    }
  });
});

describe("Python attached -m module invocation support", () => {
  it("parses attached -munittest and -mpytest forms alongside -m unittest", () => {
    expect(commandContainsTestInvocation("python3 -munittest tests/test_a.py")).toBe(true);
    expect(testInvocationSelection(parsedInvocation("python3 -munittest tests/test_a.py"))).toEqual({
      broad: false,
      pathGlobs: [],
      pathSelectors: ["tests/test_a.py"],
      testNames: [],
      vacuous: false,
    });
    expect(testInvocationSelection(parsedInvocation("python3 -B -munittest tests/test_a.py"))).toEqual({
      broad: false,
      pathGlobs: [],
      pathSelectors: ["tests/test_a.py"],
      testNames: [],
      vacuous: false,
    });
    expect(testInvocationSelection(parsedInvocation("python3 -munittest discover"))).toEqual({
      broad: true,
      pathGlobs: [],
      pathSelectors: [],
      testNames: [],
      vacuous: false,
    });
    expect(testInvocationSelection(parsedInvocation("python3 -Bmunittest discover"))).toEqual({
      broad: true,
      pathGlobs: [],
      pathSelectors: [],
      testNames: [],
      vacuous: false,
    });
    expect(testInvocationSelection(parsedInvocation("python3 -munittest discover -s tests"))).toEqual({
      broad: false,
      pathGlobs: ["tests/**/test_*.py"],
      pathSelectors: [],
      testNames: [],
      vacuous: false,
    });
    expect(testInvocationSelection(parsedInvocation("python3 -mpytest tests/test_a.py"))).toEqual({
      broad: false,
      pathGlobs: [],
      pathSelectors: ["tests/test_a.py"],
      testNames: [],
      vacuous: false,
    });
  });

  it("rejects unsafe or unknown attached -m invocations", () => {
    for (const command of [
      "python3 -Omunittest tests/test_a.py",
      "python3 -munittest_extra tests/test_a.py",
      "python3 -mhttp.server",
      "python3 -m",
    ]) {
      expect(focusedTestInvocation(command), command).toBeUndefined();
      expect(commandContainsTestInvocation(command), command).toBe(false);
    }
  });
});

describe("Python unittest expectedFailure accounting", () => {
  it("rejects summaries where skipped + expected failures equals or exceeds ran", () => {
    expect(hasPositivePassingTestResult("Ran 1 test in 0.001s\n\nOK (expected failures=1)\n")).toBe(false);
    expect(hasPositivePassingTestResult("Ran 2 tests in 0.001s\n\nOK (expected failures=2)\n")).toBe(false);
    expect(hasPositivePassingTestResult("Ran 2 tests in 0.001s\n\nOK (skipped=1, expected failures=1)\n")).toBe(false);
    expect(hasPositivePassingTestResult("Ran 2 tests in 0.001s\n\nOK (expected failures=1, skipped=1)\n")).toBe(false);
    expect(
      hasPositivePassingTestResult("Ran 2 tests in 0.001s\n\nOK (expected failures=1, expected failures=1)\n"),
    ).toBe(false);
    expect(
      hasPositivePassingTestResult(
        "test_bug (tests.test_auth.TestAuth) ... expected failure\n\n----------------------------------------------------------------------\nRan 1 test in 0.001s\n\nOK (expected failures=1)\n",
      ),
    ).toBe(false);
    expect(hasPositivePassingTestResult("Ran 1 test in 0.001s\n\nOK (skipped=1, )\n")).toBe(false);
    expect(hasPositivePassingTestResult("Ran 1 test in 0.001s\n\nOK (expected failures=2)\n")).toBe(false);
  });

  it("accepts summaries with at least one passing test beyond skipped and expected failures", () => {
    expect(hasPositivePassingTestResult("Ran 1 test in 0.001s\n\nOK (expected failures=0)\n")).toBe(true);
    expect(hasPositivePassingTestResult("Ran 2 tests in 0.001s\n\nOK (expected failures=1)\n")).toBe(true);
    expect(hasPositivePassingTestResult("Ran 3 tests in 0.001s\n\nOK (skipped=1, expected failures=1)\n")).toBe(true);
    expect(
      hasPositivePassingTestResult(
        "Ran 1 test in 0.001s\n\nOK (expected failures=1)\nRan 2 tests in 0.001s\n\nOK (expected failures=1)\n",
      ),
    ).toBe(true);
  });
});
