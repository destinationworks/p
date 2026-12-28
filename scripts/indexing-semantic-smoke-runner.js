import path from "node:path";
import { fileURLToPath } from "node:url";

import { runBoundedProcessCommand } from "./bounded-process-command.js";

const SMOKE_SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "smoke-code-index.js");
const SMOKE_TIMEOUT_MS = 30 * 60 * 1000;
export const TRANSIENT_EMBEDDING_UNAVAILABLE_EXIT_CODE = 75;

export async function runRealSemanticSearchSmoke(environment, options = {}) {
  console.log("Running real semantic-search verification");
  const result = await runBoundedProcessCommand(process.execPath, [options.scriptPath ?? SMOKE_SCRIPT], {
    env: { ...process.env, ...environment },
    timeout: options.timeoutMs ?? SMOKE_TIMEOUT_MS,
    maxBuffer: 8 * 1024 * 1024,
  });
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.status !== 0) {
    const error = new Error(`Semantic-search smoke exited with status ${result.status}`);
    error.exitCode = result.status;
    throw error;
  }
  return result;
}

/**
 * Runs the semantic-search smoke before the code-indexing service starts. A fresh install fails on a
 * failed smoke unless the smoke exits with TRANSIENT_EMBEDDING_UNAVAILABLE_EXIT_CODE (transient
 * memory or remote GPU unavailability). When reinstall.sh is restoring a runtime that already passed
 * this smoke at its own install (P_INDEXING_RESTORING_VERIFIED_RUNTIME=1), the failure is reported
 * and the service starts anyway, so a transient condition cannot leave indexing stopped.
 */
export async function verifySemanticSearchBeforeStart(environment, options = {}) {
  try {
    return await runRealSemanticSearchSmoke(environment, options);
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "exitCode" in error &&
      error.exitCode === TRANSIENT_EMBEDDING_UNAVAILABLE_EXIT_CODE
    ) {
      console.warn(
        `${error instanceof Error ? error.message : String(error)} due to transient embedding backend unavailability; starting the code-indexing service anyway.`,
      );
      return undefined;
    }
    if ((options.env ?? process.env).P_INDEXING_RESTORING_VERIFIED_RUNTIME !== "1") throw error;
    console.warn(
      `${error instanceof Error ? error.message : String(error)} while restoring a previously verified runtime; starting its code-indexing service anyway.`,
    );
    return undefined;
  }
}
