import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import {
  captureSourceWorkspaceSnapshot,
  changedSourcePaths,
} from "../src/core/task-verification/taskverificationcontroller-methods/source-workspace-snapshot.ts";

const execFileAsync = promisify(execFile);

describe("Git-ignored workspace effect snapshots", () => {
  it("detects pathless changes to an ordinary ignored asset", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "p-ignored-effect-"));
    try {
      await mkdir(join(cwd, "generated"));
      await mkdir(join(cwd, "node_modules/pkg"), { recursive: true });
      await mkdir(join(cwd, "src/__pycache__"), { recursive: true });
      await mkdir(join(cwd, ".pytest_cache/v"), { recursive: true });
      await mkdir(join(cwd, ".mypy_cache/3.12"), { recursive: true });
      await mkdir(join(cwd, ".ruff_cache"), { recursive: true });
      await writeFile(
        join(cwd, ".gitignore"),
        "generated/\nnode_modules/\n__pycache__/\n.pytest_cache/\n.mypy_cache/\n.ruff_cache/\n",
      );
      await writeFile(join(cwd, "generated/report.json"), '{"status":"old"}\n');
      await writeFile(join(cwd, "node_modules/pkg/index.js"), "export {};\n");
      await writeFile(join(cwd, "src/__pycache__/mod.cpython-312.pyc"), "old");
      await writeFile(join(cwd, ".pytest_cache/v/lastfailed"), "{}");
      await writeFile(join(cwd, ".mypy_cache/3.12/mod.meta.json"), "{}");
      await writeFile(join(cwd, ".ruff_cache/CACHEDIR.TAG"), "sig");
      await execFileAsync("git", ["init", "-q"], { cwd });
      const before = await captureSourceWorkspaceSnapshot(cwd);
      await writeFile(join(cwd, "generated/report.json"), '{"status":"new"}\n');
      await writeFile(join(cwd, "src/__pycache__/mod.cpython-312.pyc"), "new");
      await writeFile(join(cwd, ".pytest_cache/v/lastfailed"), '{"x":true}');
      await writeFile(join(cwd, ".mypy_cache/3.12/mod.meta.json"), '{"v":2}');
      await writeFile(join(cwd, ".ruff_cache/CACHEDIR.TAG"), "sig2");
      const after = await captureSourceWorkspaceSnapshot(cwd);

      expect(before).toBeDefined();
      expect(after).toBeDefined();
      expect(before?.has("node_modules/pkg/index.js")).toBe(false);
      expect(before?.has("src/__pycache__/mod.cpython-312.pyc")).toBe(false);
      expect(before?.has(".pytest_cache/v/lastfailed")).toBe(false);
      expect(before?.has(".mypy_cache/3.12/mod.meta.json")).toBe(false);
      expect(before?.has(".ruff_cache/CACHEDIR.TAG")).toBe(false);
      expect(changedSourcePaths(before!, after!)).toEqual(["generated/report.json"]);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  });
});
