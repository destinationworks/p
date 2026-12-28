import { posix } from "node:path";
import { isFocusedTestFile } from "./test-selector-matching.ts";

export interface PythonTestInvocation {
  args: string[];
  allowsBareName: false;
  ecosystem: "python";
  workingDirectories: string[];
}

const PYTHON_SAFE_PRE_MODULE_FLAG = /^-[BEIPSbdqsuv]+$/u;
const PYTHON_MODULE_FLAG_PATTERN = /^-[BEIPSbdqsuv]*m(.*)$/u;
const UNITTEST_BOOLEAN_LONG_OPTIONS = new Set([
  "--buffer",
  "--catch",
  "--failfast",
  "--locals",
  "--quiet",
  "--verbose",
]);
const UNITTEST_SHORT_BOOLEAN_PATTERN = /^-[bcfqv]+$/u;
const UNITTEST_DURATIONS_OPTIONS = new Set(["--durations"]);
const UNITTEST_START_DIR_OPTIONS = new Set(["-s", "--start-directory"]);
const UNITTEST_TOP_DIR_OPTIONS = new Set(["-t", "--top-level-directory"]);
const UNITTEST_PATTERN_OPTIONS = new Set(["-p", "--pattern"]);
const UNITTEST_BROAD_PATTERN = /^test_?\*\.py$/u;
const UNITTEST_SAFE_FILE_PATTERN = /^(?!.*\*\*)test_[^/\\?[\]{}!]+\.py$/u;
const UNITTEST_SAFE_DIR_PATTERN = /^(?!-)(?!.*\.py$)[^\s*?[\]{}!$<>|;&\u0000-\u001f\u007f]+$/u;
const UNITTEST_DOTTED_TARGET_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/u;
const UNITTEST_TEST_MODULE_PATTERN = /^test_[A-Za-z0-9_]+$/iu;

interface ParsedOptionValue {
  attached: boolean;
  value: string;
}

export function pythonTestInvocation(words: readonly string[]): PythonTestInvocation | undefined {
  for (let index = 1; index < words.length; index++) {
    const word = words[index]!;
    const moduleMatch = PYTHON_MODULE_FLAG_PATTERN.exec(word);
    if (moduleMatch !== null) {
      const attachedModule = moduleMatch[1]!;
      const moduleName = attachedModule || words[index + 1];
      if (moduleName !== "pytest" && moduleName !== "unittest") return undefined;
      const rawArgs = words.slice(attachedModule ? index + 1 : index + 2);
      return {
        args: moduleName === "unittest" ? normalizeUnittestArgs(rawArgs) : rawArgs,
        allowsBareName: false,
        ecosystem: "python",
        workingDirectories: [],
      };
    }
    if (!PYTHON_SAFE_PRE_MODULE_FLAG.test(word)) return undefined;
  }
  return undefined;
}

function normalizeUnittestArgs(rawArgs: readonly string[]): string[] {
  const normalized: string[] = [];
  const discoverMode = rawArgs[0]?.toLowerCase() === "discover";
  let discoverPattern: string | undefined;
  let positionalOnly = false;
  let startDir = "";

  for (let index = discoverMode ? 1 : 0; index < rawArgs.length; index++) {
    const token = rawArgs[index]!;
    if (!positionalOnly && token === "--") {
      positionalOnly = true;
      continue;
    }
    if (!positionalOnly && token.startsWith("-")) {
      if (UNITTEST_BOOLEAN_LONG_OPTIONS.has(token) || UNITTEST_SHORT_BOOLEAN_PATTERN.test(token)) {
        continue;
      }
      if (token === "-k") {
        normalized.push(token);
        if (rawArgs[index + 1] !== undefined) {
          normalized.push(rawArgs[index + 1]!);
          index += 1;
        }
        continue;
      }
      if (token.startsWith("-k=")) {
        normalized.push(token);
        continue;
      }
      const durations = parseOptionWithValue(rawArgs, index, UNITTEST_DURATIONS_OPTIONS);
      if (durations !== undefined) {
        if (/^\d+$/u.test(durations.value)) {
          if (!durations.attached) index += 1;
        } else {
          index = pushUnsupportedOption(normalized, token, durations, index);
        }
        continue;
      }
      if (discoverMode) {
        const startOption = parseOptionWithValue(rawArgs, index, UNITTEST_START_DIR_OPTIONS);
        if (startOption !== undefined) {
          const dir = normalizeDiscoverDirectory(startOption.value);
          if (dir !== undefined) {
            startDir = dir;
            if (!startOption.attached) index += 1;
          } else {
            index = pushUnsupportedOption(normalized, token, startOption, index);
          }
          continue;
        }
        const topOption = parseOptionWithValue(rawArgs, index, UNITTEST_TOP_DIR_OPTIONS);
        if (topOption !== undefined) {
          if (normalizeDiscoverDirectory(topOption.value) !== undefined) {
            if (!topOption.attached) index += 1;
          } else {
            index = pushUnsupportedOption(normalized, normalizeUnittestUnsupportedFlag(token), topOption, index);
          }
          continue;
        }
        const patternOption = parseOptionWithValue(rawArgs, index, UNITTEST_PATTERN_OPTIONS);
        if (patternOption !== undefined) {
          if (UNITTEST_BROAD_PATTERN.test(patternOption.value)) {
            discoverPattern = undefined;
            if (!patternOption.attached) index += 1;
          } else if (UNITTEST_SAFE_FILE_PATTERN.test(patternOption.value)) {
            discoverPattern = patternOption.value;
            if (!patternOption.attached) index += 1;
          } else {
            index = pushUnsupportedOption(normalized, token, patternOption, index);
          }
          continue;
        }
      }
      normalized.push(normalizeUnittestUnsupportedFlag(token));
      continue;
    }
    if (discoverMode) {
      normalized.push("discover");
    } else if (positionalOnly && token.startsWith("-")) {
      normalized.push("--", token);
    } else {
      normalized.push(...expandUnittestTarget(token));
    }
  }

  if (discoverPattern !== undefined) {
    normalized.push(
      startDir ? `${startDir}/${discoverPattern.includes("*") ? "**/" : ""}${discoverPattern}` : discoverPattern,
    );
  } else if (discoverMode && startDir) {
    normalized.push(`${startDir}/**/test_*.py`);
  }
  return normalized;
}

function parseOptionWithValue(
  args: readonly string[],
  index: number,
  options: ReadonlySet<string>,
): ParsedOptionValue | undefined {
  const token = args[index]!;
  if (options.has(token)) {
    const next = args[index + 1];
    return next !== undefined && !next.startsWith("-")
      ? { attached: false, value: next }
      : { attached: true, value: "" };
  }
  for (const option of options) {
    if (token.startsWith(`${option}=`)) {
      return { attached: true, value: token.slice(option.length + 1) };
    }
  }
  return undefined;
}

function normalizeUnittestUnsupportedFlag(token: string): string {
  if (token === "-t") return "--top-level-directory";
  return token.startsWith("-t=") ? `--top-level-directory=${token.slice(3)}` : token;
}

function pushUnsupportedOption(normalized: string[], token: string, parsed: ParsedOptionValue, index: number): number {
  normalized.push(token);
  if (!parsed.attached) {
    normalized.push(parsed.value);
    return index + 1;
  }
  return index;
}

function normalizeDiscoverDirectory(value: string): string | undefined {
  if (!UNITTEST_SAFE_DIR_PATTERN.test(value) || /^[A-Za-z]:/u.test(value)) return undefined;
  const slashNormalized = value.replaceAll("\\", "/");
  if (slashNormalized.startsWith("/") || slashNormalized.split("/").includes("..")) return undefined;
  const normalized = posix.normalize(slashNormalized).replace(/\/+$/u, "");
  return normalized === "." ? "" : normalized;
}

function expandUnittestTarget(token: string): string[] {
  if (isFocusedTestFile(token)) return [token];
  if (!UNITTEST_DOTTED_TARGET_PATTERN.test(token)) return [token];
  const segments = token.split(".");
  const classIndex = segments.findIndex(
    (segment, index) => index > 0 && /^[A-Z]/u.test(segment) && UNITTEST_TEST_MODULE_PATTERN.test(segments[index - 1]!),
  );
  if (classIndex > 0) {
    return [`${segments.slice(0, classIndex).join("/")}.py`, "-k", segments.slice(classIndex).join(".")];
  }
  return UNITTEST_TEST_MODULE_PATTERN.test(segments.at(-1)!) ? [`${segments.join("/")}.py`] : [token];
}
