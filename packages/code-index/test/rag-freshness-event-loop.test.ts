import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceCodeRagService } from "../src/rag/service.ts";
import type { IndexManifest } from "../src/rag/types.ts";
import {
  eventLoopOrder,
  indexedService,
  removeTemporaryRepositories,
  temporaryRepository,
  writeRepositoryFile,
} from "./freshness-fixtures.ts";

afterEach(() => {
  vi.restoreAllMocks();
  removeTemporaryRepositories();
});

interface ServiceInternals {
  manifest: IndexManifest | undefined;
  state: string;
  disposed: boolean;
  refreshPromise: Promise<unknown> | undefined;
  updateFastFreshness(): Promise<void>;
}

function internals(service: WorkspaceCodeRagService): ServiceInternals {
  return service as unknown as ServiceInternals;
}

/** An index of `src/a.ts` whose checkout then gains `src/b.ts`, so a completed freshness check reports stale. */
async function serviceWithAddedFile(): Promise<WorkspaceCodeRagService> {
  const root = temporaryRepository();
  writeRepositoryFile(root, "src/a.ts", "export const a = 1;");
  const service = await indexedService(root);
  writeRepositoryFile(root, "src/b.ts", "export const b = 2;");
  return service;
}

function newerCommit(manifest: IndexManifest | undefined): IndexManifest {
  if (!manifest) throw new Error("expected an indexed manifest");
  return { ...manifest, updatedAt: new Date(Date.parse(manifest.updatedAt) + 60_000).toISOString() };
}

describe("search freshness check", () => {
  it("lets the event loop run while initialize checks repository freshness", async () => {
    const root = temporaryRepository();
    for (let index = 0; index < 40; index++) {
      writeRepositoryFile(root, `src/file-${index}.ts`, `export const value${index} = ${index};`);
    }
    const service = await indexedService(root);

    const order = await eventLoopOrder(() => service.initialize({ checkFreshness: true }));

    expect(order).toEqual(["event loop turn", "work finished"]);
    expect(service.snapshotStatus().state).toBe("ready");
    await service.dispose();
  });

  it("marks the index stale when a file is added", async () => {
    const service = await serviceWithAddedFile();

    await service.initialize({ checkFreshness: true });

    expect(service.snapshotStatus()).toMatchObject({ state: "stale", staleReason: "The indexed file set changed" });
    await service.dispose();
  });

  it("names the first changed file when the file set is unchanged", async () => {
    const root = temporaryRepository();
    writeRepositoryFile(root, "src/a.ts", "export const a = 1;");
    writeRepositoryFile(root, "src/b.ts", "export const b = 2;");
    const service = await indexedService(root);

    writeRepositoryFile(root, "src/b.ts", "export const b = 22;");
    await service.initialize({ checkFreshness: true });

    expect(service.snapshotStatus()).toMatchObject({ state: "stale", staleReason: "File changed: src/b.ts" });
    await service.dispose();
  });

  it("treats a file deleted after discovery as changed, not as an unavailable file system", async () => {
    const root = temporaryRepository();
    writeRepositoryFile(root, "src/a.ts", "export const a = 1;");
    const service = await indexedService(root);
    const target = path.join(root, "src/a.ts");
    const realStat = fs.promises.stat.bind(fs.promises);
    let targetStats = 0;
    // Discovery stats each file first; the second stat of the same path is the freshness comparison.
    vi.spyOn(fs.promises, "stat").mockImplementation(async (filePath, options) => {
      if (String(filePath) === target && ++targetStats === 2) {
        throw Object.assign(new Error(`ENOENT: no such file or directory, stat '${target}'`), { code: "ENOENT" });
      }
      return realStat(filePath, options);
    });

    await service.initialize({ checkFreshness: true });

    expect(targetStats).toBe(2);
    expect(service.snapshotStatus()).toMatchObject({ state: "stale", staleReason: "File changed: src/a.ts" });
    await service.dispose();
  });

  it("reports any other stat failure after discovery as an unavailable file system", async () => {
    const root = temporaryRepository();
    writeRepositoryFile(root, "src/a.ts", "export const a = 1;");
    const service = await indexedService(root);
    const target = path.join(root, "src/a.ts");
    const realStat = fs.promises.stat.bind(fs.promises);
    let targetStats = 0;
    vi.spyOn(fs.promises, "stat").mockImplementation(async (filePath, options) => {
      if (String(filePath) === target && ++targetStats === 2) {
        throw Object.assign(new Error(`EACCES: permission denied, stat '${target}'`), { code: "EACCES" });
      }
      return realStat(filePath, options);
    });

    await service.initialize({ checkFreshness: true });

    expect(service.snapshotStatus()).toMatchObject({
      state: "unavailable",
      lastError: { code: "RAG_BACKEND_UNAVAILABLE", message: expect.stringContaining("EACCES") },
    });
    await service.dispose();
  });

  it("gives concurrent searches the same stale result", async () => {
    const service = await serviceWithAddedFile();

    const [first, second] = await Promise.all([
      service.initialize({ checkFreshness: true }),
      service.initialize({ checkFreshness: true }),
    ]);

    expect(first).toMatchObject({ state: "stale", staleReason: "The indexed file set changed" });
    expect(second).toMatchObject({ state: "stale", staleReason: "The indexed file set changed" });
    await service.dispose();
  });
});

describe("freshness results that no longer apply", () => {
  const changes: Array<[string, (fields: ServiceInternals) => void]> = [
    [
      "a newer manifest was committed",
      (fields) => {
        fields.manifest = newerCommit(fields.manifest);
      },
    ],
    [
      "a refresh switched the state to updating",
      (fields) => {
        fields.state = "updating";
      },
    ],
    [
      "a refresh is running",
      (fields) => {
        fields.refreshPromise = new Promise(() => {});
      },
    ],
    [
      "the service was disposed",
      (fields) => {
        fields.disposed = true;
      },
    ],
  ];

  it.each(changes)("does not overwrite the state when %s during the check", async (_label, change) => {
    const service = await serviceWithAddedFile();
    const fields = internals(service);

    const check = fields.updateFastFreshness();
    change(fields);
    await check;

    expect(fields.state).not.toBe("stale");
    fields.refreshPromise = undefined;
    fields.disposed = false;
    await service.dispose();
  });

  it("does not report a filesystem failure against a manifest committed meanwhile", async () => {
    const service = await serviceWithAddedFile();
    const fields = internals(service);
    vi.spyOn(fs.promises, "stat").mockRejectedValueOnce(new Error("Filesystem unavailable"));

    const check = fields.updateFastFreshness();
    fields.manifest = newerCommit(fields.manifest);
    await check;

    expect(service.snapshotStatus()).toMatchObject({ state: "ready", lastError: undefined });
    await service.dispose();
  });
});
