import type { TestCommandInvocation } from "./test-command-invocation.ts";
import {
  isConcreteTestNameSelector,
  isFocusedTestFile,
  isSafeTestFileGlob,
  normalizeSelectorPath,
  selectorBasename,
  testPathMatchesGlob,
} from "./test-selector-matching.ts";

export { hasPositivePassingTestResult, hasRuntimeAssertionFailure } from "./test-result-output.ts";

export interface TestInvocationSelection {
  broad: boolean;
  pathGlobs: string[];
  pathSelectors: string[];
  testNames: string[];
  vacuous: boolean;
}

type TestArgEvent =
  | { kind: "vacuous" }
  | { kind: "name"; value: string }
  | { kind: "path"; value: string }
  | { kind: "unsupportedFlag"; token: string }
  | { kind: "positional"; token: string };

const TEST_NAME_OPTIONS = new Set(["-k", "-t", "-run", "--grep", "--test-name-pattern", "--testNamePattern"]);
const TEST_PATH_OPTIONS = new Set(["--runTestsByPath"]);
const TEST_BOOLEAN_OPTIONS = new Set([
  "--changed",
  "--ci",
  "--color",
  "--colors",
  "--coverage",
  "--no-color",
  "--no-colors",
  "--run",
  "--runInBand",
  "--silent",
  "--verbose",
  "--watch",
]);
const VACUOUS_TEST_OPTIONS = new Set(["--passWithNoTests", "--pass-with-no-tests"]);
const COLOR_VALUE_OPTIONS = new Set(["--color", "--colors"]);
const COLOR_VALUES = new Set(["always", "auto", "false", "never", "no", "true", "yes"]);
const COLOR_ASSIGNMENT_OPTION_PATTERN = /^--colors?=(?:always|auto|false|never|no|true|yes)$/u;
const SAFE_REPORTER_VALUES = new Set(["basic", "default", "verbose"]);
const REPORTER_ASSIGNMENT_OPTION_PATTERN = /^--reporter=(?:basic|default|verbose)$/u;

function isSafeTestFlag(token: string): boolean {
  return (
    TEST_BOOLEAN_OPTIONS.has(token) ||
    COLOR_ASSIGNMENT_OPTION_PATTERN.test(token) ||
    REPORTER_ASSIGNMENT_OPTION_PATTERN.test(token)
  );
}

function scanTestArgs(args: readonly string[], onEvent: (event: TestArgEvent) => boolean | undefined): void {
  let positionalOnly = false;
  for (let index = 0; index < args.length; index++) {
    const token = args[index]!;
    if (token === "--") {
      positionalOnly = true;
      continue;
    }
    if (!positionalOnly) {
      if (matchesOption(token, VACUOUS_TEST_OPTIONS)) {
        if (onEvent({ kind: "vacuous" })) return;
        continue;
      }
      const nameValue = optionValue(token, args[index + 1], TEST_NAME_OPTIONS);
      if (nameValue !== undefined) {
        if (TEST_NAME_OPTIONS.has(token)) index += 1;
        if (onEvent({ kind: "name", value: nameValue })) return;
        continue;
      }
      const pathValue = optionValue(token, args[index + 1], TEST_PATH_OPTIONS);
      if (pathValue !== undefined) {
        if (TEST_PATH_OPTIONS.has(token)) index += 1;
        if (onEvent({ kind: "path", value: pathValue })) return;
        continue;
      }
      if (token.startsWith("-")) {
        if (
          (COLOR_VALUE_OPTIONS.has(token) && COLOR_VALUES.has(args[index + 1] ?? "")) ||
          (token === "--reporter" && SAFE_REPORTER_VALUES.has(args[index + 1] ?? ""))
        ) {
          index += 1;
          continue;
        }
        const safe = isSafeTestFlag(token);
        if (!token.includes("=") && !safe && !args[index + 1]?.startsWith("-")) {
          index += 1;
        }
        if (!safe && onEvent({ kind: "unsupportedFlag", token })) return;
        continue;
      }
    }
    if (onEvent({ kind: "positional", token })) return;
  }
}

export function testInvocationSelection(invocation: TestCommandInvocation): TestInvocationSelection {
  const testNames: string[] = [];
  const pathGlobs: string[] = [];
  const pathSelectors: string[] = [];
  const bareSelectors: string[] = [];
  let vacuousOption = false;
  let unresolved = invocation.scopeNarrowed === true;
  scanTestArgs(invocation.args, (event) => {
    if (event.kind === "vacuous") {
      vacuousOption = true;
      return true;
    }
    if (event.kind === "name") {
      if (!isConcreteTestNameSelector(event.value)) unresolved = true;
      else testNames.push(event.value);
    } else if (event.kind === "path") {
      if (!isFocusedTestFile(event.value)) unresolved = true;
      else pathSelectors.push(normalizeSelectorPath(event.value));
    } else if (event.kind === "unsupportedFlag") {
      unresolved = true;
    } else if (isFocusedTestFile(event.token)) {
      pathSelectors.push(normalizeSelectorPath(event.token));
    } else if (isSafeTestFileGlob(event.token)) {
      pathGlobs.push(normalizeSelectorPath(event.token));
    } else if (invocation.allowsBareName && /^[A-Za-z_][A-Za-z0-9_:.-]+$/u.test(event.token)) {
      bareSelectors.push(event.token);
    } else {
      unresolved = true;
    }
    return undefined;
  });
  if (vacuousOption) {
    return { broad: false, pathGlobs: [], pathSelectors: [], testNames: [], vacuous: true };
  }
  const focusedSelectors = testNames.length > 0 ? testNames : bareSelectors;
  return {
    broad: !unresolved && focusedSelectors.length === 0 && pathSelectors.length === 0 && pathGlobs.length === 0,
    pathGlobs,
    pathSelectors,
    testNames: focusedSelectors,
    vacuous: unresolved,
  };
}

/** Returns unrecognized option tokens that cause a test command selection to be treated as vacuous. */
export function unsupportedTestOptions(invocation: TestCommandInvocation): string[] {
  const unsupported: string[] = [];
  scanTestArgs(invocation.args, (event) => {
    if (event.kind === "unsupportedFlag") unsupported.push(event.token);
    return undefined;
  });
  return unsupported;
}

export function testInvocationCovers(covering: TestCommandInvocation, covered: TestCommandInvocation): boolean {
  const coveringSelection = testInvocationSelection(covering);
  const coveredSelection = testInvocationSelection(covered);
  if (covering.ecosystem !== covered.ecosystem) return false;
  if (!sameOrderedStrings(covering.workingDirectories, covered.workingDirectories)) return false;
  if (coveringSelection.vacuous || coveredSelection.vacuous) return false;
  if (coveringSelection.broad) return true;
  if (
    coveringSelection.testNames.length > 0 &&
    !sameSelectors(coveringSelection.testNames, coveredSelection.testNames)
  ) {
    return false;
  }
  if (coveredSelection.pathSelectors.length === 0 || coveredSelection.pathGlobs.length > 0) return false;
  return coveredSelection.pathSelectors.every(
    (path) =>
      coveringSelection.pathSelectors.includes(path) ||
      coveringSelection.pathGlobs.some((glob) => testPathMatchesGlob(path, glob)),
  );
}

function sameOrderedStrings(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function sameSelectors(left: readonly string[], right: readonly string[]): boolean {
  return (
    left.length === right.length &&
    left.every((selector) => right.includes(selector)) &&
    right.every((selector) => left.includes(selector))
  );
}

export function focusedRequirementSelectors(invocation: TestCommandInvocation): string[] | undefined {
  const selection = detailedSelection(invocation);
  if (selection.vacuous) return undefined;
  if (selection.testNames.length > 0) return selection.testNames.length === 1 ? selection.testNames : undefined;
  const selectors =
    selection.bareSelectors.length > 0 ? selection.bareSelectors : selection.pathSelectors.map(selectorBasename);
  return selectors.length === 1 ? selectors : undefined;
}

function detailedSelection(invocation: TestCommandInvocation): {
  bareSelectors: string[];
  pathSelectors: string[];
  testNames: string[];
  vacuous: boolean;
} {
  const testNames: string[] = [];
  const pathSelectors: string[] = [];
  const bareSelectors: string[] = [];
  if (invocation.scopeNarrowed) return { bareSelectors, pathSelectors, testNames, vacuous: true };
  let vacuous = false;
  scanTestArgs(invocation.args, (event) => {
    if (event.kind === "vacuous" || event.kind === "unsupportedFlag") {
      vacuous = true;
      return true;
    }
    if (event.kind === "name") {
      if (!isConcreteTestNameSelector(event.value)) {
        testNames.length = 0;
        vacuous = true;
        return true;
      }
      testNames.push(event.value);
    } else if (event.kind === "path") {
      if (!isFocusedTestFile(event.value)) {
        pathSelectors.length = 0;
        vacuous = true;
        return true;
      }
      pathSelectors.push(normalizeSelectorPath(event.value));
    } else if (isFocusedTestFile(event.token)) {
      pathSelectors.push(normalizeSelectorPath(event.token));
    } else if (invocation.allowsBareName && /^[A-Za-z_][A-Za-z0-9_:.-]+$/u.test(event.token)) {
      bareSelectors.push(event.token);
    }
    return undefined;
  });
  return { bareSelectors, pathSelectors, testNames, vacuous };
}

function matchesOption(token: string, options: ReadonlySet<string>): boolean {
  return options.has(token) || [...options].some((option) => token.startsWith(`${option}=`));
}

function optionValue(token: string, next: string | undefined, options: ReadonlySet<string>): string | undefined {
  if (options.has(token)) return next ?? "";
  for (const option of options) if (token.startsWith(`${option}=`)) return token.slice(option.length + 1);
  return undefined;
}
