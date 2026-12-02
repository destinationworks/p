import fs from "node:fs";
import path from "node:path";
import { FILE_IO_CONCURRENCY, mapWithConcurrency } from "../../../bounded-concurrency.ts";
import { discoverFilesWithOptionsAsync } from "../../../discover.ts";
import type { IndexManifest, RagStatus } from "../../types.ts";
import { normalizeRepositoryPath, safeErrorMessage } from "../helpers.ts";
import type { WorkspaceCodeRagService } from "../workspacecoderagservice.ts";

/** States a freshness check may replace; any other state was set by a refresh, a failure or configuration. */
const FRESHNESS_OWNED_STATES = new Set<RagStatus["state"]>(["ready", "stale", "partial"]);

export async function do_updateFastFreshness(self: WorkspaceCodeRagService): Promise<void> {
  const manifest = self.manifest;
  if (!manifest || self.state === "unavailable" || self.state === "disabled") return;
  const version = committedManifestVersion(manifest);
  let staleReason: string | undefined;
  try {
    await fs.promises.stat(self.workspaceRoot);
    staleReason = await fastStaleReason(self.workspaceRoot, manifest, self.settings.maxFileBytes);
  } catch (error) {
    if (!freshnessResultApplies(self, version)) return;
    self.state = "unavailable";
    self.lastError = self.errorInfo("RAG_BACKEND_UNAVAILABLE", safeErrorMessage(error));
    return;
  }
  if (!freshnessResultApplies(self, version)) return;
  if (staleReason) {
    self.state = "stale";
    self.staleReason = staleReason;
    return;
  }
  self.state = manifest.state;
  self.staleReason = undefined;
}

function committedManifestVersion(manifest: IndexManifest): string {
  return `${manifest.generation}\0${manifest.updatedAt}`;
}

/**
 * The scan awaits file-system calls, so the service may change underneath it. Its result still applies when no
 * refresh runs, the service is live, the state is one a freshness check owns, and the committed manifest is the
 * one it scanned. Comparing the committed version instead of the object lets concurrent searches, which each
 * reload the same manifest from disk, share one valid result.
 */
function freshnessResultApplies(self: WorkspaceCodeRagService, version: string): boolean {
  return (
    !self.disposed &&
    !self.refreshPromise &&
    self.manifest !== undefined &&
    committedManifestVersion(self.manifest) === version &&
    FRESHNESS_OWNED_STATES.has(self.state)
  );
}

/** Compares the discovered file set, sizes and modification times with the manifest; returns why it is stale. */
async function fastStaleReason(
  root: string,
  manifest: IndexManifest,
  maxFileBytes: number,
): Promise<string | undefined> {
  const files = await discoverFilesWithOptionsAsync(root, { maxFileSize: maxFileBytes });
  if (files.length !== Object.keys(manifest.files).length) return "The indexed file set changed";
  const relativePaths = files.map((absPath) => normalizeRepositoryPath(path.relative(root, absPath)));
  const changed = await mapWithConcurrency(files, FILE_IO_CONCURRENCY, async (absPath, index) => {
    const entry = manifest.files[relativePaths[index]];
    if (!entry) return true;
    try {
      const stat = await fs.promises.stat(absPath);
      return entry.size !== stat.size || entry.mtimeMs !== stat.mtimeMs;
    } catch (error) {
      // A file deleted after discovery listed it is a change, not an unavailable file system.
      if (error instanceof Error && Reflect.get(error, "code") === "ENOENT") return true;
      throw error;
    }
  });
  const firstChanged = changed.indexOf(true);
  return firstChanged === -1 ? undefined : `File changed: ${relativePaths[firstChanged]}`;
}
