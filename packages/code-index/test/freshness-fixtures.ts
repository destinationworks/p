import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { WorkspaceCodeRagService } from "../src/rag/service.ts";
import { FakeVectorStore } from "./fake-vector-store.ts";

const temporaryDirectories: string[] = [];

/** A canonical temporary directory (macOS resolves /var to /private/var), removed by `removeTemporaryRepositories`. */
export function temporaryRepository(): string {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "p-freshness-")));
  temporaryDirectories.push(directory);
  return directory;
}

export function removeTemporaryRepositories(): void {
  for (const directory of temporaryDirectories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
}

export function writeRepositoryFile(root: string, relativePath: string, content: string | Buffer): void {
  const filePath = path.join(root, relativePath);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
}

/** A service over `root` with a fake vector store and embeddings, indexed once. */
export async function indexedService(root: string): Promise<WorkspaceCodeRagService> {
  const service = new WorkspaceCodeRagService({
    workspaceRoot: root,
    dataDirectory: path.join(temporaryRepository(), "data"),
    vectorStore: new FakeVectorStore(),
    embeddingProvider: {
      dim: 1024,
      encode: async (texts: string[]) => texts.map(() => new Float32Array(1024)),
      encodeQuery: async () => new Float32Array(1024),
    },
    manageLocalBackends: false,
    settings: {
      preparationWorkerMemoryBytes: 1024 * 1024,
      preparationMemoryReserveBytes: 1024 * 1024,
    },
  });
  await service.refresh();
  return service;
}

/** Records whether an event-loop turn (a check-phase callback) ran before the awaited work finished. */
export async function eventLoopOrder(work: () => Promise<unknown>): Promise<string[]> {
  const order: string[] = [];
  setImmediate(() => order.push("event loop turn"));
  await work();
  order.push("work finished");
  return order;
}
