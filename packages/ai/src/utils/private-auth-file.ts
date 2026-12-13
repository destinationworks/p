import { closeSync, fchmodSync, openSync, writeFileSync } from "node:fs";

/** The `p-ai` CLI keeps OAuth credentials in this file of the current directory. */
export const AUTH_FILE = "auth.json";

/**
 * Writes OAuth credentials readable by the owner only, like the coding agent's auth storage. The descriptor is
 * tightened before any content is written, so credentials never sit in a file that was created world-readable.
 */
export function writePrivateAuthFile(path: string, auth: unknown): void {
  const fd = openSync(path, "w", 0o600);
  try {
    fchmodSync(fd, 0o600);
    writeFileSync(fd, JSON.stringify(auth, null, 2), "utf-8");
  } finally {
    closeSync(fd);
  }
}

/** Saves the `p-ai` CLI credentials file. */
export function saveAuth(auth: unknown, path: string = AUTH_FILE): void {
  writePrivateAuthFile(path, auth);
}
