import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  collect,
  collection,
  createTemporaryDirectory,
  type LiveRepositories,
  removeTemporaryDirectories,
  repositoryId,
  writeRepositoryDirectory,
} from "./helpers/qdrant-gc-repository-directory-fixture.ts";

afterEach(() => {
  vi.restoreAllMocks();
  removeTemporaryDirectories();
});

const createDataDirectory = () => createTemporaryDirectory("p-qdrant-gc-directories-");

describe("Qdrant collection GC repository directory failures and races", () => {
  it("counts a directory it cannot remove as a failure and keeps it", async () => {
    const dataDirectory = createDataDirectory();
    const orphan = writeRepositoryDirectory(dataDirectory, repositoryId("8"), { ageDays: 30 });
    vi.spyOn(fs, "rmSync").mockImplementation(() => {
      throw Object.assign(new Error("EACCES: permission denied, rmdir"), { code: "EACCES" });
    });

    const { result } = await collect(dataDirectory, [], []);

    vi.restoreAllMocks();
    expect(result).toEqual({ deleted: 0, failed: 1, retained: 0, removedDirectories: 0 });
    expect(fs.existsSync(orphan)).toBe(true);
  });

  it("does not count a directory another process removed first as a failure", async () => {
    const dataDirectory = createDataDirectory();
    writeRepositoryDirectory(dataDirectory, repositoryId("8"), { ageDays: 30 });
    vi.spyOn(fs, "rmSync").mockImplementation(() => {
      throw Object.assign(new Error("ENOENT: no such file or directory, rmdir"), { code: "ENOENT" });
    });

    const { result } = await collect(dataDirectory, [], []);

    expect(result).toEqual({ deleted: 0, failed: 0, retained: 0, removedDirectories: 0 });
  });

  it("keeps the directory of a collection whose deletion failed", async () => {
    const dataDirectory = createDataDirectory();
    const disabled = collection("c", 5, "d15ab1ed");
    const directory = writeRepositoryDirectory(dataDirectory, repositoryId("c"), {
      manifest: { collection: disabled, root: "/work/disabled" },
      ageDays: 5,
    });

    const { result } = await collect(dataDirectory, [disabled], [], {
      deleteCollection: async () => {
        throw new Error("Qdrant unavailable");
      },
    });

    expect(result).toEqual({ deleted: 0, failed: 1, retained: 1, removedDirectories: 0 });
    expect(fs.existsSync(directory)).toBe(true);
  });

  it("keeps directories when a refresh starts while collections are being deleted", async () => {
    const dataDirectory = createDataDirectory();
    const disabled = collection("e", 5, "d15ab1ed");
    const orphan = writeRepositoryDirectory(dataDirectory, repositoryId("e"), {
      manifest: { collection: disabled, root: "/work/disabled" },
      ageDays: 5,
    });
    const refreshing = writeRepositoryDirectory(dataDirectory, repositoryId("f"), { ageDays: 0 });

    const { deleted, result } = await collect(dataDirectory, [disabled], [], {
      deleteCollection: async () => {
        fs.writeFileSync(path.join(refreshing, "refresh.lock"), JSON.stringify({ pid: process.pid }));
      },
    });

    expect(deleted).toEqual([disabled]);
    expect(result.removedDirectories).toBe(0);
    expect(fs.existsSync(orphan)).toBe(true);
  });

  it("keeps a directory whose repository was re-enabled while collections were being deleted", async () => {
    const dataDirectory = createDataDirectory();
    const stale = collection("0", 5, "0ff0ff00");
    const directory = writeRepositoryDirectory(dataDirectory, repositoryId("0"), {
      manifest: { collection: collection("0", 30, "10101010"), root: "/work/reenabled" },
      ageDays: 30,
    });
    let reads = 0;
    const live = (): LiveRepositories => {
      reads += 1;
      return reads > 2 ? [{ root: "/work/reenabled", repositoryId: repositoryId("0") }] : [];
    };

    const { result } = await collect(dataDirectory, [stale], live);

    expect(reads).toBe(3);
    expect(result.removedDirectories).toBe(0);
    expect(fs.existsSync(directory)).toBe(true);
  });
});
