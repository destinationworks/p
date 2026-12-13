import { describe, expect, it } from "vitest";
import { renderProjectInstructions } from "../src/core/project-instructions/prompt.ts";

function renderExact(paths: string[]): string {
  const prompt = renderProjectInstructions({
    agentsHash: "a".repeat(64),
    inputHash: "b".repeat(64),
    cacheDir: "/repo/.pdev/instructions",
    mode: "exact",
    sources: paths.map((path) => ({ path, content: "Rule." })),
    rules: [],
    skills: [],
  });
  if (prompt === undefined) throw new Error("expected a rendered prompt");
  return prompt;
}

describe("project-instruction source path code spans", () => {
  it("keeps plain and Windows paths in single-backtick spans", () => {
    const prompt = renderExact(["/repo/AGENTS.md", "C:\\repo\\CLAUDE.md"]);
    expect(prompt).toContain("### Authoritative source: `/repo/AGENTS.md`\n");
    expect(prompt).toContain("### Authoritative source: `C:\\repo\\CLAUDE.md`\n");
  });

  it("fences a path holding backticks with a longer run instead of a backslash escape", () => {
    const prompt = renderExact(["/repo/a`b/AGENTS.md", "/repo/x``y/AGENTS.md", "`edge`"]);
    expect(prompt).toContain("### Authoritative source: ``/repo/a`b/AGENTS.md``\n");
    expect(prompt).toContain("### Authoritative source: ```/repo/x``y/AGENTS.md```\n");
    expect(prompt).toContain("### Authoritative source: `` `edge` ``\n");
    expect(prompt).not.toContain("\\`");
  });

  it("pads a path that starts and ends with a space so Markdown keeps both spaces", () => {
    expect(renderExact([" spaced "])).toContain("### Authoritative source: `  spaced  `\n");
    expect(renderExact(["  "])).toContain("### Authoritative source: `  `\n");
  });
});
