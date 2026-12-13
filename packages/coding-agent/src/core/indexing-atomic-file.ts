import fs from "node:fs";

/**
 * Writes `data` to `temporaryPath` and renames it over `filePath`. A failed write (disk full) or rename
 * removes the temporary file, and the caller always gets the original error, even if that removal fails too.
 */
export function writeFileThroughTemporary(filePath: string, temporaryPath: string, data: string, mode: number): void {
  try {
    fs.writeFileSync(temporaryPath, data, { mode });
    fs.renameSync(temporaryPath, filePath);
  } catch (error) {
    try {
      fs.rmSync(temporaryPath, { force: true });
    } catch {
      // The original failure is what the caller must see; a leftover is removed by the daemon-start sweep.
    }
    throw error;
  }
}
