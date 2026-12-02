import type { AgentTool } from "@dst0/p-agent-core";
import { fauxAssistantMessage, fauxToolCall } from "@dst0/p-ai";
import { Type } from "typebox";
import { afterEach, describe, expect, it } from "vitest";
import { PROJECT_RULE_SUPERSESSION_CUSTOM_TYPE } from "../../../src/core/agent-session/project-instruction-integrity.ts";
import { createProjectInstructionController } from "../../../src/core/project-instructions/index.ts";
import {
  cleanupProjectInstructionModeWorkspaces,
  createProjectInstructionModeWorkspace,
} from "../../project-instruction-delivery-fixture.ts";
import { createHarness } from "../harness.ts";

function deferred<T = void>(): {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
} {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("model switch prompt preservation and compiler serialization", () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
    cleanupProjectInstructionModeWorkspaces();
  });

  async function setupCompiledHarness(options?: {
    onCompileStart?: (modelId: string) => Promise<void> | void;
    tools?: AgentTool[];
  }) {
    const workspace = createProjectInstructionModeWorkspace();
    let activeCompiler = 0;
    let maxConcurrentCompiles = 0;
    const compiledModels: string[] = [];

    const harness = await createHarness({
      tempRoot: workspace.root,
      resourceLoader: workspace.resourceLoader,
      models: [
        { id: "faux-1", name: "Faux One" },
        { id: "faux-2", name: "Faux Two" },
      ],
      tools: options?.tools,
      completionMode: "implicit",
      projectInstructions: async (context) => {
        const controller = createProjectInstructionController({
          cwd: workspace.root,
          getContextFiles: () => workspace.resourceLoader.getAgentsFiles().agentsFiles,
          getSkills: () => workspace.resourceLoader.getSkills().skills,
          getCompilerIdentity: () => context.getModel()?.id ?? "none",
          compiler: async (request, compileOptions) => {
            const modelId = context.getModel()?.id ?? "none";
            compiledModels.push(modelId);
            activeCompiler += 1;
            maxConcurrentCompiles = Math.max(maxConcurrentCompiles, activeCompiler);
            try {
              await options?.onCompileStart?.(modelId);
              return await workspace.compiler(request, compileOptions);
            } finally {
              activeCompiler -= 1;
            }
          },
        });
        await controller.refresh();
        return controller;
      },
    });
    cleanups.push(() => harness.cleanup());
    return {
      workspace,
      harness,
      compiledModels,
      getMaxConcurrentCompiles: () => maxConcurrentCompiles,
    };
  }

  it("preserves runtime prompt sections across idle model switches after a turn", async () => {
    const { harness } = await setupCompiledHarness();
    const faux2 = harness.getModel("faux-2")!;
    harness.setResponses([fauxAssistantMessage("turn 1 done")]);

    await harness.session.prompt("Inspect repository status");
    const firstHash = harness.session._projectInstructions.state.current!.manifest.inputHash;
    expect(harness.session.systemPrompt).toContain("<session_state_protocol>");
    expect(harness.session.systemPrompt).toContain("<subagent_profiles>");

    await harness.session.setModel(faux2);
    const secondHash = harness.session._projectInstructions.state.current!.manifest.inputHash;
    expect(secondHash).not.toBe(firstHash);
    expect(harness.session.systemPrompt).toContain(secondHash);
    expect(harness.session.systemPrompt).toContain("<session_state_protocol>");
    expect(harness.session.systemPrompt).toContain("<subagent_profiles>");

    harness.session.setActiveToolsByName(harness.session.getActiveToolNames());
    expect(harness.session.systemPrompt).toContain("<session_state_protocol>");
    expect(harness.session.systemPrompt).toContain("<subagent_profiles>");
  });

  it("defers compiler refresh and preserves turn state when switching models mid-turn", async () => {
    let noopExecuted = 0;
    const noopTool: AgentTool = {
      name: "noop",
      label: "Noop",
      description: "No-op tool",
      parameters: Type.Object({}),
      execute: async () => {
        noopExecuted += 1;
        return { content: [{ type: "text", text: "ok" }], details: {} };
      },
    };
    const { harness, compiledModels } = await setupCompiledHarness({ tools: [noopTool] });
    const faux2 = harness.getModel("faux-2")!;
    const initialHash = harness.session._projectInstructions.state.current!.manifest.inputHash;
    const initialCompiledCount = compiledModels.length;

    let midTurnSystemPrompt = "";
    const observedModels: string[] = [];
    harness.setResponses([
      async (context, _opts, _state, model) => {
        observedModels.push(model.id);
        await harness.session.setModel(faux2);
        // Mid-turn model switch must NOT trigger model-keyed compilation or wipe systemPrompt.
        expect(compiledModels.length).toBe(initialCompiledCount);
        expect(harness.session.systemPrompt).toContain("<session_state_protocol>");
        expect(harness.session.systemPrompt).toContain("<subagent_profiles>");
        expect(context.systemPrompt).toContain("<session_state_protocol>");
        midTurnSystemPrompt = harness.session.systemPrompt;
        return fauxAssistantMessage(fauxToolCall("noop", {}), { stopReason: "toolUse" });
      },
      (context, _opts, _state, model) => {
        observedModels.push(model.id);
        expect(compiledModels.length).toBe(initialCompiledCount);
        expect(context.systemPrompt).toContain("<session_state_protocol>");
        expect(context.systemPrompt).toContain("<subagent_profiles>");
        return fauxAssistantMessage("done");
      },
    ]);

    await harness.session.prompt("Answer concisely");

    expect(observedModels).toEqual(["faux-1", "faux-2"]);
    expect(noopExecuted).toBe(1);
    expect(midTurnSystemPrompt).toContain(initialHash);
    // Once the turn finishes idle, the deferred model-keyed refresh completes safely.
    const postTurnHash = harness.session._projectInstructions.state.current!.manifest.inputHash;
    expect(postTurnHash).not.toBe(initialHash);
    expect(compiledModels).toEqual(["faux-1", "faux-2"]);
    expect(harness.session.systemPrompt).toContain(postTurnHash);
    expect(harness.session.systemPrompt).toContain("<session_state_protocol>");
    expect(harness.session.systemPrompt).toContain("<subagent_profiles>");
    const supersessions = harness.sessionManager
      .getBranch()
      .filter((entry) => entry.type === "custom" && entry.customType === PROJECT_RULE_SUPERSESSION_CUSTOM_TYPE);
    expect(supersessions.length).toBeGreaterThanOrEqual(1);
  });

  it("blocks new prompts until an in-flight model switch refresh completes", async () => {
    const compileEntered = deferred();
    const releaseCompile = deferred();
    const events: string[] = [];
    const { harness } = await setupCompiledHarness({
      onCompileStart: async (modelId) => {
        if (modelId === "faux-2") {
          events.push("compile:start:faux-2");
          compileEntered.resolve();
          await releaseCompile.promise;
          events.push("compile:end:faux-2");
        }
      },
    });
    const faux2 = harness.getModel("faux-2")!;
    harness.setResponses([
      (context, _opts, _state, model) => {
        events.push(`prompt:model:${model.id}`);
        expect(context.systemPrompt).toContain("<session_state_protocol>");
        return fauxAssistantMessage("after switch");
      },
    ]);

    const switchPromise = harness.session.setModel(faux2);
    await compileEntered.promise;
    const promptPromise = harness.session.prompt("Wait for compiler");
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(events).toEqual(["compile:start:faux-2"]);

    releaseCompile.resolve();
    await Promise.all([switchPromise, promptPromise]);
    expect(events).toEqual(["compile:start:faux-2", "compile:end:faux-2", "prompt:model:faux-2"]);
  });

  it("serializes concurrent controller refreshes and aborts queued callers cleanly", async () => {
    const workspace = createProjectInstructionModeWorkspace();
    let currentIdentity = "model-a";
    let inFlight = 0;
    let maxInFlight = 0;
    const compileStarted = deferred();
    const releaseFirstCompile = deferred();
    const compiledIdentities: string[] = [];

    const controller = createProjectInstructionController({
      cwd: workspace.root,
      getContextFiles: () => workspace.resourceLoader.getAgentsFiles().agentsFiles,
      getSkills: () => workspace.resourceLoader.getSkills().skills,
      getCompilerIdentity: () => currentIdentity,
      compiler: async (request, compileOptions) => {
        const identity = currentIdentity;
        compiledIdentities.push(identity);
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        try {
          if (identity === "model-a") {
            compileStarted.resolve();
            await releaseFirstCompile.promise;
          }
          return await workspace.compiler(request, compileOptions);
        } finally {
          inFlight -= 1;
        }
      },
    });

    const first = controller.refresh();
    await compileStarted.promise;

    const abortController = new AbortController();
    currentIdentity = "model-b";
    const abortedWhileQueued = controller.refresh({ signal: abortController.signal });
    currentIdentity = "model-c";
    const third = controller.refresh();

    abortController.abort(new Error("caller cancelled while queued"));
    await expect(abortedWhileQueued).rejects.toThrow("caller cancelled while queued");

    releaseFirstCompile.resolve();
    const [firstResult, thirdResult] = await Promise.all([first, third]);
    expect(maxInFlight).toBe(1);
    expect(compiledIdentities).toEqual(["model-a", "model-c"]);
    expect(firstResult.manifest.inputHash).not.toBe(thirdResult.manifest.inputHash);
    expect(controller.state.current?.manifest.inputHash).toBe(thirdResult.manifest.inputHash);
  });

  it("serializes cycleModel/setModel and blocks triggerTurn custom messages until switch settles", async () => {
    const events: string[] = [];
    const switchStarted = deferred();
    const releaseSwitch = deferred();
    const { harness, getMaxConcurrentCompiles } = await setupCompiledHarness({
      onCompileStart: async (modelId) => {
        if (modelId === "faux-2") {
          events.push("compile:faux-2:start");
          switchStarted.resolve();
          await releaseSwitch.promise;
          events.push("compile:faux-2:end");
        }
      },
    });
    const faux1 = harness.getModel("faux-1")!;
    const faux2 = harness.getModel("faux-2")!;
    harness.setResponses([
      (_context, _opts, _state, model) => {
        events.push(`custom-turn:${model.id}`);
        return fauxAssistantMessage("custom turn ok");
      },
    ]);

    const firstSwitch = harness.session.setModel(faux2);
    await switchStarted.promise;
    const secondSwitch = harness.session.cycleModel("forward");
    const customTurn = harness.session.sendCustomMessage(
      { customType: "note", content: "hi", display: true },
      { triggerTurn: true },
    );
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(events).toEqual(["compile:faux-2:start"]);

    releaseSwitch.resolve();
    const [, cycleResult] = await Promise.all([firstSwitch, secondSwitch, customTurn]);
    expect(getMaxConcurrentCompiles()).toBe(1);
    expect(cycleResult?.model.id).toBe(faux1.id);
    expect(events).toEqual(["compile:faux-2:start", "compile:faux-2:end", "custom-turn:faux-1"]);
  });
});
