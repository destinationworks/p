import { describe, expect, it } from "vitest";
import { extractPlanItems } from "../src/core/compaction/structured-state/section-rendering.ts";
import { cleanupHeadingLabel, parseLooseHeading } from "../src/core/compaction/structured-state/state-extraction.ts";
import { normalizeComparableText } from "../src/core/compaction/structured-state/state-rendering.ts";
import { runWithinTimeBudget } from "./helpers/time-budget.ts";

// Summaries come from model output, so a single line can be arbitrarily long.
const LONG_RUN = 200_000;

describe("structured-state plan items", () => {
  it("parses checkbox, numbered and bullet items", () => {
    const items = extractPlanItems(
      "## Plan\n- [x] Ship parser\n- [.]   Review   \n2) Write docs\n- Tidy up\n- (none)",
      [],
    );
    expect(items.map(({ text, status }) => ({ text, status }))).toEqual([
      { text: "Ship parser", status: "done" },
      { text: "Review", status: "in_progress" },
      { text: "Write docs", status: "not_started" },
      { text: "Tidy up", status: "not_started" },
    ]);
  });

  it("skips an item whose text holds a carriage return without quadratic backtracking", () => {
    const spaces = " ".repeat(LONG_RUN);
    const markdown = `## Plan\n- [ ] ${spaces}a\rb\n7. ${spaces}a\rb\n- ${spaces}a\rb\n- kept`;
    const items = runWithinTimeBudget(() => extractPlanItems(markdown, ["entry-1"]));
    expect(items.map((item) => item.text)).toEqual(["kept"]);
  });
});

describe("structured-state headings", () => {
  it("strips trailing emphasis and colons from heading labels", () => {
    expect(cleanupHeadingLabel("Plan**:")).toBe("Plan");
    expect(cleanupHeadingLabel("  Next steps :*")).toBe("Next steps");
    expect(cleanupHeadingLabel("*:")).toBe("");
    expect(cleanupHeadingLabel("**Done** later")).toBe("**Done** later");
  });

  it("cleans a label with a long run of stars in linear time", () => {
    const label = `${"*".repeat(LONG_RUN)}x`;
    expect(runWithinTimeBudget(() => cleanupHeadingLabel(label))).toBe(label);
  });

  it("parses markdown, bold and colon headings", () => {
    expect(parseLooseHeading("  ## Plan  ")).toBe("Plan");
    expect(parseLooseHeading("### Next steps:**")).toBe("Next steps");
    expect(parseLooseHeading("#\r Decisions")).toBe("Decisions");
    expect(parseLooseHeading("####### Too deep")).toBeUndefined();
    expect(parseLooseHeading("#NoSpace")).toBeUndefined();
  });

  it("rejects a markdown heading holding a carriage return in linear time", () => {
    const line = `# a${" ".repeat(LONG_RUN)}\rb`;
    expect(runWithinTimeBudget(() => parseLooseHeading(line))).toBeUndefined();
  });
});

describe("structured-state comparable text", () => {
  it("drops action prefixes and one trailing parenthetical", () => {
    expect(normalizeComparableText("Fix: update   parser (see #12)  ")).toBe("update parser");
    expect(normalizeComparableText("a (b) c (d)")).toBe("a (b) c");
    expect(normalizeComparableText("a (b (c) d)")).toBe("a (b (c) d)");
    expect(normalizeComparableText("(whole)")).toBe("");
    expect(normalizeComparableText("open ( only")).toBe("open ( only");
    expect(normalizeComparableText("keep (drop)\u00a0\u2028")).toBe("keep");
  });

  it("normalizes a long run of opening parentheses in linear time", () => {
    const text = `${"(".repeat(LONG_RUN)}tail`;
    expect(runWithinTimeBudget(() => normalizeComparableText(text))).toBe(text);
  });
});
