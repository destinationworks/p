import { mkdtempSync, rmSync } from "node:fs";
import { request as httpRequest, type IncomingHttpHeaders, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  VOICE_TOKEN_HEADER,
  type VoiceGuardRequest,
  VoiceRequestGuard,
} from "../src/voice-server-cli/request-guard.ts";
import { VoiceServer } from "../src/voice-server-cli/voiceserver.ts";

const TOKEN = "launch-token";
const PORT = 8787;

function guardRequest(path: string, headers: VoiceGuardRequest["headers"], localPort = PORT): [VoiceGuardRequest, URL] {
  return [{ headers, socket: { localPort } }, new URL(path, "http://localhost")];
}

describe("VoiceRequestGuard", () => {
  const loopback = new VoiceRequestGuard("127.0.0.1", TOKEN);

  it("admits the page and same-origin API calls on every loopback host name", () => {
    for (const host of ["127.0.0.1:8787", "localhost:8787", "[::1]:8787"]) {
      expect(loopback.admits(...guardRequest("/", { host }))).toBe(true);
      expect(
        loopback.admits(
          ...guardRequest("/api/prompt", { host, origin: `http://${host}`, [VOICE_TOKEN_HEADER]: TOKEN }),
        ),
      ).toBe(true);
    }
  });

  it("rejects DNS-rebound or mismatched Host headers", () => {
    expect(loopback.admits(...guardRequest("/", { host: "attacker.example:8787" }))).toBe(false);
    expect(loopback.admits(...guardRequest("/", { host: "127.0.0.1:9999" }))).toBe(false);
    expect(loopback.admits(...guardRequest("/", {}))).toBe(false);
  });

  it("rejects a cross-origin or opaque Origin even with the token", () => {
    const headers = { host: "127.0.0.1:8787", [VOICE_TOKEN_HEADER]: TOKEN };
    expect(loopback.admits(...guardRequest("/api/prompt", { ...headers, origin: "http://attacker.example" }))).toBe(
      false,
    );
    expect(loopback.admits(...guardRequest("/api/prompt", { ...headers, origin: "null" }))).toBe(false);
  });

  it("requires the launch token on API and event requests", () => {
    const host = "127.0.0.1:8787";
    expect(loopback.admits(...guardRequest("/api/info", { host }))).toBe(false);
    expect(loopback.admits(...guardRequest("/api/info", { host, [VOICE_TOKEN_HEADER]: "launch-tokeX" }))).toBe(false);
    expect(loopback.admits(...guardRequest("/api/info", { host, [VOICE_TOKEN_HEADER]: "short" }))).toBe(false);
    expect(loopback.admits(...guardRequest(`/api/info?token=${TOKEN}`, { host }))).toBe(false);
    expect(loopback.admits(...guardRequest(`/events?token=${TOKEN}`, { host }))).toBe(true);
    expect(loopback.admits(...guardRequest("/events", { host }))).toBe(false);
    expect(loopback.admits(...guardRequest("/favicon.ico", { host }))).toBe(true);
  });

  it("accepts a port-less Host only on port 80", () => {
    expect(loopback.admits(...guardRequest("/", { host: "localhost" }, 80))).toBe(true);
    expect(loopback.admits(...guardRequest("/", { host: "localhost" }))).toBe(false);
  });

  it("pins a specific bind address and requires the token for its page off loopback", () => {
    const lan = new VoiceRequestGuard("192.0.2.10", TOKEN);
    expect(lan.admits(...guardRequest(`/?token=${TOKEN}`, { host: "192.0.2.10:8787" }))).toBe(true);
    expect(lan.admits(...guardRequest("/", { host: "192.0.2.10:8787" }))).toBe(false);
    expect(lan.admits(...guardRequest(`/?token=${TOKEN}`, { host: "localhost:8787" }))).toBe(false);
    expect(lan.pageUrl(8787)).toBe(`http://192.0.2.10:8787/?token=${TOKEN}`);

    const ipv6Loopback = new VoiceRequestGuard("::1", TOKEN);
    expect(ipv6Loopback.admits(...guardRequest("/", { host: "[::1]:8787" }))).toBe(true);
    expect(ipv6Loopback.pageUrl(8787)).toBe("http://[::1]:8787/");
    expect(loopback.pageUrl(8787)).toBe("http://127.0.0.1:8787/");
  });

  it("keeps a wildcard bind's token away from DNS-rebound pages", () => {
    for (const bind of ["0.0.0.0", "0", "::", "::0", "0:0:0:0:0:0:0:0"]) {
      const wildcard = new VoiceRequestGuard(bind, TOKEN);
      const rebound = { host: "attacker.example:8787", origin: "http://attacker.example:8787" };
      expect(wildcard.admits(...guardRequest("/", rebound)), bind).toBe(false);
      expect(wildcard.admits(...guardRequest("/api/info", rebound)), bind).toBe(false);
      expect(wildcard.admits(...guardRequest(`/?token=${TOKEN}`, { host: "192.0.2.10:8787" })), bind).toBe(true);
    }
    expect(new VoiceRequestGuard("0.0.0.0", TOKEN).pageUrl(8787)).toBe(`http://0.0.0.0:8787/?token=${TOKEN}`);
  });

  it("generates a distinct random token for each launch", () => {
    const first = new VoiceRequestGuard("127.0.0.1").token;
    expect(first).toMatch(/^[\w-]{43}$/);
    expect(new VoiceRequestGuard("127.0.0.1").token).not.toBe(first);
  });
});

function send(
  port: number,
  path: string,
  options: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<{ status: number; body: string; headers: IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      { host: "127.0.0.1", port, path, method: options.method ?? "GET", headers: options.headers },
      (response) => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => {
          body += chunk;
        });
        response.on("end", () => resolve({ status: response.statusCode ?? 0, body, headers: response.headers }));
      },
    );
    request.on("error", reject);
    request.end(options.body);
  });
}

/** Opens an SSE stream, reads its first chunk and disconnects. */
function openEventStream(port: number, path: string): Promise<{ status: number; firstChunk: string }> {
  return new Promise((resolve, reject) => {
    const request = httpRequest({ host: "127.0.0.1", port, path }, (response) => {
      response.setEncoding("utf8");
      response.once("data", (chunk: string) => {
        resolve({ status: response.statusCode ?? 0, firstChunk: chunk });
        request.destroy();
      });
    });
    request.on("error", reject);
    request.end();
  });
}

describe("p-voice server request admission", () => {
  let server: Server;
  let port: number;
  let cwd: string;
  const signalListeners = { SIGINT: process.listeners("SIGINT"), SIGTERM: process.listeners("SIGTERM") };

  beforeAll(async () => {
    cwd = mkdtempSync(join(tmpdir(), "p-voice-guard-"));
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    server = await new VoiceServer({ host: "127.0.0.1", port: 0, cwd, open: false, agentArgs: [] }).start();
    vi.restoreAllMocks();
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("expected a TCP address");
    port = address.port;
  });

  afterAll(async () => {
    // start() installs shutdown handlers that exit the process; remove them so they cannot outlive this file.
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
      for (const listener of process.listeners(signal)) {
        if (!signalListeners[signal].includes(listener)) process.removeListener(signal, listener);
      }
    }
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(cwd, { recursive: true, force: true });
  });

  it("blocks a cross-site prompt and a DNS-rebound page without starting the agent", async () => {
    const page = await send(port, "/");
    const token = /<meta name="p-voice-token" content="([\w-]+)"/.exec(page.body)?.[1];
    expect(page.status).toBe(200);
    expect(token).toMatch(/^[\w-]{43}$/);
    expect(page.body).not.toContain("__P_VOICE_TOKEN__");
    expect(page.headers).toMatchObject({
      "x-frame-options": "DENY",
      "content-security-policy": "frame-ancestors 'none'",
      "cache-control": "no-store",
    });

    const crossSite = await send(port, "/api/prompt", {
      method: "POST",
      headers: { origin: "http://attacker.example", "content-type": "text/plain" },
      body: JSON.stringify({ message: "run something" }),
    });
    expect(crossSite).toMatchObject({ status: 403, body: '{"error":"Forbidden"}' });
    const tokenless = await send(port, "/api/prompt", {
      method: "POST",
      headers: { origin: `http://127.0.0.1:${port}`, "content-type": "application/json" },
      body: JSON.stringify({ message: "run something" }),
    });
    expect(tokenless.status).toBe(403);
    expect((await send(port, "/", { headers: { host: `attacker.example:${port}` } })).status).toBe(403);

    const info = await send(port, "/api/info", { headers: { [VOICE_TOKEN_HEADER]: token ?? "" } });
    expect(info.status).toBe(200);
    expect(JSON.parse(info.body)).toMatchObject({ agentStarted: false, cwd });
  });

  it("streams events only with the token in the query string", async () => {
    expect((await send(port, "/events")).status).toBe(403);
    const token = /<meta name="p-voice-token" content="([\w-]+)"/.exec((await send(port, "/")).body)?.[1] ?? "";
    const events = await openEventStream(port, `/events?token=${token}`);
    expect(events.status).toBe(200);
    expect(events.firstChunk).toContain("event: status");
  });
});
