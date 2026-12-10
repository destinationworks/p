const GENERIC_SELECTOR_TERMS = new Set(["all", "and", "any", "false", "not", "or", "test", "tests", "true"]);
const SELECTOR_TERM_PATTERN = /[\p{L}\p{N}]{3,}/gu;
const SAFE_TEST_NAME_SELECTOR_PATTERN = /^[\p{L}\p{N}\s._:/=,'^$|*-]+$/u;
const FOCUSED_TEST_FILE_PATTERN =
  /(?:^|\/)(?:test_[^/]+\.py|[^/]+_test\.go|[^/]+\.(?:test|spec)\.[cm]?[jt]sx?|tests?\/[^/]+\.rs)(?::[^\s]+)?$/iu;

export function isConcreteTestNameSelector(value: string): boolean {
  const selector = value.trim();
  if (!selector || !SAFE_TEST_NAME_SELECTOR_PATTERN.test(selector) || selector.replace(/\.\*/gu, "").includes("*")) {
    return false;
  }
  try {
    if (new RegExp(selector, "u").test("")) return false;
  } catch {
    return false;
  }
  const alternatives = literalSelectorAlternatives(selector);
  return alternatives.every((alternative) =>
    (alternative.match(SELECTOR_TERM_PATTERN) ?? []).some(
      (term) => !GENERIC_SELECTOR_TERMS.has(term.toLocaleLowerCase("en-US")),
    ),
  );
}

function literalSelectorAlternatives(selector: string): string[] {
  const alternatives = [""];
  let escaped = false;
  let inCharacterClass = false;
  for (const character of selector) {
    if (escaped) {
      escaped = false;
      continue;
    }
    if (character === "\\") {
      escaped = true;
      continue;
    }
    if (character === "[") {
      inCharacterClass = true;
      continue;
    }
    if (inCharacterClass) {
      if (character === "]") inCharacterClass = false;
      continue;
    }
    if (character === "|") alternatives.push("");
    else alternatives[alternatives.length - 1] += character;
  }
  return alternatives;
}

export function isFocusedTestFile(value: string): boolean {
  const normalized = value.replace(/:[0-9]+(?::[0-9]+)?$/u, "");
  return !/[*?[\]{}!]/u.test(normalized) && FOCUSED_TEST_FILE_PATTERN.test(normalized);
}

export function isSafeTestFileGlob(value: string): boolean {
  const normalized = normalizeSelectorPath(value);
  return (
    normalized.includes("*") &&
    !/[?[\]{}!]/u.test(normalized) &&
    !normalized.split("/").includes("..") &&
    /(?:^|\/)(?:tests?|__tests__)\//u.test(normalized) &&
    isFocusedTestFile(normalized.replaceAll("*", "x"))
  );
}

export function testPathMatchesGlob(path: string, glob: string): boolean {
  let pattern = "^";
  for (let index = 0; index < glob.length; index++) {
    const character = glob[index]!;
    if (character !== "*") {
      pattern += /[\\^$.*+?()[\]{}|]/u.test(character) ? `\\${character}` : character;
      continue;
    }
    if (glob[index + 1] === "*") {
      if (glob[index + 2] === "/") {
        pattern += "(?:.*/)?";
        index += 2;
      } else {
        pattern += ".*";
        index += 1;
      }
    } else {
      pattern += "[^/]*";
    }
  }
  return new RegExp(`${pattern}$`, "u").test(path);
}

export function normalizeSelectorPath(value: string): string {
  return value
    .replace(/^\.\//u, "")
    .replace(/:[0-9]+(?::[0-9]+)?$/u, "")
    .replaceAll("\\", "/");
}

export function selectorBasename(value: string): string {
  return value.split("/").at(-1)!;
}
