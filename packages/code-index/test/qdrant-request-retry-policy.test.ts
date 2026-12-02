import { describe, expect, it, vi } from "vitest";
import { QdrantCollectionAdmin } from "../src/rag/qdrant-collection-admin.ts";
import { FetchQdrantRestClient } from "../src/rag/qdrant-rest-client.ts";

const SCROLL_REQUEST = { limit: 1, filter: { must: [] }, with_payload: true as const, with_vector: false as const };

function connectionError(code: string, message = `socket ${code}`): TypeError {
  return new TypeError("fetch failed", { cause: Object.assign(new Error(message), { code }) });
}

function completed(): Response {
  return Response.json({ result: { status: "completed" } });
}

function clientWith(
  fetchImpl: (input: string | URL | Request, init?: RequestInit) => Promise<Response>,
  timeoutMs = 10_000,
) {
  return new FetchQdrantRestClient({
    url: "http://127.0.0.1:6333",
    apiKey: "test-key",
    timeoutMs,
    fetch: fetchImpl as unknown as typeof fetch,
  });
}

describe("Qdrant request retry policy", () => {
  it.each(["ECONNRESET", "EPIPE", "UND_ERR_SOCKET"])("retries once after a stale-connection %s", async (code) => {
    const fetchImpl = vi.fn().mockRejectedValueOnce(connectionError(code)).mockResolvedValueOnce(completed());

    await expect(
      clientWith(fetchImpl).createPayloadIndex("collection", { field_name: "repoId", field_schema: "keyword" }),
    ).resolves.toBeUndefined();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it.each(["ECONNREFUSED", "ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT"])(
    "does not retry %s, which does not prove a closed idle connection",
    async (code) => {
      const fetchImpl = vi.fn().mockRejectedValue(connectionError(code));

      await expect(clientWith(fetchImpl).collectionExists("collection")).rejects.toThrow(
        `Qdrant GET /collections/collection/exists failed: fetch failed (${code}: socket ${code})`,
      );
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    },
  );

  it("succeeds on the third attempt", async () => {
    const fetchImpl = vi
      .fn()
      .mockRejectedValueOnce(connectionError("ECONNRESET"))
      .mockRejectedValueOnce(connectionError("UND_ERR_SOCKET"))
      .mockResolvedValueOnce(Response.json({ result: { exists: true } }));

    await expect(clientWith(fetchImpl).collectionExists("collection")).resolves.toEqual({ exists: true });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("reports how many attempts ran when a retry fails differently", async () => {
    const fetchImpl = vi
      .fn()
      .mockRejectedValueOnce(connectionError("ECONNRESET"))
      .mockRejectedValueOnce(connectionError("ECONNREFUSED", "connect ECONNREFUSED 127.0.0.1:6333"));

    await expect(clientWith(fetchImpl).collectionExists("collection")).rejects.toThrow(
      "failed after 2 attempts: fetch failed (ECONNREFUSED: connect ECONNREFUSED 127.0.0.1:6333)",
    );
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("resends the same body, headers and deadline signal on a retry", async () => {
    const fetchImpl = vi.fn().mockRejectedValueOnce(connectionError("ECONNRESET")).mockResolvedValueOnce(completed());

    await clientWith(fetchImpl).upsert("collection", {
      wait: true,
      points: [
        { id: "point", vector: { dense: [0.5], sparse: { indices: [1], values: [1] } }, payload: { path: "a.ts" } },
      ],
    });

    const [[firstUrl, first], [secondUrl, second]] = fetchImpl.mock.calls as Array<[string, RequestInit]>;
    expect(secondUrl).toBe(firstUrl);
    expect(firstUrl).toBe("http://127.0.0.1:6333/collections/collection/points?wait=true");
    expect(second.method).toBe("PUT");
    expect(second.body).toBe(first.body);
    expect(JSON.parse(String(second.body))).toEqual({
      points: [
        { id: "point", vector: { dense: [0.5], sparse: { indices: [1], values: [1] } }, payload: { path: "a.ts" } },
      ],
    });
    expect(second.headers).toEqual({ "Content-Type": "application/json", "api-key": "test-key" });
    expect(second.signal).toBe(first.signal);
  });

  it("does not retry once the request deadline has passed", async () => {
    const fetchImpl = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      await new Promise<void>((resolve) => init?.signal?.addEventListener("abort", () => resolve(), { once: true }));
      throw connectionError("ECONNRESET", "read ECONNRESET");
    });

    await expect(clientWith(fetchImpl, 20).collectionExists("collection")).rejects.toThrow(
      "Qdrant GET /collections/collection/exists failed: fetch failed (ECONNRESET: read ECONNRESET)",
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("does not retry when the caller cancelled while the stale connection failed", async () => {
    const controller = new AbortController();
    const fetchImpl = vi.fn(async () => {
      controller.abort(new Error("search cancelled"));
      throw connectionError("ECONNRESET", "read ECONNRESET");
    });

    await expect(clientWith(fetchImpl).scroll("collection", SCROLL_REQUEST, controller.signal)).rejects.toThrow(
      "failed: fetch failed (ECONNRESET: read ECONNRESET)",
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("keeps the original fetch error as the cause", async () => {
    const original = connectionError("ECONNREFUSED");
    const fetchImpl = vi.fn().mockRejectedValue(original);

    const failure = await clientWith(fetchImpl)
      .collectionExists("collection")
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).cause).toBe(original);
  });
});

describe("Qdrant fetch failure messages", () => {
  function adminWith(error: unknown): { admin: QdrantCollectionAdmin; fetchImpl: ReturnType<typeof vi.fn> } {
    const fetchImpl = vi.fn().mockRejectedValue(error);
    const admin = new QdrantCollectionAdmin({
      url: "http://127.0.0.1:6333",
      timeoutMs: 10_000,
      fetch: fetchImpl as unknown as typeof fetch,
    });
    return { admin, fetchImpl };
  }

  it("names a cause that carries no error code and does not retry it", async () => {
    const { admin, fetchImpl } = adminWith(new TypeError("fetch failed", { cause: new Error("certificate rejected") }));

    await expect(admin.listCollections()).rejects.toThrow(
      "Qdrant GET /collections failed: fetch failed (certificate rejected)",
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("keeps the plain message when the cause is not an error", async () => {
    const { admin } = adminWith(new TypeError("fetch failed", { cause: "socket gone" }));

    await expect(admin.listCollections()).rejects.toThrow(/^Qdrant GET \/collections failed: fetch failed$/);
  });

  it("reports a thrown non-error value as text", async () => {
    const { admin, fetchImpl } = adminWith("socket unavailable");

    await expect(admin.deleteCollection("collection")).rejects.toThrow(
      "Qdrant DELETE /collections/collection failed: socket unavailable",
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
