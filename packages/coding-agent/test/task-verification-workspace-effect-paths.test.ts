import { describe, expect, it } from "vitest";
import {
  isSkippedWorkspaceEffectPath,
  normalizeWorkspaceEffectPath,
} from "../src/core/task-verification/workspace-effect-state.ts";

describe("workspace effect path normalization", () => {
  it("rejects control characters while preserving ordinary relative paths", () => {
    expect(normalizeWorkspaceEffectPath("docs/guide.md")).toBe("docs/guide.md");
    expect(normalizeWorkspaceEffectPath("docs/\u0000guide.md")).toBeUndefined();
    expect(normalizeWorkspaceEffectPath("docs/\u001fguide.md")).toBeUndefined();
    expect(normalizeWorkspaceEffectPath("docs/\u007fguide.md")).toBeUndefined();
  });

  it("skips Python bytecode and tool cache directories at any depth", () => {
    for (const cachePath of [
      "__pycache__/circle.cpython-312.pyc",
      "src/__pycache__/circle.cpython-312.pyc",
      "tests/__pycache__/test_circle.cpython-312.pyc",
      ".pytest_cache/v/cache/nodeids",
      "pkg/.pytest_cache/README.md",
      ".mypy_cache/3.12/circle.meta.json",
      ".ruff_cache/CACHEDIR.TAG",
    ]) {
      expect(isSkippedWorkspaceEffectPath(cachePath), cachePath).toBe(true);
      expect(normalizeWorkspaceEffectPath(cachePath), cachePath).toBeUndefined();
    }
  });
});
