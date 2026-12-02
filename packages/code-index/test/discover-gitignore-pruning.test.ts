import { describe, expect, it } from "vitest";
import { gitignoreDirectoryPrunePatterns } from "../src/discover-gitignore-pruning.ts";

describe("gitignore directory pruning patterns", () => {
  it("prunes unanchored entries at any depth, with or without a trailing slash", () => {
    expect(gitignoreDirectoryPrunePatterns(".claude/\nnode_modules\n")).toEqual([
      "**/.claude/**",
      "**/node_modules/**",
    ]);
  });

  it("anchors entries with a leading or inner slash to the repository root", () => {
    expect(gitignoreDirectoryPrunePatterns("/build/\ndocs/generated/\n/out\n")).toEqual([
      "build/**",
      "docs/generated/**",
      "out/**",
    ]);
  });

  it("ignores comments, blank lines, trailing whitespace and CRLF line ends", () => {
    expect(gitignoreDirectoryPrunePatterns("# cache\r\n\r\ncache/   \r\n")).toEqual(["**/cache/**"]);
  });

  it("leaves wildcard, escaped and whitespace-prefixed entries to the per-file check", () => {
    expect(gitignoreDirectoryPrunePatterns("*.log\n**/tmp\nfile?.ts\n[ab]/\n\\#literal\n indented/\nkept/\n")).toEqual([
      "**/kept/**",
    ]);
  });

  it("leaves entries that globs would read as braces, groups or extglobs to the per-file check", () => {
    expect(gitignoreDirectoryPrunePatterns("{a,b}/\nfoo(1)/\n+(x)/\n@scope/\nwith space/\nkept_dir-1.0/\n")).toEqual([
      "**/kept_dir-1.0/**",
    ]);
  });

  it("prunes nothing when the file re-includes anything", () => {
    expect(gitignoreDirectoryPrunePatterns("generated/\n!generated/keep.ts\n")).toEqual([]);
  });

  it("skips entries that point outside or at the repository root", () => {
    expect(gitignoreDirectoryPrunePatterns("/\n./\n../outside/\na//b\nsrc/./x\n")).toEqual([]);
  });

  it("collapses duplicate entries", () => {
    expect(gitignoreDirectoryPrunePatterns("dist/\ndist\n/dist/\n")).toEqual(["**/dist/**", "dist/**"]);
  });
});
