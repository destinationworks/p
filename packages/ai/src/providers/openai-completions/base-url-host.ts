/** Lowercase host name of `baseUrl`, or "" when it is not an absolute URL. */
export function baseUrlHostname(baseUrl: string): string {
  try {
    return new URL(baseUrl).hostname.toLowerCase();
  } catch {
    return "";
  }
}

/**
 * Whether `hostname` is one of `domains` or a subdomain of one. Provider detection keys on the host, so a
 * provider domain in a proxy path or inside a look-alike host such as `api.openai.com.example.net` does not count.
 */
export function isHostOrSubdomainOf(hostname: string, ...domains: string[]): boolean {
  return domains.some((domain) => hostname === domain || hostname.endsWith(`.${domain}`));
}
