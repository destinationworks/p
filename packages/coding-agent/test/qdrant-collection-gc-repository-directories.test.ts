import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  age,
  collect,
  collection,
  createTemporaryDirectory,
  NOW,
  removeTemporaryDirectories,
  repositoryId,
  writeRepositoryDirectory,
} from "./helpers/qdrant-gc-repository-directory-fixture.ts";

afterEach(() => {
  vi.restoreAllMocks();
  removeTemporaryDirectories();
});

const createDataDirectory = () => createTemporaryDirectory("p-qdrant-gc-directories-");

describe("Qdrant collection GC repository directories", () => {
  it("removes a remote-superseded repository directory whose collection is already gone", async () => {
    const dataDirectory = createDataDirectory();
    const current = collection("b", 3, "c0ffee00");
    const superseded = writeRepositoryDirectory(dataDirectory, repositoryId("a"), {
      manifest: { collection: collection("a", 90, "0dd0dd00"), root: "/work/p", updatedAt: "2026-08-22T00:00:00.000Z" },
      ageDays: 90,
    });
    const currentDirectory = writeRepositoryDirectory(dataDirectory, repositoryId("b"), {
      manifest: { collection: current, root: "/work/p", updatedAt: "2026-11-20T00:00:00.000Z" },
      ageDays: 1,
    });

    const { deleted, result } = await collect(
      dataDirectory,
      [current],
      [{ root: "/work/p", repositoryId: repositoryId("b") }],
    );

    expect(deleted).toEqual([]);
    expect(result).toEqual({ deleted: 0, failed: 0, retained: 1, removedDirectories: 1 });
    expect(fs.existsSync(superseded)).toBe(false);
    expect(fs.existsSync(currentDirectory)).toBe(true);
  });

  it("removes the directory of a collection it deleted in the same pass", async () => {
    const dataDirectory = createDataDirectory();
    const disabled = collection("c", 5, "d15ab1ed");
    const directory = writeRepositoryDirectory(dataDirectory, repositoryId("c"), {
      manifest: { collection: disabled, root: "/work/disabled" },
      ageDays: 5,
    });

    const { deleted, result } = await collect(dataDirectory, [disabled], []);

    expect(deleted).toEqual([disabled]);
    expect(result).toEqual({ deleted: 1, failed: 0, retained: 0, removedDirectories: 1 });
    expect(fs.existsSync(directory)).toBe(false);
  });

  it("removes an orphaned directory that has no collection reference at all", async () => {
    const dataDirectory = createDataDirectory();
    const directory = writeRepositoryDirectory(dataDirectory, repositoryId("e"), { ageDays: 30 });

    const { result } = await collect(dataDirectory, [], []);

    expect(result.removedDirectories).toBe(1);
    expect(fs.existsSync(directory)).toBe(false);
  });

  it.each([
    ["its collection is still in Qdrant because it is too young to delete", 0.5, 5],
    ["the directory changed within the last day", 40, 0.25],
  ])("keeps an unreferenced repository directory when %s", async (_case, collectionAgeDays, directoryAgeDays) => {
    const dataDirectory = createDataDirectory();
    const young = collection("f", collectionAgeDays, "f00df00d");
    const directory = writeRepositoryDirectory(dataDirectory, repositoryId("f"), {
      manifest: { collection: young, root: "/work/removed" },
      ageDays: directoryAgeDays,
    });

    const { result } = await collect(dataDirectory, collectionAgeDays < 1 ? [young] : [], []);

    expect(result.removedDirectories).toBe(0);
    expect(fs.existsSync(directory)).toBe(true);
  });

  it("keeps a live repository's current directory even when its collection is missing", async () => {
    const dataDirectory = createDataDirectory();
    const directory = writeRepositoryDirectory(dataDirectory, repositoryId("1"), {
      manifest: { collection: collection("1", 30, "10571055"), root: "/work/live" },
      ageDays: 30,
    });

    const { result } = await collect(dataDirectory, [], [{ root: "/work/live", repositoryId: repositoryId("1") }]);

    expect(result.removedDirectories).toBe(0);
    expect(fs.existsSync(directory)).toBe(true);
  });

  it("keeps every generation of a live root whose current directory is unknown", async () => {
    const dataDirectory = createDataDirectory();
    const directory = writeRepositoryDirectory(dataDirectory, repositoryId("2"), {
      manifest: { collection: collection("2", 30, "0ff11ne0"), root: "/volume/unmounted" },
      ageDays: 30,
    });

    const { result } = await collect(dataDirectory, [], [{ root: "/volume/unmounted", repositoryId: undefined }]);

    expect(result.removedDirectories).toBe(0);
    expect(fs.existsSync(directory)).toBe(true);
  });

  it("keeps a superseded directory that holds a pending rebuild checkpoint", async () => {
    const dataDirectory = createDataDirectory();
    const current = collection("4", 2, "c0ffee00");
    writeRepositoryDirectory(dataDirectory, repositoryId("4"), {
      manifest: { collection: current, root: "/work/p", updatedAt: "2026-11-20T00:00:00.000Z" },
      ageDays: 2,
    });
    const resumable = writeRepositoryDirectory(dataDirectory, repositoryId("3"), {
      manifest: { collection: collection("3", 40, "0dd0dd00"), root: "/work/p", updatedAt: "2026-10-01T00:00:00.000Z" },
      checkpoint: { collection: collection("3", 39, "0eee0eee"), root: "/work/p" },
      ageDays: 39,
    });

    const { result } = await collect(dataDirectory, [current], [{ root: "/work/p", repositoryId: repositoryId("4") }]);

    expect(result.removedDirectories).toBe(0);
    expect(fs.existsSync(resumable)).toBe(true);
  });

  it("never touches directories that are not repository directories, such as embedded Qdrant storage", async () => {
    const dataDirectory = createDataDirectory();
    const qdrantStorage = path.join(dataDirectory, "qdrant");
    fs.mkdirSync(path.join(qdrantStorage, "storage", "collections"), { recursive: true });
    age(qdrantStorage, 200);
    const shortName = writeRepositoryDirectory(dataDirectory, "a".repeat(63), { ageDays: 200 });
    const orphan = writeRepositoryDirectory(dataDirectory, repositoryId("9"), { ageDays: 200 });

    const { result } = await collect(dataDirectory, [], []);

    expect(result.removedDirectories).toBe(1);
    expect(fs.existsSync(orphan)).toBe(false);
    expect(fs.existsSync(qdrantStorage)).toBe(true);
    expect(fs.existsSync(shortName)).toBe(true);
  });

  it("keeps every directory while a repository refresh holds its lock", async () => {
    const dataDirectory = createDataDirectory();
    const orphan = writeRepositoryDirectory(dataDirectory, repositoryId("5"), { ageDays: 30 });
    const refreshing = writeRepositoryDirectory(dataDirectory, repositoryId("6"), { ageDays: 0 });
    fs.writeFileSync(path.join(refreshing, "refresh.lock"), JSON.stringify({ pid: process.pid }));

    const { result } = await collect(dataDirectory, [], []);

    expect(result.removedDirectories).toBe(0);
    expect(fs.existsSync(orphan)).toBe(true);
  });

  it("keeps every directory when collection deletion is not allowed", async () => {
    const dataDirectory = createDataDirectory();
    const orphan = writeRepositoryDirectory(dataDirectory, repositoryId("7"), { ageDays: 30 });

    const { result } = await collect(dataDirectory, [], [], { canDeleteCollections: () => false });

    expect(result.removedDirectories).toBe(0);
    expect(fs.existsSync(orphan)).toBe(true);
  });

  it("keeps an old repository directory when one of its files changed within the last day", async () => {
    const dataDirectory = createDataDirectory();
    const directory = writeRepositoryDirectory(dataDirectory, repositoryId("a"), { ageDays: 40 });
    const fresh = new Date(NOW - 60 * 60_000);
    fs.utimesSync(path.join(directory, "bm25-generation.json"), fresh, fresh);

    const { result } = await collect(dataDirectory, [], []);

    expect(result.removedDirectories).toBe(0);
    expect(fs.existsSync(directory)).toBe(true);
  });

  it("removes a directory that is exactly one collection-GC interval old", async () => {
    const dataDirectory = createDataDirectory();
    const directory = writeRepositoryDirectory(dataDirectory, repositoryId("b"), { ageDays: 1 });

    const { result } = await collect(dataDirectory, [], []);

    expect(result.removedDirectories).toBe(1);
    expect(fs.existsSync(directory)).toBe(false);
  });

  it("ignores a symbolic link named like a repository directory", async () => {
    const dataDirectory = createDataDirectory();
    const target = createTemporaryDirectory("p-qdrant-gc-link-target-");
    fs.writeFileSync(path.join(target, "keep.json"), "{}");
    const link = path.join(dataDirectory, repositoryId("d"));
    fs.symlinkSync(target, link, "dir");
    expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
    age(target, 30);

    const { result } = await collect(dataDirectory, [], []);

    expect(result.removedDirectories).toBe(0);
    expect(fs.existsSync(path.join(target, "keep.json"))).toBe(true);
  });
});
