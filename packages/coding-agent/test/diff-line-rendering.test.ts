import { beforeAll, describe, expect, it } from "vitest";
import { renderDiff } from "../src/modes/interactive/components/diff.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";
import { runWithinTimeBudget } from "./helpers/time-budget.ts";

const plain = (diff: string) => stripAnsi(renderDiff(diff));

describe("renderDiff line parsing", () => {
  beforeAll(() => {
    initTheme("dark");
  });

  it("keeps the line-number column of added, removed and context lines", () => {
    expect(plain("-12 old\n+12 new\n 13 same\n+  4\tinsert\t tab")).toBe(
      "-12 old\n+12 new\n 13 same\n+  4 insert    tab",
    );
  });

  it("uses the last leading space as separator when digits are not followed by whitespace", () => {
    expect(plain("+ 12a")).toBe("+ 12a");
    expect(plain("-   ...")).toBe("-   ...");
  });

  it("leaves lines that are not numbered diff lines untouched", () => {
    expect(plain("+12\n-x\nplain")).toBe("+12\n-x\nplain");
  });

  it("leaves a line with an inner carriage return untouched in linear time", () => {
    const line = `\t ${" ".repeat(200_000)}a\rb`;
    expect(runWithinTimeBudget(() => plain(line)) === line).toBe(true);
  });
});
