import { describe, expect, it } from "vitest";
import { contextCitesRequirementSource } from "../src/core/task-verification/requirement-source-authority.ts";
import { runWithinTimeBudget } from "./helpers/time-budget.ts";

// `contextCitesRequirementSource` sees at most the 120 characters before a path mention.
const CONTEXT_WINDOW = 120;

describe("requirement source list cue", () => {
  it("answers in linear time for a cue followed by a long whitespace run", () => {
    const before = `use ${" ".repeat(CONTEXT_WINDOW - 5)}!`;
    expect(runWithinTimeBudget(() => contextCitesRequirementSource(before, ""))).toBe(false);
  });

  it("answers in linear time for a cue followed by repeated extension fragments", () => {
    const before = `use ${"!.md".repeat(28)}!`;
    expect(runWithinTimeBudget(() => contextCitesRequirementSource(before, ""))).toBe(false);
  });

  it("cites a path that follows a comma-separated list of source files", () => {
    expect(contextCitesRequirementSource("read requirements.md, design.mdx,  ", "")).toBe(true);
    expect(contextCitesRequirementSource("according to spec.rst,notes.txt ", "")).toBe(true);
    expect(contextCitesRequirementSource("follow the a.md.adoc ", "")).toBe(true);
    expect(contextCitesRequirementSource("read SPEC.MD, plan.Txt ", "")).toBe(true);
  });

  it("cites a path right after the cue", () => {
    expect(contextCitesRequirementSource("consult the ", "")).toBe(true);
    expect(contextCitesRequirementSource("requirements from ,", "")).toBe(true);
  });

  it("does not cite a path after a list entry that is not a source file", () => {
    expect(contextCitesRequirementSource("read requirements.md and ", "")).toBe(false);
    expect(contextCitesRequirementSource("read notes, ", "")).toBe(false);
    expect(contextCitesRequirementSource("read .md ", "")).toBe(false);
    expect(contextCitesRequirementSource("read spec.md.bak ", "")).toBe(false);
    expect(contextCitesRequirementSource("read spec.mdb ", "")).toBe(false);
    expect(contextCitesRequirementSource("read,spec.md ", "")).toBe(false);
  });
});
