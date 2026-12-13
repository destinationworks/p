import { describe, expect, it } from "vitest";
import { stripJsonComments } from "../src/utils/json.ts";
import { runWithinTimeBudget } from "./helpers/time-budget.ts";

describe("stripJsonComments", () => {
  it("removes line comments and trailing commas outside strings", () => {
    const input = '{\n  // comment\n  "a": [1, 2,],  // trailing\n  "b": {"c": 3,\n  },\n}';
    expect(stripJsonComments(input)).toBe('{\n  \n  "a": [1, 2],  \n  "b": {"c": 3\n  }\n}');
    expect(JSON.parse(stripJsonComments(input))).toEqual({ a: [1, 2], b: { c: 3 } });
  });

  it("keeps comment markers, commas and escaped quotes inside strings", () => {
    const input = '{"url": "https://example.com", "list": ",]", "quote": "say \\"hi\\" // not a comment",}';
    expect(JSON.parse(stripJsonComments(input))).toEqual({
      url: "https://example.com",
      list: ",]",
      quote: 'say "hi" // not a comment',
    });
  });

  it("treats an unterminated quote as text and keeps stripping after it", () => {
    expect(stripJsonComments('"open // gone\n,]')).toBe('"open \n]');
    expect(stripJsonComments('"a\\\n" // gone')).toBe('"a\\\n" ');
    expect(stripJsonComments('"\\')).toBe('"\\');
    expect(stripJsonComments('"a\\\n" "b" // c')).toBe('"a\\\n" "b" ');
  });

  it("handles comments at the end of text, CRLF lines and non-ASCII whitespace before a closer", () => {
    expect(stripJsonComments("[1] //")).toBe("[1] ");
    expect(stripJsonComments("[1] // c\r\n")).toBe("[1] \n");
    expect(stripJsonComments("[1,\u00a0]")).toBe("[1\u00a0]");
  });

  // Large outputs are compared by equality flag so a failure does not print megabytes of diff.
  it("strips text with an unterminated quote and many escaped quotes in linear time", () => {
    const quotes = '\\"'.repeat(100_000);
    const stripped = runWithinTimeBudget(() => stripJsonComments(`"${quotes} // comment`));
    expect(stripped === `"${quotes} `).toBe(true);
  });

  it("keeps many adjacent quoted escapes intact and strips the comment after them", () => {
    const quotes = '"\\"'.repeat(100_000);
    const stripped = stripJsonComments(`${quotes}\n// comment\n[1,]`);
    expect(stripped === `${quotes}\n\n[1]`).toBe(true);
  });
});
