import fs from "node:fs";
import http from "node:http";
import type net from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { QdrantCollectionAdmin } from "../src/rag/qdrant-collection-admin.ts";
import { FetchQdrantRestClient } from "../src/rag/qdrant-rest-client.ts";

type ServerMode = "respond" | "reset" | "unavailable" | "hang";

interface KeepAliveServer {
  url: string;
  connections: number;
  requests: string[];
  mode: ServerMode;
  dropIdleConnections(): void;
  close(): Promise<void>;
}

const servers: KeepAliveServer[] = [];

/**
 * Behaves like Qdrant 1.18.3 on the wire: HTTP/1.1 keep-alive without a `Keep-Alive: timeout=` hint, so the
 * client cannot know when the server will drop an idle connection.
 */
async function startKeepAliveServer(): Promise<KeepAliveServer> {
  const sockets = new Set<net.Socket>();
  const server = http.createServer((request, response) => {
    state.requests.push(`${request.method} ${request.url}`);
    request.resume();
    request.on("end", () => {
      if (state.mode === "reset") {
        request.socket.resetAndDestroy();
        return;
      }
      if (state.mode === "hang") return;
      if (state.mode === "unavailable") {
        response.writeHead(503).end("unavailable");
        return;
      }
      const result = request.url?.endsWith("/exists")
        ? { exists: true }
        : request.url === "/collections"
          ? { collections: [{ name: "first" }] }
          : { status: "completed" };
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ result }));
    });
  });
  // keepAliveTimeout 0 removes Node's `Keep-Alive: timeout=` response header; the test closes idle sockets itself.
  server.keepAliveTimeout = 0;
  server.on("connection", (socket) => {
    state.connections += 1;
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as net.AddressInfo;
  const state: KeepAliveServer = {
    url: `http://127.0.0.1:${address.port}`,
    connections: 0,
    requests: [],
    mode: "respond",
    dropIdleConnections: () => {
      for (const socket of sockets) socket.destroy();
    },
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
  servers.push(state);
  return state;
}

/**
 * Continues inside an I/O (poll-phase) callback, as the service does after awaiting a Qdrant response or file
 * I/O. A request dispatched from here is written before the event loop polls again, so undici cannot see a FIN
 * that is already pending on the pooled socket.
 */
async function continueInPollPhase(): Promise<void> {
  await new Promise<void>((resolve) => fs.stat(".", () => resolve()));
}

/** Wraps the global fetch and records the error code of every failed attempt, proving the stale socket was hit. */
function recordingFetch(): { fetchImpl: typeof fetch; failedAttemptCodes: string[] } {
  const failedAttemptCodes: string[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    try {
      return await globalThis.fetch(input, init);
    } catch (error) {
      const code =
        error instanceof Error && error.cause instanceof Error ? Reflect.get(error.cause, "code") : undefined;
      failedAttemptCodes.push(String(code));
      throw error;
    }
  };
  return { fetchImpl, failedAttemptCodes };
}

function expectOneStaleConnectionFailure(failedAttemptCodes: string[]): void {
  expect(failedAttemptCodes).toHaveLength(1);
  expect(["ECONNRESET", "UND_ERR_SOCKET"]).toContain(failedAttemptCodes[0]);
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

describe("Qdrant requests on a keep-alive connection the server already closed", () => {
  it("retries the payload-index update on a fresh connection after Qdrant dropped the idle socket", async () => {
    const server = await startKeepAliveServer();
    const { fetchImpl, failedAttemptCodes } = recordingFetch();
    const client = new FetchQdrantRestClient({ url: server.url, timeoutMs: 10_000, fetch: fetchImpl });

    await expect(client.collectionExists("collection")).resolves.toEqual({ exists: true });
    await continueInPollPhase();
    server.dropIdleConnections();

    await expect(
      client.createPayloadIndex("collection", { field_name: "repoId", field_schema: "keyword" }),
    ).resolves.toBeUndefined();
    expectOneStaleConnectionFailure(failedAttemptCodes);
    expect(server.connections).toBe(2);
    expect(server.requests).toEqual([
      "GET /collections/collection/exists",
      "PUT /collections/collection/index?wait=true",
    ]);
  });

  it("retries a collection-existence check, the first request of every daemon refresh", async () => {
    const server = await startKeepAliveServer();
    const { fetchImpl, failedAttemptCodes } = recordingFetch();
    const client = new FetchQdrantRestClient({ url: server.url, timeoutMs: 10_000, fetch: fetchImpl });

    await client.collectionExists("collection");
    await continueInPollPhase();
    server.dropIdleConnections();

    await expect(client.collectionExists("collection")).resolves.toEqual({ exists: true });
    expectOneStaleConnectionFailure(failedAttemptCodes);
    expect(server.connections).toBe(2);
  });

  it("retries collection administration requests used by Qdrant garbage collection", async () => {
    const server = await startKeepAliveServer();
    const { fetchImpl, failedAttemptCodes } = recordingFetch();
    const admin = new QdrantCollectionAdmin({ url: server.url, timeoutMs: 10_000, fetch: fetchImpl });

    await admin.listCollections();
    await continueInPollPhase();
    server.dropIdleConnections();

    await expect(admin.listCollections()).resolves.toEqual(["first"]);
    expectOneStaleConnectionFailure(failedAttemptCodes);
    expect(server.connections).toBe(2);
  });

  it("gives up after three attempts and names the connection error", async () => {
    const server = await startKeepAliveServer();
    server.mode = "reset";
    const client = new FetchQdrantRestClient({ url: server.url, timeoutMs: 10_000 });

    await expect(client.collectionExists("collection")).rejects.toThrow(
      /^Qdrant GET \/collections\/collection\/exists failed after 3 attempts: fetch failed \((ECONNRESET|UND_ERR_SOCKET)\b/,
    );
    expect(server.requests).toHaveLength(3);
  });
});

describe("Qdrant transport failures that are not retried", () => {
  it("does not retry a refused connection and reports ECONNREFUSED", async () => {
    const server = await startKeepAliveServer();
    const closedUrl = server.url;
    await server.close();
    const { fetchImpl, failedAttemptCodes } = recordingFetch();
    const client = new FetchQdrantRestClient({ url: closedUrl, timeoutMs: 10_000, fetch: fetchImpl });

    await expect(client.collectionExists("collection")).rejects.toThrow(
      /^Qdrant GET \/collections\/collection\/exists failed: fetch failed \(ECONNREFUSED: connect ECONNREFUSED/,
    );
    expect(failedAttemptCodes).toEqual(["ECONNREFUSED"]);
  });

  it("does not retry an HTTP error response from either client", async () => {
    const server = await startKeepAliveServer();
    server.mode = "unavailable";
    const client = new FetchQdrantRestClient({ url: server.url, timeoutMs: 10_000 });
    const admin = new QdrantCollectionAdmin({ url: server.url, timeoutMs: 10_000 });

    await expect(client.collectionExists("collection")).rejects.toThrow("returned HTTP 503: unavailable");
    await expect(admin.listCollections()).rejects.toThrow("Qdrant GET /collections returned HTTP 503: unavailable");
    expect(server.requests).toEqual(["GET /collections/collection/exists", "GET /collections"]);
  });

  it("does not retry a request that timed out", async () => {
    const server = await startKeepAliveServer();
    server.mode = "hang";
    const { fetchImpl, failedAttemptCodes } = recordingFetch();
    const client = new FetchQdrantRestClient({ url: server.url, timeoutMs: 50, fetch: fetchImpl });

    await expect(client.collectionExists("collection")).rejects.toThrow(/exists failed: .*timeout/i);
    // Under heavy load the deadline can pass before the request reaches the server, so count client attempts.
    expect(failedAttemptCodes).toHaveLength(1);
    expect(server.requests.length).toBeLessThanOrEqual(1);
  });

  it("does not send a request when the caller cancelled before invocation", async () => {
    const server = await startKeepAliveServer();
    const client = new FetchQdrantRestClient({ url: server.url, timeoutMs: 10_000 });
    const controller = new AbortController();
    controller.abort(new Error("search cancelled"));

    await expect(
      client.scroll(
        "collection",
        { limit: 1, filter: { must: [] }, with_payload: true, with_vector: false },
        controller.signal,
      ),
    ).rejects.toThrow("failed: search cancelled");
    expect(server.requests).toHaveLength(0);
  });
});
