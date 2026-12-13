import { trimTrailingSlashes } from "./utils/trailing-slashes.ts";

/** Characters that mean the same in a gitignore entry and a picomatch glob. Anything else is left unpruned. */
const PRUNABLE_ENTRY = /^[\w./-]+$/;

/**
 * Turns literal entries of a repository's root `.gitignore` into glob ignore patterns, so discovery skips those
 * directories instead of walking every file inside and rejecting each one afterwards. Git never re-includes a
 * file below an ignored directory, so pruning cannot change which files discovery returns.
 *
 * Only plain entries made of letters, digits, `_`, `-`, `.` and `/` are pruned. A `.gitignore` with any negation
 * (`!`) gets no pruning. Wildcard, brace, parenthesis, escaped and whitespace entries stay with the per-file
 * gitignore check, because picomatch gives those characters glob meaning that gitignore does not.
 */
export function gitignoreDirectoryPrunePatterns(gitignoreContent: string): string[] {
  const entries = gitignoreContent
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+$/, ""))
    .filter((line) => line.length > 0 && !line.startsWith("#"));
  if (entries.some((entry) => entry.startsWith("!"))) return [];
  const patterns = new Set<string>();
  for (const entry of entries) {
    if (!PRUNABLE_ENTRY.test(entry)) continue;
    const withoutTrailingSlash = trimTrailingSlashes(entry);
    // A leading or inner slash anchors the entry to the repository root; otherwise it matches at any depth.
    const anchored = withoutTrailingSlash.includes("/");
    const relative = withoutTrailingSlash.replace(/^\/+/, "");
    if (!relative || relative.split("/").some((segment) => segment === "" || segment === "." || segment === "..")) {
      continue;
    }
    patterns.add(anchored ? `${relative}/**` : `**/${relative}/**`);
  }
  return [...patterns];
}
