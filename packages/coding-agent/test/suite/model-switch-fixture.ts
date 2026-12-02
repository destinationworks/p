import type { AgentTool } from "@dst0/p-agent-core";
import { expect } from "vitest";
import { PROJECT_RULE_SUPERSESSION_CUSTOM_TYPE } from "../../src/core/agent-session/project-instruction-integrity.ts";
import { createProjectInstructionController } from "../../src/core/project-instructions/index.ts";
import type { ProjectInstructionController } from "../../src/core/project-instructions/types.ts";
import type { ExtensionFactory } from "../../src/index.ts";
import { createProjectInstructionModeWorkspace } from "../project-instruction-delivery-fixture.ts";
import { createTestExtensionsResult } from "../utilities.ts";
import { createHarness, type Harness } from "./harness.ts";

export interface Deferred<T = void> {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
}

export function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

export interface CompiledModelSwitchHarnessOptions {
  /** Runs inside the compiler before it answers, with the id of the model the session is on. */
  onCompileStart?: (modelId: string) => Promise<void> | void;
  /** Return an error to make the controller's refresh reject for the session's current model. */
  refreshFailure?: (modelId: string) => Error | undefined;
  tools?: AgentTool[];
  extensionFactories?: ExtensionFactory[];
}

export interface CompiledModelSwitchHarness {
  harness: Harness;
  /** Model ids in the order the project-instruction compiler ran for them. */
  compiledModels: string[];
  getMaxConcurrentCompiles(): number;
  currentInputHash(): string;
  /** Input hashes of persisted model-refresh supersessions, oldest first. */
  modelRefreshSupersessions(): string[];
}

/**
 * Session in compiled project-instruction mode on faux-1, with faux-2 and faux-3 available. The compiler is keyed by
 * the current model id, so every model switch yields a different input hash.
 */
export async function createCompiledModelSwitchHarness(
  options: CompiledModelSwitchHarnessOptions = {},
): Promise<CompiledModelSwitchHarness> {
  const workspace = createProjectInstructionModeWorkspace();
  let activeCompiles = 0;
  let maxConcurrentCompiles = 0;
  const compiledModels: string[] = [];
  const extensionsResult = options.extensionFactories
    ? await createTestExtensionsResult(options.extensionFactories, workspace.root)
    : undefined;
  const resourceLoader = extensionsResult
    ? { ...workspace.resourceLoader, getExtensions: () => extensionsResult }
    : workspace.resourceLoader;

  const harness = await createHarness({
    tempRoot: workspace.root,
    resourceLoader,
    models: [
      { id: "faux-1", name: "Faux One" },
      { id: "faux-2", name: "Faux Two" },
      { id: "faux-3", name: "Faux Three" },
    ],
    tools: options.tools,
    completionMode: "implicit",
    projectInstructions: async (context) => {
      const modelId = () => context.getModel()?.id ?? "none";
      const controller = createProjectInstructionController({
        cwd: workspace.root,
        getContextFiles: () => workspace.resourceLoader.getAgentsFiles().agentsFiles,
        getSkills: () => workspace.resourceLoader.getSkills().skills,
        getCompilerIdentity: modelId,
        compiler: async (request, compileOptions) => {
          compiledModels.push(modelId());
          activeCompiles += 1;
          maxConcurrentCompiles = Math.max(maxConcurrentCompiles, activeCompiles);
          try {
            await options.onCompileStart?.(modelId());
            return await workspace.compiler(request, compileOptions);
          } finally {
            activeCompiles -= 1;
          }
        },
      });
      await controller.refresh();
      const failing: ProjectInstructionController = {
        state: controller.state,
        refresh: async (refreshOptions) => {
          const failure = options.refreshFailure?.(modelId());
          if (failure) throw failure;
          return controller.refresh(refreshOptions);
        },
      };
      return failing;
    },
  });

  return {
    harness,
    compiledModels,
    getMaxConcurrentCompiles: () => maxConcurrentCompiles,
    currentInputHash: () => harness.session._projectInstructions.state.current!.manifest.inputHash,
    modelRefreshSupersessions: () =>
      harness.sessionManager
        .getBranch()
        .flatMap((entry) =>
          entry.type === "custom" &&
          entry.customType === PROJECT_RULE_SUPERSESSION_CUSTOM_TYPE &&
          (entry.data as { source: string }).source === "model-refresh"
            ? [(entry.data as { inputHash: string }).inputHash]
            : [],
        ),
  };
}

/**
 * The faux provider turns an exception thrown inside a response step into an assistant error message, so
 * assertions belong after the prompt. This guards that no step failed that way.
 */
export function expectNoFailedResponseSteps(harness: Harness): void {
  const errors = harness.session.messages.flatMap((message) =>
    message.role === "assistant" && message.stopReason === "error" ? [message.errorMessage ?? "error"] : [],
  );
  expect(errors).toEqual([]);
}
