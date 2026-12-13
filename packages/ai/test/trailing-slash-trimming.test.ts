import { createContext, runInContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { resolveLlmOrchestratorImageBaseUrl } from "../src/image-models.ts";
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

describe("resolveLlmOrchestratorImageBaseUrl", () => {
  it("appends /v1 once after trimming trailing slashes", () => {
    expect(resolveLlmOrchestratorImageBaseUrl({ LLM_ORC_URL: "http://127.0.0.1:11450///" })).toBe(
      "http://127.0.0.1:11450/v1",
    );
    expect(resolveLlmOrchestratorImageBaseUrl({ P_LLM_ORC_URL: "http://orc/v1//" })).toBe("http://orc/v1");
  });

  it("resolves a configured URL with a long inner slash run in linear time", () => {
    const configured = `http://orc${"/".repeat(200_000)}api`;
    expect(runWithinTimeBudget(() => resolveLlmOrchestratorImageBaseUrl({ LLM_ORC_URL: configured }))).toBe(
      `${configured}/v1`,
    );
  });
});
