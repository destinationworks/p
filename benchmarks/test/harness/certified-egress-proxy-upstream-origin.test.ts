import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { test } from "node:test";
import { startCertifiedEgressProxy } from "../../src/harness/certified-egress-proxy.ts";

const model = "mini-pc/sokann-qwen-27b-cache";

async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return address.port;
}

async function close(server: Server): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
}

function modelServer(requests: IncomingMessage[]): Server {
  return createServer((request, reply) => {
    requests.push(request);
    request.resume();
    reply.writeHead(200, { "content-type": "text/event-stream" });
    reply.end(`data: ${JSON.stringify({ model })}\n\n`);
  });
}

test("an upstream path that looks like a network path never switches the forwarding origin", async () => {
  const configuredRequests: IncomingMessage[] = [];
  const otherRequests: IncomingMessage[] = [];
  const configured = modelServer(configuredRequests);
  const other = modelServer(otherRequests);
  const configuredPort = await listen(configured);
  const otherPort = await listen(other);
  const proxy = await startCertifiedEgressProxy({
    upstreamBaseUrl: `http://127.0.0.1:${configuredPort}//127.0.0.1:${otherPort}/v1`,
    expectedModel: model,
    apiKey: "canonical-key",
  });
  try {
    proxy.beginCell("network-path");
    const response = await fetch(`${proxy.baseUrl}/chat/completions`, {
      method: "POST",
      body: JSON.stringify({ model, messages: [] }),
    });
    await response.text();
    assert.equal(response.status, 200);
    proxy.endCell("network-path");
    assert.equal(otherRequests.length, 0);
    assert.equal(configuredRequests.length, 1);
    assert.equal(configuredRequests[0]?.url, `//127.0.0.1:${otherPort}/v1/chat/completions`);
    assert.equal(configuredRequests[0]?.headers.authorization, "Bearer canonical-key");
  } finally {
    await proxy.close();
    await close(configured);
    await close(other);
  }
});

test("models and chat completions keep the configured base path", async () => {
  const requests: IncomingMessage[] = [];
  const upstream = modelServer(requests);
  const port = await listen(upstream);
  const proxy = await startCertifiedEgressProxy({
    upstreamBaseUrl: `http://127.0.0.1:${port}/api/v1/`,
    expectedModel: model,
  });
  try {
    proxy.beginCell("base-path");
    await (await fetch(`${proxy.baseUrl}/models`)).text();
    await (
      await fetch(`${proxy.baseUrl}/chat/completions`, { method: "POST", body: JSON.stringify({ model }) })
    ).text();
    proxy.endCell("base-path");
    assert.deepEqual(
      requests.map((request) => `${request.method} ${request.url}`),
      ["GET /api/v1/models", "POST /api/v1/chat/completions"],
    );
  } finally {
    await proxy.close();
    await close(upstream);
  }
});
