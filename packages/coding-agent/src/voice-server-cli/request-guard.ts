import { randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";

/** Header that carries the per-launch token on API requests from the served voice page. */
export const VOICE_TOKEN_HEADER = "x-p-voice-token";

const LOOPBACK_HOSTS = ["127.0.0.1", "localhost", "[::1]"];
const WILDCARD_HOSTS = new Set(["0", "0.0.0.0", "[::]", "[::0]", "[0:0:0:0:0:0:0:0]"]);

/** The parts of an incoming request the guard inspects. */
export interface VoiceGuardRequest {
  headers: IncomingHttpHeaders;
  socket: { localPort?: number };
}

/**
 * Admits only requests made by the voice page this server served. The Host header must name the bound address,
 * which defeats DNS rebinding, a browser Origin must match that Host, and API and event requests must present the
 * per-launch token embedded in the page. A page on another origin can read neither the token nor any API response,
 * so it cannot send prompts to the agent. Off loopback (and for a wildcard bind, whose Host cannot be checked) the
 * page itself also requires the token, so only someone given the printed URL can load it.
 */
export class VoiceRequestGuard {
  readonly token: string;
  private readonly host: string;
  private readonly hostNames: readonly string[] | undefined;
  private readonly pageNeedsToken: boolean;

  constructor(boundHost: string, token: string = randomBytes(32).toString("base64url")) {
    this.token = token;
    const lower = boundHost.toLowerCase();
    this.host = lower.includes(":") && !lower.startsWith("[") ? `[${lower}]` : lower;
    if (WILDCARD_HOSTS.has(this.host)) this.hostNames = undefined;
    else this.hostNames = LOOPBACK_HOSTS.includes(this.host) ? LOOPBACK_HOSTS : [this.host];
    this.pageNeedsToken = !LOOPBACK_HOSTS.includes(this.host);
  }

  /** The URL to print or open: it carries the token whenever the page requires it. */
  pageUrl(port: number): string {
    return `http://${this.host}:${port}/${this.pageNeedsToken ? `?token=${this.token}` : ""}`;
  }

  admits(request: VoiceGuardRequest, url: URL): boolean {
    const host = request.headers.host?.toLowerCase();
    if (!host || !this.hostAllowed(host, request.socket.localPort)) return false;
    const origin = request.headers.origin;
    if (origin !== undefined && origin.toLowerCase() !== `http://${host}`) return false;
    const isPage = url.pathname === "/";
    if (!isPage && url.pathname !== "/events" && !url.pathname.startsWith("/api/")) return true;
    if (isPage && !this.pageNeedsToken) return true;
    const header = request.headers[VOICE_TOKEN_HEADER];
    // A page load and EventSource cannot send headers, so only they may carry the token in the query string.
    const presented =
      typeof header === "string" ? header : isPage || url.pathname === "/events" ? url.searchParams.get("token") : null;
    return presented !== null && tokensEqual(presented, this.token);
  }

  private hostAllowed(host: string, port: number | undefined): boolean {
    if (!this.hostNames) return true;
    return this.hostNames.some((name) => host === `${name}:${port}` || (port === 80 && host === name));
  }
}

function tokensEqual(presented: string, expected: string): boolean {
  const left = Buffer.from(presented);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}
