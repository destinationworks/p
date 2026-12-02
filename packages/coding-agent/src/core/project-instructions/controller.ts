import type { Skill } from "../skills.ts";
import { prepareProjectInstructions } from "./processor.ts";
import type {
  PreparedProjectInstructions,
  ProjectInstructionController,
  ProjectInstructionSourceInput,
  ProjectInstructionState,
} from "./types.ts";

interface CreateProjectInstructionControllerOptions {
  cwd: string;
  cacheDir?: string;
  getContextFiles(): ProjectInstructionSourceInput[];
  getSkills(): Skill[];
  compiler?: Parameters<typeof prepareProjectInstructions>[0]["compiler"];
  getCompilerIdentity?(): string;
  compilerFailureBackoffMs?: number;
}

/**
 * Create an empty or pre-populated project instruction controller state holder.
 */
export function createProjectInstructionState(current?: PreparedProjectInstructions): ProjectInstructionState {
  return { current };
}

function toAbortError(reason: unknown): Error {
  if (reason instanceof Error) return reason;
  return new Error(typeof reason === "string" && reason.length > 0 ? reason : "Project instruction refresh aborted");
}

async function waitForRefreshTurn(previous: Promise<void>, signal: AbortSignal | undefined): Promise<void> {
  if (signal?.aborted) {
    throw toAbortError(signal.reason);
  }
  if (!signal) {
    await previous;
    return;
  }

  let cleanupListener: (() => void) | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        reject(toAbortError(signal.reason));
      };
      cleanupListener = () => signal.removeEventListener("abort", onAbort);
      signal.addEventListener("abort", onAbort, { once: true });
      previous.then(resolve, resolve);
    });
  } finally {
    cleanupListener?.();
  }
}

/**
 * Create a serialized project-instruction controller so overlapping refreshes never
 * run concurrent model compilations or overwrite newer state out of order.
 */
export function createProjectInstructionController(
  options: CreateProjectInstructionControllerOptions,
): ProjectInstructionController {
  const state = createProjectInstructionState();
  let refreshChain: Promise<void> = Promise.resolve();
  let lastCompilerIdentity: string | undefined;

  return {
    state,
    async refresh(refreshOptions) {
      const previous = refreshChain;
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      refreshChain = previous.then(() => gate);

      try {
        await waitForRefreshTurn(previous, refreshOptions?.signal);
        const preserveIdentity = Boolean(
          refreshOptions?.preserveCompilerIdentity && lastCompilerIdentity !== undefined,
        );
        const compilerIdentity = preserveIdentity ? lastCompilerIdentity : options.getCompilerIdentity?.();
        const prepared = await prepareProjectInstructions({
          cwd: options.cwd,
          cacheDir: options.cacheDir,
          contextFiles: options.getContextFiles(),
          skills: options.getSkills(),
          compiler: options.compiler,
          compilerIdentity,
          compilerFailureBackoffMs: refreshOptions?.retryFailedCompilation ? 0 : options.compilerFailureBackoffMs,
          deadlineSeconds: refreshOptions?.deadlineSeconds,
          signal: refreshOptions?.signal,
        });
        if (!preserveIdentity) {
          lastCompilerIdentity = compilerIdentity;
        }
        state.current = prepared;
        return prepared;
      } finally {
        release();
      }
    },
  };
}
