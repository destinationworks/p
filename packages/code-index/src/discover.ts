import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import ignore from "ignore";
import { type GlobOptions, glob, globSync } from "tinyglobby";

import { FILE_IO_CONCURRENCY, mapWithConcurrency } from "./bounded-concurrency.ts";
import { EXCLUDE_DIRS, EXCLUDE_EXTS, LANG_MAP } from "./config.ts";
import { gitignoreDirectoryPrunePatterns } from "./discover-gitignore-pruning.ts";

export interface DiscoverFilesOptions {
  maxFileSize: number;
  denyGlobs?: string[];
}

const PREVIEW_BYTES = 4096;
const SENSITIVE_DIRECTORY_NAMES = new Set([".ssh", "secrets", "credentials"]);
const SENSITIVE_FILE_NAMES = new Set([
  "id_rsa",
  "id_ed25519",
  "credentials.json",
  "service-account.json",
  ".npmrc",
  ".pypirc",
  ".netrc",
]);

// Matches a sensitive directory name as a whole, case-insensitive path segment (the last segment included).
const SENSITIVE_DIR_REGEX = new RegExp(
  `(?:^|\\/)(?:${[...SENSITIVE_DIRECTORY_NAMES].map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})(?:\\/|$)`,
  "i",
);

/**
 * Load and parse a .gitignore file.
 */
export function loadGitignore(repoPath: string): ignore.Ignore {
  return ignore().add(readGitignore(repoPath));
}

/**
 * Get git info for a repository.
 */
export function getGitInfo(repoPath: string): { branch: string; commit: string; remote: string } {
  const info = { branch: "", commit: "", remote: "" };

  try {
    info.branch = runGit(["rev-parse", "--abbrev-ref", "HEAD"], repoPath);
    info.commit = runGit(["rev-parse", "HEAD"], repoPath);
    info.remote = runGit(["remote", "get-url", "origin"], repoPath);
  } catch {
    // Not a git repo or git unavailable
  }

  return info;
}

function runGit(args: string[], cwd: string): string {
  try {
    return execSync(`git ${args.join(" ")}`, { cwd, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] }).trim();
  } catch {
    return "";
  }
}

/**
 * Find git repositories in a workspace directory.
 */
export function findRepos(workspace: string): string[] {
  const repos: string[] = [];

  try {
    for (const item of fs.readdirSync(workspace, { withFileTypes: true })) {
      if (!item.isDirectory()) continue;

      const itemPath = path.join(workspace, item.name);

      if (fs.existsSync(path.join(itemPath, ".git"))) {
        repos.push(itemPath);
      } else {
        try {
          for (const sub of fs.readdirSync(itemPath, { withFileTypes: true })) {
            if (sub.isDirectory() && fs.existsSync(path.join(itemPath, sub.name, ".git"))) {
              repos.push(path.join(itemPath, sub.name));
            }
          }
        } catch {
          // Permission error, skip
        }
      }
    }
  } catch {
    // Workspace unreadable
  }

  return repos.sort();
}

/**
 * Discover source files in a repository, respecting .gitignore and exclusion rules.
 */
export function discoverFiles(repoPath: string, maxFileSize: number): string[] {
  return discoverFilesWithOptions(repoPath, { maxFileSize });
}

/**
 * Discover source files with explicit safety options.
 */
export function discoverFilesWithOptions(repoPath: string, options: DiscoverFilesOptions): string[] {
  const gitignoreContent = readGitignore(repoPath);
  const filter: CandidateFilter = {
    canonicalRoot: fs.realpathSync(repoPath),
    gitignore: ignore().add(gitignoreContent),
    maxFileSize: options.maxFileSize,
  };
  const files = globSync(["**/*"], discoveryGlobOptions(repoPath, options, gitignoreContent));
  return files.filter((filePath) => admitsFileSync(filter, filePath)).sort();
}

/**
 * Discover source files like {@link discoverFilesWithOptions}, with asynchronous file-system calls so a large
 * repository does not block the event loop while it is scanned.
 */
export async function discoverFilesWithOptionsAsync(
  repoPath: string,
  options: DiscoverFilesOptions,
): Promise<string[]> {
  const gitignoreContent = readGitignore(repoPath);
  const filter: CandidateFilter = {
    canonicalRoot: await fs.promises.realpath(repoPath),
    gitignore: ignore().add(gitignoreContent),
    maxFileSize: options.maxFileSize,
  };
  const files = await glob(["**/*"], discoveryGlobOptions(repoPath, options, gitignoreContent));
  const admitted = await mapWithConcurrency(files, FILE_IO_CONCURRENCY, (filePath) =>
    admitsFileAsync(filter, filePath),
  );
  return files.filter((_, index) => admitted[index]).sort();
}

interface CandidateFilter {
  canonicalRoot: string;
  gitignore: ignore.Ignore;
  maxFileSize: number;
}

function readGitignore(repoPath: string): string {
  const gitignorePath = path.join(repoPath, ".gitignore");
  return fs.existsSync(gitignorePath) ? fs.readFileSync(gitignorePath, "utf-8") : "";
}

function discoveryGlobOptions(repoPath: string, options: DiscoverFilesOptions, gitignoreContent: string): GlobOptions {
  const ignorePatterns = [".gitignore"];
  for (const dir of EXCLUDE_DIRS) {
    ignorePatterns.push(dir.startsWith("*") ? `**/*${dir.slice(1)}/**` : `**/${dir}/**`);
  }
  for (const ext of EXCLUDE_EXTS) ignorePatterns.push(`**/*${ext}`);
  ignorePatterns.push(...(options.denyGlobs ?? []), ...gitignoreDirectoryPrunePatterns(gitignoreContent));
  return {
    cwd: path.resolve(repoPath),
    onlyFiles: true,
    ignore: ignorePatterns,
    absolute: true,
    dot: true,
    followSymbolicLinks: false,
    expandDirectories: false,
  };
}

function admitsFileSync(filter: CandidateFilter, filePath: string): boolean {
  try {
    const canonicalPath = fs.realpathSync(filePath);
    const fileStat = fs.statSync(canonicalPath);
    if (!admitsStat(filter, canonicalPath, fileStat)) return false;
    const fd = fs.openSync(canonicalPath, "r");
    try {
      const preview = Buffer.alloc(Math.min(PREVIEW_BYTES, fileStat.size));
      const bytesRead = fs.readSync(fd, preview, 0, preview.length, 0);
      return admitsPreview(preview.subarray(0, bytesRead));
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return false;
  }
}

async function admitsFileAsync(filter: CandidateFilter, filePath: string): Promise<boolean> {
  try {
    const canonicalPath = await fs.promises.realpath(filePath);
    const fileStat = await fs.promises.stat(canonicalPath);
    if (!admitsStat(filter, canonicalPath, fileStat)) return false;
    const handle = await fs.promises.open(canonicalPath, "r");
    try {
      const preview = Buffer.alloc(Math.min(PREVIEW_BYTES, fileStat.size));
      const { bytesRead } = await handle.read(preview, 0, preview.length, 0);
      return admitsPreview(preview.subarray(0, bytesRead));
    } finally {
      await handle.close();
    }
  } catch {
    return false;
  }
}

function admitsStat(filter: CandidateFilter, canonicalPath: string, fileStat: fs.Stats): boolean {
  const relativePath = path.relative(filter.canonicalRoot, canonicalPath);
  if (relativePath === ".." || relativePath.startsWith(`..${path.sep}`) || path.isAbsolute(relativePath)) return false;
  if (!fileStat.isFile()) return false;
  const repositoryPath = relativePath.split(path.sep).join("/");
  if (filter.gitignore.ignores(repositoryPath)) return false;
  if (isSensitivePath(repositoryPath)) return false;
  return fileStat.size <= filter.maxFileSize;
}

/** Rejects binary files, empty text and text that is mostly invalid UTF-8. */
function admitsPreview(preview: Buffer): boolean {
  if (preview.includes(0)) return false;
  const text = preview.toString("utf-8");
  if (text.trim().length === 0) return false;

  const maxReplacementChars = Math.max(1, text.length * 0.01);
  let replacementChars = 0;
  let index = text.indexOf("\uFFFD");
  while (index !== -1) {
    replacementChars++;
    if (replacementChars > maxReplacementChars) return false;
    index = text.indexOf("\uFFFD", index + 1);
  }
  return true;
}

function isSensitivePath(relativePath: string): boolean {
  if (SENSITIVE_DIR_REGEX.test(relativePath)) return true;

  const lastSlashIdx = relativePath.lastIndexOf("/");
  const basename = lastSlashIdx === -1 ? relativePath : relativePath.slice(lastSlashIdx + 1);
  const lowerBasename = basename.toLowerCase();

  if (SENSITIVE_FILE_NAMES.has(lowerBasename)) return true;
  if (lowerBasename.endsWith(".pem") || lowerBasename.endsWith(".key")) return true;
  if (lowerBasename === ".env") return true;
  if (lowerBasename.startsWith(".env.")) {
    return lowerBasename !== ".env.example" && lowerBasename !== ".env.sample" && lowerBasename !== ".env.template";
  }
  return false;
}

/**
 * Detect language from file extension.
 */
export function detectLanguage(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return LANG_MAP[ext] || "text";
}
