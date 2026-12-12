import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { collectObsoleteQdrantCollections } from "../../src/core/indexing-daemon/qdrant-collection-garbage-collector.ts";

export const DAY_MS = 24 * 60 * 60_000;
export const NOW = Date.UTC(2026, 10, 21, 0, 0, 0);
const PREFIX = "p_code_chunks";
const temporaryDirectories: string[] = [];

export function removeTemporaryDirectories(): void {
  for (const directory of temporaryDirectories.splice(0)) fs.rmSync(directory, { force: true, recursive: true });
}

export function createTemporaryDirectory(prefix: string): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temporaryDirectories.push(directory);
  return directory;
}

/** A repository directory name as computeRepositoryId produces it: 64 hex characters. */
export function repositoryId(character: string): string {
  return character.repeat(64);
}

export function collection(repositoryHash: string, ageDays: number, suffix: string): string {
  return `${PREFIX}_${repositoryHash.repeat(16)}_${(NOW - ageDays * DAY_MS).toString(36)}-${suffix}`;
}

export interface RepositoryDirectoryFixture {
  manifest?: { collection: string; root: string; updatedAt?: string };
  checkpoint?: { collection: string; root: string };
  ageDays: number;
}

/** Writes a repository directory like the indexer does (manifest, BM25 vocabulary) and ages it. */
export function writeRepositoryDirectory(
  dataDirectory: string,
  name: string,
  fixture: RepositoryDirectoryFixture,
): string {
  const directory = path.join(dataDirectory, name);
  fs.mkdirSync(directory, { recursive: true });
  if (fixture.manifest) fs.writeFileSync(path.join(directory, "manifest.json"), JSON.stringify(fixture.manifest));
  if (fixture.checkpoint) {
    fs.writeFileSync(path.join(directory, "rebuild-checkpoint.json"), JSON.stringify(fixture.checkpoint));
  }
  fs.writeFileSync(path.join(directory, "bm25-generation.json"), "{}");
  age(directory, fixture.ageDays);
  return directory;
}

export function age(directory: string, ageDays: number): void {
  const time = new Date(NOW - ageDays * DAY_MS);
  for (const entry of fs.readdirSync(directory)) fs.utimesSync(path.join(directory, entry), time, time);
  fs.utimesSync(directory, time, time);
}

export type LiveRepositories = Array<{ root: string; repositoryId: string | undefined }>;

export async function collect(
  dataDirectory: string,
  collections: string[],
  live: LiveRepositories | (() => LiveRepositories),
  options: { canDeleteCollections?: () => boolean; deleteCollection?: (name: string) => Promise<void> } = {},
) {
  const deleted: string[] = [];
  const result = await collectObsoleteQdrantCollections({
    dataDirectory,
    collectionPrefix: PREFIX,
    now: () => NOW,
    readLiveRepositories: typeof live === "function" ? live : () => live,
    canDeleteCollections: options.canDeleteCollections,
    collectionAdmin: {
      listCollections: async () => collections,
      deleteCollection: async (name) => {
        await options.deleteCollection?.(name);
        deleted.push(name);
      },
    },
  });
  return { deleted, result };
}
