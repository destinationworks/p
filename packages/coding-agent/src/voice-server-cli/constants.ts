import { readFileSync } from "node:fs";

export const DEFAULT_HOST = "127.0.0.1";

export const DEFAULT_PORT = 8787;

export const MAX_JSON_BYTES = 1024 * 1024;

const VOICE_PAGE_TEMPLATE = readFileSync(new URL("./voice-page.html", import.meta.url), "utf8");

/** The voice page with this launch's API token; the token is base64url, so it is safe in the HTML attribute. */
export function renderVoicePage(token: string): string {
  return VOICE_PAGE_TEMPLATE.replace("__P_VOICE_TOKEN__", token);
}
