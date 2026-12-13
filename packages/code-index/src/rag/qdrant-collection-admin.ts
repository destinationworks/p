import { trimTrailingSlashes } from "../utils/trailing-slashes.ts";
import { type QdrantHttpEndpoint, requestQdrantResult } from "./qdrant-http-request.ts";
import { QDRANT_PAYLOAD_INDEXES } from "./qdrant-payload-indexes.ts";
import { assertQdrantUpdateCompleted } from "./qdrant-update-result.ts";

export interface QdrantCollectionAdminOptions {
  url: string;
  timeoutMs: number;
  apiKey?: string;
  fetch?: typeof fetch;
}

interface QdrantCollectionsInfo {
  collections: Array<{ name: string }>;
}

/** Performs collection-level maintenance outside repository search operations. */
export class QdrantCollectionAdmin {
  private readonly endpoint: QdrantHttpEndpoint;

  constructor(options: QdrantCollectionAdminOptions) {
    this.endpoint = {
      baseUrl: trimTrailingSlashes(options.url),
      timeoutMs: options.timeoutMs,
      apiKey: options.apiKey,
      fetchImpl: options.fetch ?? globalThis.fetch,
    };
  }

  async listCollections(): Promise<string[]> {
    const result = await this.request<QdrantCollectionsInfo>("GET", "/collections");
    return result.collections.map((collection) => collection.name);
  }

  async createPayloadIndexes(collection: string): Promise<void> {
    for (const index of QDRANT_PAYLOAD_INDEXES) {
      const result = await this.request<unknown>("PUT", `${this.collectionPath(collection)}/index?wait=true`, index);
      assertQdrantUpdateCompleted(result, "payload index update");
    }
  }

  async deleteCollection(collection: string): Promise<void> {
    await this.request("DELETE", this.collectionPath(collection));
  }

  private collectionPath(collection: string): string {
    return `/collections/${encodeURIComponent(collection)}`;
  }

  private async request<T>(method: string, requestPath: string, body?: unknown): Promise<T> {
    return requestQdrantResult<T>(this.endpoint, method, requestPath, body);
  }
}
