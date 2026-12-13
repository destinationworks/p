import { createContext, runInContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { normalizePathFilter } from "../src/rag/service/helpers.ts";
import { trimTrailingSlashes } from "../src/utils/trailing-slashes.ts";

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

describe("normalizePathFilter", () => {
  it("normalizes separators, a leading ./ and trailing slashes", () => {
    expect(normalizePathFilter("./src\\rag//")).toBe("src/rag");
    expect(() => normalizePathFilter("///")).toThrow("Path filter must be repository-relative");
    expect(() => normalizePathFilter("./")).toThrow("Path filter must be repository-relative");
    expect(normalizePathFilter("./src/")).toBe("src");
  });

  it("normalizes a filter with a long inner slash run in linear time", () => {
    const filter = `src${"/".repeat(200_000)}rag`;
    expect(runWithinTimeBudget(() => normalizePathFilter(filter))).toBe("src/rag");
  });
});
