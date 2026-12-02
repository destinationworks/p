import type * as Tinyglobby from "tinyglobby";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { discoverFilesWithOptions, discoverFilesWithOptionsAsync } from "../src/discover.ts";
import {
  indexedService,
  removeTemporaryRepositories,
  temporaryRepository,
  writeRepositoryFile,
} from "./freshness-fixtures.ts";

/** Records how discovery walks the tree: the synchronous walk is what blocked the event loop for seconds. */
const walks = vi.hoisted(() => ({
  asyncIgnores: [] as Array<readonly string[] | string | undefined>,
  syncIgnores: [] as Array<readonly string[] | string | undefined>,
}));

vi.mock("tinyglobby", async (importOriginal) => {
  const actual = (await importOriginal()) as typeof Tinyglobby;
  const glob = ((patterns: string | readonly string[], options?: Tinyglobby.GlobOptions) => {
    walks.asyncIgnores.push(options?.ignore);
    return actual.glob(patterns, options);
  }) as typeof actual.glob;
  const globSync = ((patterns: string | readonly string[], options?: Tinyglobby.GlobOptions) => {
    walks.syncIgnores.push(options?.ignore);
    return actual.globSync(patterns, options);
  }) as typeof actual.globSync;
  return { ...actual, glob, globSync };
});

beforeEach(() => {
  walks.asyncIgnores.length = 0;
  walks.syncIgnores.length = 0;
});

afterEach(() => removeTemporaryRepositories());

function repositoryWithIgnoredWorktrees(): string {
  const root = temporaryRepository();
  writeRepositoryFile(root, ".gitignore", ".claude/\n/build-output/\n");
  writeRepositoryFile(root, "src/main.ts", "export const main = true;");
  writeRepositoryFile(root, ".claude/worktrees/copy/src/main.ts", "export const main = true;");
  return root;
}

describe("discovery walk", () => {
  it("walks asynchronously and skips root .gitignore directories during the walk", async () => {
    const root = repositoryWithIgnoredWorktrees();

    const files = await discoverFilesWithOptionsAsync(root, { maxFileSize: 1024 });

    expect(files).toEqual([`${root}/src/main.ts`]);
    expect(walks.syncIgnores).toHaveLength(0);
    expect(walks.asyncIgnores).toHaveLength(1);
    expect(walks.asyncIgnores[0]).toEqual(expect.arrayContaining(["**/.claude/**", "build-output/**"]));
  });

  it("prunes the same directories in the synchronous walk", () => {
    const root = repositoryWithIgnoredWorktrees();

    discoverFilesWithOptions(root, { maxFileSize: 1024 });

    expect(walks.syncIgnores).toHaveLength(1);
    expect(walks.syncIgnores[0]).toEqual(expect.arrayContaining(["**/.claude/**", "build-output/**"]));
  });

  it("never walks synchronously during the search freshness check or a refresh scan", async () => {
    const root = repositoryWithIgnoredWorktrees();
    const service = await indexedService(root);
    await service.initialize({ checkFreshness: true });
    await service.refresh();

    expect(walks.syncIgnores).toHaveLength(0);
    expect(walks.asyncIgnores.length).toBeGreaterThanOrEqual(3);
    await service.dispose();
  });
});
