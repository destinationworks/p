import { describe, expect, it } from "vitest";
import { parseSkillBlock } from "../src/core/agent-session/message-utils.ts";

const HEADER = '<skill name="review" location="/skills/review/SKILL.md">\n';

describe("parseSkillBlock", () => {
  it("parses a skill block with and without a user message", () => {
    expect(parseSkillBlock(`${HEADER}Body line\n</skill>\n\n  Please review  `)).toEqual({
      name: "review",
      location: "/skills/review/SKILL.md",
      content: "Body line",
      userMessage: "Please review",
    });
    expect(parseSkillBlock(`${HEADER}\n</skill>`)).toEqual({
      name: "review",
      location: "/skills/review/SKILL.md",
      content: "",
      userMessage: undefined,
    });
    expect(parseSkillBlock(`${HEADER}Body\n</skill>\n\n   `)?.userMessage).toBeUndefined();
  });

  it("ends the content at the first closing tag that ends the text or precedes a message", () => {
    expect(parseSkillBlock(`${HEADER}a\n</skill>b\n</skill>\n\nmessage`)?.content).toBe("a\n</skill>b");
    expect(parseSkillBlock(`${HEADER}a\n</skill>\n\n\n</skill>`)).toMatchObject({
      content: "a",
      userMessage: "</skill>",
    });
    expect(parseSkillBlock(`${HEADER}a\n</skill>\n\nb\n</skill>`)).toMatchObject({
      content: "a",
      userMessage: "b\n</skill>",
    });
    expect(parseSkillBlock(`${HEADER}a\n</skill>\n\n`)).toBeNull();
  });

  it("rejects text that is not a complete skill block", () => {
    expect(parseSkillBlock("plain prompt")).toBeNull();
    expect(parseSkillBlock(`${HEADER}never closed`)).toBeNull();
    expect(parseSkillBlock('<skill name="" location="x">\nbody\n</skill>')).toBeNull();
  });

  it("skips every closing tag that is followed by other text", () => {
    const body = "\n</skill>x".repeat(50_000);
    const text = `${HEADER}x${body}\n</skill>`;
    expect(parseSkillBlock(text)?.content).toBe(`x${body}`);
  });
});
