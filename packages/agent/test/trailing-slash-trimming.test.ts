import { createContext, runInContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { trimTrailingSlashes } from "../src/harness/utils/trailing-slashes.ts";

/** Interrupts catastrophic regex backtracking instead of hanging the suite. */
function runWithinTimeBudget<T>(operation: () => T, budgetMs = 2_000): T {
  return runInContext("operation()", createContext({ operation }), { timeout: budgetMs }) as T;
}

describe("trimTrailingSlashes", () => {
  it("removes only trailing slashes", () => {
    expect(trimTrailingSlashes("")).toBe("");
    expect(trimTrailingSlashes("///")).toBe("");
    expect(trimTrailingSlashes("http://host:8080/v1//")).toBe("http://host:8080/v1");
    expect(trimTrailingSlashes("/a//b")).toBe("/a//b");
    expect(trimTrailingSlashes("C:\\x\\")).toBe("C:\\x\\");
  });

  it("handles a long slash run before another character in linear time", () => {
    const value = `${"/".repeat(200_000)}x`;
    expect(runWithinTimeBudget(() => trimTrailingSlashes(value))).toBe(value);
  });
});
