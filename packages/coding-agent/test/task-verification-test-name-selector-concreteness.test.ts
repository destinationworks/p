import { describe, expect, it } from "vitest";
import { focusedTestInvocation } from "../src/core/task-verification/taskverificationcontroller-methods/test-command-invocation.ts";
import {
  focusedRequirementSelectors,
  testInvocationSelection,
} from "../src/core/task-verification/taskverificationcontroller-methods/test-invocation-selection.ts";
import { isConcreteTestNameSelector } from "../src/core/task-verification/taskverificationcontroller-methods/test-selector-matching.ts";

describe("concrete test-name selectors", () => {
  it.each([
    "inventory preserves quantity",
    "  inventory preserves quantity  ",
    "^inventory preserves quantity$",
    "inventory.*quantity",
    "TestParseHeader|TestFormatHeader",
    "parser: handles a=b, 'quoted' / path-like_names",
    "перевіряє кількість",
  ])("accepts a selector whose every alternative names a specific case: %j", (selector) => {
    expect(isConcreteTestNameSelector(selector)).toBe(true);
  });

  it.each(["", "   ", "\t"])("rejects an empty selector: %j", (selector) => {
    expect(isConcreteTestNameSelector(selector)).toBe(false);
  });

  it.each([
    String.raw`inventory\.preserves quantity`,
    String.raw`inventory preserves \d+ items`,
    "[Ii]nventory preserves quantity",
    "(inventory) preserves quantity",
    "inventory preserves quantity{2}",
    "inventory preserves quantity?",
    "inventory preserves quantity+",
  ])("rejects escapes, classes, groups, and quantifiers outside the safe subset: %j", (selector) => {
    expect(isConcreteTestNameSelector(selector)).toBe(false);
  });

  it.each(["inventory*", "*inventory", "inventory.**", "inventory .* * quantity"])(
    "rejects a bare `*` that is not part of `.*`: %j",
    (selector) => {
      expect(isConcreteTestNameSelector(selector)).toBe(false);
    },
  );

  it.each([
    ".*",
    "^.*$",
    "^$",
    "inventory preserves quantity|",
    "|inventory preserves quantity",
    "inventory||quantity",
  ])("rejects a selector that also matches the empty test name: %j", (selector) => {
    expect(isConcreteTestNameSelector(selector)).toBe(false);
  });

  it.each([
    "inventory preserves quantity|all",
    "test|inventory preserves quantity",
    "ALL TESTS",
    "true|false",
    "not and or any",
  ])("rejects a selector with an alternative made only of generic words: %j", (selector) => {
    expect(isConcreteTestNameSelector(selector)).toBe(false);
  });

  it.each(["ab cd", "ab|inventory preserves quantity", "x.*y"])(
    "rejects an alternative without any term of three or more letters or digits: %j",
    (selector) => {
      expect(isConcreteTestNameSelector(selector)).toBe(false);
    },
  );

  it.each([
    String.raw`vitest run test/inventory.test.ts -t 'inventory\.preserves quantity'`,
    "vitest run test/inventory.test.ts -t '[Ii]nventory preserves quantity'",
  ])("withholds requirement evidence from a regex-escaped name selector: %s", (command) => {
    const invocation = focusedTestInvocation(command);
    expect(invocation).toBeDefined();

    expect(focusedRequirementSelectors(invocation!)).toBeUndefined();
    expect(testInvocationSelection(invocation!)).toMatchObject({ broad: false, vacuous: true });
  });
});
