import { relative, resolve } from "node:path";
import { TEST_PATH_PATTERN } from "../constants.ts";
import { tokenizeShellCommands } from "../git-command-classification.ts";
import type { TaskVerificationController } from "../taskverificationcontroller.ts";

/** Normalizes a candidate path relative to the session working directory when it matches a stored test path. */
export function normalizedTestPath(self: TaskVerificationController, filePath: string | undefined): string | undefined {
  if (!filePath) return undefined;
  const normalized = relative(self.sessionManager.getCwd(), resolve(self.sessionManager.getCwd(), filePath)).replaceAll(
    "\\",
    "/",
  );
  if (
    normalized.length > 500 ||
    /[\u0000-\u001f\u007f]/u.test(normalized) ||
    normalized.startsWith("../") ||
    normalized === ".." ||
    !TEST_PATH_PATTERN.test(normalized)
  ) {
    return undefined;
  }
  return normalized;
}

/** Returns whether any path selector in a test invocation resolves to the pending test path. */
export function selectionNamesPath(
  self: TaskVerificationController,
  candidates: readonly string[],
  testPath: string,
): boolean {
  return candidates.some((candidate) => normalizedTestPath(self, candidate) === testPath);
}

/** Returns pending test paths targeted by an unsupported `npx node --test` invocation. */
export function npxNodeSelections(
  self: TaskVerificationController,
  descriptor: string,
  pending: readonly string[],
): string[] {
  for (const words of tokenizeShellCommands(descriptor)) {
    const npxIndex = words.findIndex((word) => word.split("/").pop() === "npx");
    if (npxIndex < 0) continue;
    let nodeIndex = npxIndex + 1;
    while (words[nodeIndex]?.startsWith("-")) {
      const option = words[nodeIndex]!;
      nodeIndex += ["-c", "--call", "-p", "--package"].includes(option) && !option.includes("=") ? 2 : 1;
    }
    if (words[nodeIndex]?.split("/").pop() !== "node") continue;
    const testIndex = words.indexOf("--test", nodeIndex + 1);
    if (testIndex < 0) continue;
    return pending.filter((path) =>
      words.slice(testIndex + 1).some((candidate) => normalizedTestPath(self, candidate) === path),
    );
  }
  return [];
}
