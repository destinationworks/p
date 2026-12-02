import { describe, expect, it } from "vitest";
import { requiresConservativeAlwaysOn } from "../src/core/project-instructions/compiler-scope.ts";
import type { ProjectInstructionConstraintInput } from "../src/core/project-instructions/types.ts";

function constraint(
  content: string,
  headingContent?: string,
  kind: ProjectInstructionConstraintInput["kind"] = "content",
): ProjectInstructionConstraintInput {
  return {
    id: "constraint-1",
    moduleId: "module-1",
    kind,
    headingContext:
      headingContent === undefined
        ? []
        : [{ id: "heading-1", content: headingContent, sourceText: `## ${headingContent}\n` }],
    content,
    sourceText: `- ${content}\n`,
  };
}

describe("requiresConservativeAlwaysOn non-ASCII letter handling", () => {
  it("keeps ASCII-only scoped rules routable, including ASCII digits and punctuation", () => {
    expect(
      requiresConservativeAlwaysOn(constraint("Run the formatter before every commit in packages/tui (v2).")),
    ).toBe(false);
  });

  it("does not treat non-ASCII symbols, punctuation and emoji as letters", () => {
    const text = "Run the formatter before commit — “quoted” … © ✓ \u{1f642} ²";
    expect(requiresConservativeAlwaysOn(constraint(text))).toBe(false);
  });

  it.each([
    ["Latin with diacritic", "Format files before commit: café"],
    ["Cyrillic", "Перед комитом run the formatter"],
    ["CJK", "Run the formatter before commit 日本語"],
    ["astral-plane letter", "Run the formatter before commit \u{1d49c}"],
    ["letter after many ASCII characters", `${"a".repeat(50_000)}é`],
  ])("falls back to always-on when the text has a non-ASCII letter (%s)", (_name, text) => {
    expect(requiresConservativeAlwaysOn(constraint(text))).toBe(true);
  });

  it("looks at the governing heading text as well as the rule body", () => {
    expect(requiresConservativeAlwaysOn(constraint("Run the formatter before commit.", "Règles"))).toBe(true);
    expect(requiresConservativeAlwaysOn(constraint("Run the formatter before commit.", "Rules"))).toBe(false);
  });

  it("ignores lone surrogates, which are not letters", () => {
    expect(requiresConservativeAlwaysOn(constraint("Run the formatter before commit \ud83d"))).toBe(false);
  });

  it("always keeps orphan headings always-on regardless of their characters", () => {
    expect(requiresConservativeAlwaysOn(constraint("Rules", undefined, "orphan-heading"))).toBe(true);
  });
});
