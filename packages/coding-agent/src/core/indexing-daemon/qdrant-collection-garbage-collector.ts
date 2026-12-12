import fs from "node:fs";
import path from "node:path";
import {
  DEFAULT_WORKSPACE_CODE_RAG_SETTINGS,
  getQdrantCollectionCreatedAt,
  QdrantCollectionAdmin,
} from "@dst0/p-code-index";
import {
  type LiveRepository,
  readCollectionProtectionSnapshot,
  readLiveRepositories,
} from "./qdrant-collection-protection.ts";

export const QDRANT_COLLECTION_GC_INTERVAL_MS = 24 * 60 * 60_000;
/** A probe that times out under load must not postpone collection for a whole day. */
export const QDRANT_COLLECTION_GC_OWNERSHIP_RETRY_MS = 15 * 60_000;

export interface QdrantCollectionGcResult {
  deleted: number;
  failed: number;
  retained: number;
  /** Repository directories removed because nothing protects them and their collections are gone. */
  removedDirectories: number;
}

/** computeRepositoryId names repository directories with a SHA-256 hex digest; nothing else is touched. */
const REPOSITORY_DIRECTORY_NAME = /^[0-9a-f]{64}$/;

interface CollectObsoleteQdrantCollectionsOptions {
  dataDirectory: string;
  collectionPrefix: string;
  collectionAdmin: Pick<QdrantCollectionAdmin, "listCollections" | "deleteCollection">;
  readLiveRepositories: () => LiveRepository[];
  canDeleteCollections?: () => boolean;
  now?: () => number;
}

interface CreateQdrantCollectionGarbageCollectorOptions {
  agentDir: string;
  collectionPrefix: string;
  qdrantUrl: string;
  getApiKey: () => string | undefined;
  isOwnedStorage: () => Promise<boolean>;
  canDeleteCollections: () => boolean;
  onLog: (level: "debug" | "error", message: string) => void;
}

export class QdrantCollectionGarbageCollector {
  private readonly collect: () => Promise<QdrantCollectionGcResult>;
  private readonly onLog?: (level: "debug" | "error", message: string) => void;
  private readonly isOwnedStorage?: () => Promise<boolean>;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private runPromise: Promise<void> | undefined;
  private stopped = false;

  constructor(
    collect: () => Promise<QdrantCollectionGcResult>,
    onLog?: (level: "debug" | "error", message: string) => void,
    isOwnedStorage?: () => Promise<boolean>,
  ) {
    this.collect = collect;
    this.onLog = onLog;
    this.isOwnedStorage = isOwnedStorage;
  }

  async start(): Promise<void> {
    if (this.stopped || this.timer) return;
    if (this.runPromise) return this.runPromise;
    let nextRunDelayMs = QDRANT_COLLECTION_GC_INTERVAL_MS;
    const operation = (async () => {
      if (this.isOwnedStorage && !(await this.isOwnedStorage())) {
        this.onLog?.("debug", "Skipping Qdrant collection GC because local storage ownership is unproven");
        nextRunDelayMs = QDRANT_COLLECTION_GC_OWNERSHIP_RETRY_MS;
        return;
      }
      if (this.stopped) return;
      const result = await this.collect();
      this.onLog?.(
        "debug",
        `Qdrant collection GC deleted ${result.deleted}, retained ${result.retained}, failed ${result.failed}, removed ${result.removedDirectories} stale repository directories`,
      );
    })()
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        this.onLog?.("error", `Qdrant collection GC failed: ${message}`);
      })
      .finally(() => {
        if (this.runPromise === operation) this.runPromise = undefined;
        this.schedule(nextRunDelayMs);
      });
    this.runPromise = operation;
    return operation;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    await this.runPromise;
  }

  private schedule(delayMs: number): void {
    if (this.stopped || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.start();
    }, delayMs);
  }
}

export function createQdrantCollectionGarbageCollector(
  options: CreateQdrantCollectionGarbageCollectorOptions,
): QdrantCollectionGarbageCollector {
  let collectionAdmin: QdrantCollectionAdmin | undefined;
  return new QdrantCollectionGarbageCollector(
    async () => {
      collectionAdmin ??= new QdrantCollectionAdmin({
        url: options.qdrantUrl,
        timeoutMs: DEFAULT_WORKSPACE_CODE_RAG_SETTINGS.searchTimeoutMs,
        apiKey: options.getApiKey(),
      });
      return collectObsoleteQdrantCollections({
        dataDirectory: path.join(options.agentDir, "code-rag"),
        collectionPrefix: options.collectionPrefix,
        collectionAdmin,
        readLiveRepositories: () => readLiveRepositories(options.agentDir),
        canDeleteCollections: options.canDeleteCollections,
      });
    },
    options.onLog,
    options.isOwnedStorage,
  );
}

export async function collectObsoleteQdrantCollections(
  options: CollectObsoleteQdrantCollectionsOptions,
): Promise<QdrantCollectionGcResult> {
  const before = readCollectionProtectionSnapshot(options.dataDirectory, options.readLiveRepositories());
  const collections = await options.collectionAdmin.listCollections();
  const after = readCollectionProtectionSnapshot(options.dataDirectory, options.readLiveRepositories());
  const protectedCollections = new Set([...before.collections, ...after.collections]);
  const now = options.now?.() ?? Date.now();
  const result: QdrantCollectionGcResult = { deleted: 0, failed: 0, retained: 0, removedDirectories: 0 };
  const snapshotsAllowDeletion = !before.refreshInProgress && !after.refreshInProgress;
  const deletedCollections = new Set<string>();
  for (const collection of collections) {
    if (protectedCollections.has(collection)) {
      result.retained += 1;
      continue;
    }
    const createdAt = getQdrantCollectionCreatedAt(collection, options.collectionPrefix);
    if (
      !snapshotsAllowDeletion ||
      !(options.canDeleteCollections?.() ?? true) ||
      createdAt === undefined ||
      now - createdAt < QDRANT_COLLECTION_GC_INTERVAL_MS
    ) {
      result.retained += 1;
      continue;
    }
    try {
      await options.collectionAdmin.deleteCollection(collection);
      deletedCollections.add(collection);
      result.deleted += 1;
    } catch {
      result.failed += 1;
      result.retained += 1;
    }
  }
  if (!snapshotsAllowDeletion || !(options.canDeleteCollections?.() ?? true)) return result;
  // A repository directory (manifest, BM25 vocabulary) outlives its collection after a remote
  // change or once its repository is disabled or removed. Collection deletion above may have taken
  // minutes, so protection is read again here; the loop below never awaits, so the daemon's own
  // registry sync and refreshes cannot interleave with it.
  const current = readCollectionProtectionSnapshot(options.dataDirectory, options.readLiveRepositories());
  if (current.refreshInProgress) return result;
  const protectedDirectories = new Set([
    ...before.protectedDirectories,
    ...after.protectedDirectories,
    ...current.protectedDirectories,
  ]);
  const remainingCollections = new Set(collections.filter((collection) => !deletedCollections.has(collection)));
  for (const [name, referenced] of current.directoryCollections) {
    if (!REPOSITORY_DIRECTORY_NAME.test(name) || protectedDirectories.has(name)) continue;
    if (referenced.some((collection) => remainingCollections.has(collection))) continue;
    const directory = path.join(options.dataDirectory, name);
    try {
      if (now - newestModificationTime(directory) < QDRANT_COLLECTION_GC_INTERVAL_MS) continue;
      fs.rmSync(directory, { recursive: true });
      result.removedDirectories += 1;
    } catch (error) {
      // Another process removing the directory first is not a failure.
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) result.failed += 1;
    }
  }
  return result;
}

/**
 * The latest modification of a directory or its direct entries. The indexer writes only flat files
 * here (manifest, checkpoint, BM25 vocabulary, spools and their temporaries); a nested writer would
 * need this to recurse.
 */
function newestModificationTime(directory: string): number {
  let newest = fs.statSync(directory).mtimeMs;
  for (const entry of fs.readdirSync(directory)) {
    newest = Math.max(newest, fs.lstatSync(path.join(directory, entry)).mtimeMs);
  }
  return newest;
}

export function hasPersistedQdrantCollections(qdrantDataDirectory: string): boolean {
  try {
    return fs
      .readdirSync(path.join(qdrantDataDirectory, "storage", "collections"), { withFileTypes: true })
      .some((entry) => entry.isDirectory());
  } catch {
    return false;
  }
}
