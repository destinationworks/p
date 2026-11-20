export interface QdrantHttpEndpoint {
  baseUrl: string;
  timeoutMs: number;
  apiKey?: string;
  fetchImpl: typeof fetch;
}

/**
 * Qdrant 1.18.3 closes an idle keep-alive connection after about 5 seconds and sends no `Keep-Alive: timeout=`
 * hint. When the event loop is busy past that point (for example, during the synchronous freshness scan of a
 * large repository), undici writes the next request onto the closed pooled socket and fails with ECONNRESET,
 * EPIPE or "other side closed" (UND_ERR_SOCKET). These codes mean the connection broke before any response
 * arrived. Every Qdrant request this package sends is safe to repeat: point IDs are deterministic, and index
 * creation and deletion are idempotent. If a collection creation was applied before its connection broke, the
 * repeat answers HTTP 409 and the call fails, as the lost response made it fail before.
 */
const STALE_CONNECTION_ERROR_CODES = new Set(["ECONNRESET", "EPIPE", "UND_ERR_SOCKET"]);
const MAX_ATTEMPTS = 3;

/** Sends one Qdrant REST request and returns its `result`, retrying when a pooled connection was stale. */
export async function requestQdrantResult<T>(
  endpoint: QdrantHttpEndpoint,
  method: string,
  requestPath: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const timeoutSignal = AbortSignal.timeout(endpoint.timeoutMs);
  const requestSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (endpoint.apiKey) headers["api-key"] = endpoint.apiKey;
  const init: RequestInit = {
    method,
    headers: Object.keys(headers).length > 0 ? headers : undefined,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: requestSignal,
  };
  let response: Response;
  for (let attempt = 1; ; attempt++) {
    try {
      response = await endpoint.fetchImpl(`${endpoint.baseUrl}${requestPath}`, init);
      break;
    } catch (error) {
      if (attempt < MAX_ATTEMPTS && !requestSignal.aborted && isStaleConnectionError(error)) continue;
      const attempts = attempt > 1 ? ` after ${attempt} attempts` : "";
      throw new Error(`Qdrant ${method} ${requestPath} failed${attempts}: ${describeFetchError(error)}`, {
        cause: error,
      });
    }
  }
  const responseText = await response.text();
  if (!response.ok) {
    throw new Error(`Qdrant ${method} ${requestPath} returned HTTP ${response.status}: ${responseText.slice(0, 500)}`);
  }
  let decoded: unknown;
  try {
    decoded = JSON.parse(responseText);
  } catch (error) {
    throw new Error(`Qdrant ${method} ${requestPath} returned invalid JSON`, { cause: error });
  }
  if (!decoded || typeof decoded !== "object" || Array.isArray(decoded) || !("result" in decoded)) {
    throw new Error(`Qdrant ${method} ${requestPath} returned a response without a result`);
  }
  return (decoded as { result: T }).result;
}

function errorCode(error: unknown): string | undefined {
  const code = error instanceof Error ? Reflect.get(error, "code") : undefined;
  return typeof code === "string" ? code : undefined;
}

function isStaleConnectionError(error: unknown): boolean {
  const code = error instanceof Error ? errorCode(error.cause) : undefined;
  return code !== undefined && STALE_CONNECTION_ERROR_CODES.has(code);
}

/** undici reports every transport failure as "fetch failed"; the cause holds the socket error that explains it. */
function describeFetchError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  if (!(error.cause instanceof Error)) return error.message;
  const code = errorCode(error.cause);
  return `${error.message} (${code ? `${code}: ` : ""}${error.cause.message})`;
}
