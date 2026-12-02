import type { AgentTool } from "@dst0/p-agent-core";
import { fauxAssistantMessage, fauxToolCall } from "@dst0/p-ai";
import { Type } from "typebox";
import { afterEach, describe, expect, it } from "vitest";
import { cleanupProjectInstructionModeWorkspaces } from "../../project-instruction-delivery-fixture.ts";
import { createHarness, type Harness } from "../harness.ts";
import {
  type CompiledModelSwitchHarnessOptions,
  createCompiledModelSwitchHarness,
  deferred,
  expectNoFailedResponseSteps,
} from "../model-switch-fixture.ts";

const RUNTIME_SECTIONS = ["<session_state_protocol>", "<subagent_profiles>"];

function expectRuntimeSections(systemPrompt: string): void {
  for (const section of RUNTIME_SECTIONS) expect(systemPrompt).toContain(section);
}

describe("model switch prompt preservation and compiler serialization", () => {
  const harnesses: Harness[] = [];

  afterEach(() => {
    while (harnesses.length > 0) harnesses.pop()?.cleanup();
    cleanupProjectInstructionModeWorkspaces();
  });

  async function setup(options?: CompiledModelSwitchHarnessOptions) {
    const fixture = await createCompiledModelSwitchHarness(options);
    harnesses.push(fixture.harness);
    return fixture;
  }

  it("keeps runtime prompt sections when an idle model switch rebuilds the system prompt", async () => {
    const { harness, currentInputHash } = await setup();
    harness.setResponses([fauxAssistantMessage("turn 1 done")]);

    await harness.session.prompt("Inspect repository status");
    const firstHash = currentInputHash();
    expectRuntimeSections(harness.session.systemPrompt);

    await harness.session.setModel(harness.getModel("faux-2")!);
    const secondHash = currentInputHash();
    expect(secondHash).not.toBe(firstHash);
    expect(harness.session.systemPrompt).toContain(secondHash);
    expect(harness.session.systemPrompt).not.toContain(firstHash);
    expectRuntimeSections(harness.session.systemPrompt);

    harness.session.setActiveToolsByName(harness.session.getActiveToolNames());
    expectRuntimeSections(harness.session.systemPrompt);
    expectNoFailedResponseSteps(harness);
  });

  it("defers the compile to the next turn and keeps the turn's prompt and rule gate when switching mid-turn", async () => {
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
    const { harness, compiledModels, currentInputHash, modelRefreshSupersessions } = await setup({
      tools: [noopTool],
    });
    const initialHash = currentInputHash();
    const requests: Array<{ model: string; systemPrompt: string; compiles: number }> = [];
    let gateBeforeSwitch: unknown;
    let gateAfterSwitch: unknown;
    let sessionPromptAfterSwitch = "";
    harness.setResponses([
      async (context, _opts, _state, model) => {
        requests.push({ model: model.id, systemPrompt: context.systemPrompt ?? "", compiles: compiledModels.length });
        gateBeforeSwitch = harness.session._projectRuleGate;
        await harness.session.setModel(harness.getModel("faux-2")!);
        gateAfterSwitch = harness.session._projectRuleGate;
        sessionPromptAfterSwitch = harness.session.systemPrompt;
        return fauxAssistantMessage(fauxToolCall("noop", {}), { stopReason: "toolUse" });
      },
      (context, _opts, _state, model) => {
        requests.push({ model: model.id, systemPrompt: context.systemPrompt ?? "", compiles: compiledModels.length });
        return fauxAssistantMessage("done");
      },
      (context, _opts, _state, model) => {
        requests.push({ model: model.id, systemPrompt: context.systemPrompt ?? "", compiles: compiledModels.length });
        return fauxAssistantMessage("next turn done");
      },
    ]);

    await harness.session.prompt("Answer concisely");

    expectNoFailedResponseSteps(harness);
    expect(noopExecuted).toBe(1);
    expect(requests.map((request) => request.model)).toEqual(["faux-1", "faux-2"]);
    // No compile ran during the turn, and both requests carried the turn's original instructions.
    expect(requests.map((request) => request.compiles)).toEqual([1, 1]);
    for (const request of requests.slice(0, 2)) {
      expect(request.systemPrompt).toContain(initialHash);
      expectRuntimeSections(request.systemPrompt);
    }
    expect(gateBeforeSwitch).toBeDefined();
    expect(gateAfterSwitch).toBe(gateBeforeSwitch);
    expect(sessionPromptAfterSwitch).toContain(initialHash);
    expectRuntimeSections(sessionPromptAfterSwitch);

    // The compile stays deferred after the turn, so prompt() resolves without paying for it.
    expect(compiledModels).toEqual(["faux-1"]);
    expect(currentInputHash()).toBe(initialHash);
    expect(harness.session._pendingModelProjectInstructionRefresh).toBe(true);

    // The next turn compiles for the new model before its first request.
    await harness.session.prompt("Continue");
    expectNoFailedResponseSteps(harness);
    const nextTurnHash = currentInputHash();
    expect(nextTurnHash).not.toBe(initialHash);
    expect(compiledModels).toEqual(["faux-1", "faux-2"]);
    expect(requests[2]).toMatchObject({ model: "faux-2", compiles: 2 });
    expect(requests[2].systemPrompt).toContain(nextTurnHash);
    expect(requests[2].systemPrompt).not.toContain(initialHash);
    expectRuntimeSections(requests[2].systemPrompt);
    expect(modelRefreshSupersessions()).toEqual([nextTurnHash]);
    expect(harness.session._pendingModelProjectInstructionRefresh).toBe(false);
  });

  it("holds a new prompt until an in-flight idle model switch has compiled", async () => {
    const compileEntered = deferred();
    const releaseCompile = deferred();
    const events: string[] = [];
    const { harness, currentInputHash } = await setup({
      onCompileStart: async (modelId) => {
        if (modelId !== "faux-2") return;
        events.push("compile:start:faux-2");
        compileEntered.resolve();
        await releaseCompile.promise;
        events.push("compile:end:faux-2");
      },
    });
    let requestSystemPrompt = "";
    harness.setResponses([
      (context, _opts, _state, model) => {
        events.push(`prompt:model:${model.id}`);
        requestSystemPrompt = context.systemPrompt ?? "";
        return fauxAssistantMessage("after switch");
      },
    ]);

    const switchPromise = harness.session.setModel(harness.getModel("faux-2")!);
    await compileEntered.promise;
    const promptPromise = harness.session.prompt("Wait for compiler");
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(events).toEqual(["compile:start:faux-2"]);

    releaseCompile.resolve();
    await Promise.all([switchPromise, promptPromise]);
    expectNoFailedResponseSteps(harness);
    expect(events).toEqual(["compile:start:faux-2", "compile:end:faux-2", "prompt:model:faux-2"]);
    // Deterministic proof the prompt waited: its request already carries the faux-2 compilation.
    expect(requestSystemPrompt).toContain(currentInputHash());
    expectRuntimeSections(requestSystemPrompt);
  });

  it("serializes setModel and cycleModel and holds a triggerTurn custom message until both settle", async () => {
    const events: string[] = [];
    const switchStarted = deferred();
    const releaseSwitch = deferred();
    const { harness, compiledModels, getMaxConcurrentCompiles, currentInputHash, modelRefreshSupersessions } =
      await setup({
        onCompileStart: async (modelId) => {
          if (modelId !== "faux-2") return;
          events.push("compile:faux-2:start");
          switchStarted.resolve();
          await releaseSwitch.promise;
          events.push("compile:faux-2:end");
        },
      });
    const initialHash = currentInputHash();
    let customTurnSystemPrompt = "";
    harness.setResponses([
      fauxAssistantMessage("warm-up done"),
      (context, _opts, _state, model) => {
        events.push(`custom-turn:${model.id}`);
        customTurnSystemPrompt = context.systemPrompt ?? "";
        return fauxAssistantMessage("custom turn ok");
      },
    ]);

    // A completed prompt leaves runtime prompt sections that every later switch must keep.
    await harness.session.prompt("Inspect repository status");
    const firstSwitch = harness.session.setModel(harness.getModel("faux-2")!);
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
    expectNoFailedResponseSteps(harness);
    // The cycle waited for the faux-2 switch to commit, so it cycled from faux-2 to faux-3 with its own compile.
    expect(cycleResult?.model.id).toBe("faux-3");
    expect(compiledModels).toEqual(["faux-1", "faux-2", "faux-3"]);
    expect(getMaxConcurrentCompiles()).toBe(1);
    expect(events).toEqual(["compile:faux-2:start", "compile:faux-2:end", "custom-turn:faux-3"]);
    expect(modelRefreshSupersessions()).toHaveLength(2);
    const [faux2Hash, faux3Hash] = modelRefreshSupersessions();
    expect(new Set([initialHash, faux2Hash, faux3Hash]).size).toBe(3);
    expect(currentInputHash()).toBe(faux3Hash);
    for (const prompt of [harness.session.systemPrompt, customTurnSystemPrompt]) {
      expect(prompt).toContain(faux3Hash);
      expect(prompt).not.toContain(faux2Hash);
      expectRuntimeSections(prompt);
    }
  });

  it("drops a duplicate switch queued behind the same switch and cycles nothing without a second usable model", async () => {
    const compileStarted = deferred();
    const releaseCompile = deferred();
    const { harness, compiledModels, modelRefreshSupersessions } = await setup({
      onCompileStart: async (modelId) => {
        if (modelId !== "faux-2") return;
        compileStarted.resolve();
        await releaseCompile.promise;
      },
    });
    const faux2 = harness.getModel("faux-2")!;
    const first = harness.session.setModel(faux2);
    await compileStarted.promise;
    const duplicate = harness.session.setModel(faux2);
    releaseCompile.resolve();
    await Promise.all([first, duplicate]);
    expect(compiledModels).toEqual(["faux-1", "faux-2"]);
    expect(modelRefreshSupersessions()).toHaveLength(1);
    const modelChanges = harness.sessionManager.getBranch().filter((entry) => entry.type === "model_change");
    expect(modelChanges).toHaveLength(1);

    // Scoped cycling with a single scoped model has nowhere to go.
    harness.session.setScopedModels([{ model: faux2 }]);
    await expect(harness.session.cycleModel("forward")).resolves.toBeUndefined();
    expect(harness.session.model?.id).toBe("faux-2");

    // Neither does cycling the available models when only one is configured.
    const solo = await createHarness();
    harnesses.push(solo);
    const soloModel = solo.session.model;
    await expect(solo.session.cycleModel("backward")).resolves.toBeUndefined();
    expect(solo.session.model).toBe(soloModel);
    expect(compiledModels).toEqual(["faux-1", "faux-2"]);
  });
});
