import { closeSync, fchmodSync, openSync, writeFileSync } from "node:fs";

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
