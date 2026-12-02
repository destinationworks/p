import { fauxAssistantMessage } from "@dst0/p-ai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PROJECT_RULE_SUPERSESSION_CUSTOM_TYPE } from "../../../src/core/agent-session/project-instruction-integrity.ts";
import { cleanupProjectInstructionModeWorkspaces } from "../../project-instruction-delivery-fixture.ts";
import type { Harness } from "../harness.ts";
import {
  type CompiledModelSwitchHarnessOptions,
  createCompiledModelSwitchHarness,
  deferred,
  expectNoFailedResponseSteps,
} from "../model-switch-fixture.ts";

function modelChanges(harness: Harness): string[] {
  return harness.sessionManager.getBranch().flatMap((entry) => (entry.type === "model_change" ? [entry.modelId] : []));
}

/** Text of each user-role message the provider received (custom messages reach it as user messages). */
function userTexts(messages: ReadonlyArray<{ role: string; content?: unknown }>): string[] {
  return messages.flatMap((message) => {
    if (message.role !== "user") return [];
    if (typeof message.content === "string") return [message.content];
    const parts = Array.isArray(message.content) ? (message.content as Array<{ type: string; text?: string }>) : [];
    return [parts.map((part) => (part.type === "text" ? (part.text ?? "") : "")).join("")];
  });
}

describe("model switch rollback, deferred-refresh failure and turn boundaries", () => {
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

  it("rolls an idle switch back completely when it fails after recompiling, and later switches still run", async () => {
    const selections: string[] = [];
    const { harness, compiledModels, currentInputHash } = await setup({
      extensionFactories: [(p) => p.on("model_select", (event) => void selections.push(event.model.id))],
    });
    harness.setResponses([fauxAssistantMessage("warm-up done"), fauxAssistantMessage("after recovery")]);
    await harness.session.prompt("Inspect repository status");
    const initialHash = currentInputHash();
    const promptBefore = harness.session.systemPrompt;
    const gateBefore = harness.session._projectRuleGate;
    const baseBefore = harness.session._baseSystemPrompt;
    expect(gateBefore).toBeDefined();
    // Fail on the last step, after the faux-2 compile already replaced instructions, gate and system prompt.
    const appendCustomEntry = harness.sessionManager.appendCustomEntry.bind(harness.sessionManager);
    const append = vi.spyOn(harness.sessionManager, "appendCustomEntry").mockImplementationOnce((type, data) => {
      if (type === PROJECT_RULE_SUPERSESSION_CUSTOM_TYPE) throw new Error("session log unavailable");
      return appendCustomEntry(type, data);
    });

    await expect(harness.session.setModel(harness.getModel("faux-2")!)).rejects.toThrow("session log unavailable");
    expect(compiledModels).toEqual(["faux-1", "faux-2"]);
    expect(harness.session.model?.id).toBe("faux-1");
    expect(harness.session._baseSystemPrompt).toBe(baseBefore);
    expect(harness.session.systemPrompt).toBe(promptBefore);
    expect(harness.session._projectRuleGate).toBe(gateBefore);
    expect(currentInputHash()).toBe(initialHash);
    expect(harness.session._pendingModelProjectInstructionRefresh).toBe(false);
    expect(modelChanges(harness)).toEqual([]);
    expect(selections).toEqual([]);

    append.mockRestore();
    await harness.session.setModel(harness.getModel("faux-2")!);
    expect(harness.session.model?.id).toBe("faux-2");
    expect(modelChanges(harness)).toEqual(["faux-2"]);
    expect(selections).toEqual(["faux-2"]);
    await harness.session.prompt("Continue");
    expectNoFailedResponseSteps(harness);
    expect(currentInputHash()).not.toBe(initialHash);
  });

  it("keeps a failed deferred refresh pending, reports it on the next prompt, and retries it after that", async () => {
    let failFaux2 = true;
    const { harness, compiledModels, currentInputHash } = await setup({
      refreshFailure: (modelId) =>
        failFaux2 && modelId === "faux-2" ? new Error("compile store unavailable") : undefined,
    });
    const initialHash = currentInputHash();
    let recoveredRequestPrompt = "";
    harness.setResponses([
      async () => {
        await harness.session.setModel(harness.getModel("faux-2")!);
        return fauxAssistantMessage("switched mid-turn");
      },
      (context) => {
        recoveredRequestPrompt = context.systemPrompt ?? "";
        return fauxAssistantMessage("recovered");
      },
    ]);

    // The turn itself succeeds; its post-turn refresh fails and stays pending.
    await harness.session.prompt("Answer concisely");
    expect(harness.session.model?.id).toBe("faux-2");
    expect(harness.session._pendingModelProjectInstructionRefresh).toBe(true);
    expect(currentInputHash()).toBe(initialHash);

    // The next prompt retries the refresh first and fails before any request is sent.
    await expect(harness.session.prompt("Try again")).rejects.toThrow("compile store unavailable");
    expect(harness.getPendingResponseCount()).toBe(1);
    expect(harness.session._pendingModelProjectInstructionRefresh).toBe(true);

    failFaux2 = false;
    await harness.session.prompt("Try once more");
    expectNoFailedResponseSteps(harness);
    expect(harness.session._pendingModelProjectInstructionRefresh).toBe(false);
    expect(compiledModels).toEqual(["faux-1", "faux-2"]);
    expect(currentInputHash()).not.toBe(initialHash);
    expect(recoveredRequestPrompt).toContain(currentInputHash());
  });

  it("defers a switch made while the prompt is being prepared, after its rule gate was captured", async () => {
    const { harness, compiledModels, currentInputHash } = await setup();
    const initialHash = currentInputHash();
    const session = harness.session;
    const createFastResponderMessage = session._createFastResponderMessage.bind(session);
    let gateAtSwitch: unknown;
    let gateAfterSwitch: unknown;
    session._createFastResponderMessage = async (text, messages) => {
      gateAtSwitch = session._projectRuleGate;
      await session.setModel(harness.getModel("faux-2")!);
      gateAfterSwitch = session._projectRuleGate;
      return createFastResponderMessage(text, messages);
    };
    let request: { model: string; systemPrompt: string; compiles: number } | undefined;
    harness.setResponses([
      (context, _opts, _state, model) => {
        request = { model: model.id, systemPrompt: context.systemPrompt ?? "", compiles: compiledModels.length };
        return fauxAssistantMessage("done");
      },
    ]);

    await session.prompt("Answer concisely");

    expectNoFailedResponseSteps(harness);
    expect(gateAtSwitch).toBeDefined();
    expect(gateAfterSwitch).toBe(gateAtSwitch);
    expect(request).toMatchObject({ model: "faux-2", compiles: 1 });
    expect(request?.systemPrompt).toContain(initialHash);
    expect(compiledModels).toEqual(["faux-1", "faux-2"]);
    expect(currentInputHash()).not.toBe(initialHash);
    expect(session._pendingModelProjectInstructionRefresh).toBe(false);
  });

  it("queues a prompt or a triggerTurn custom message into a turn that started while it waited for a switch", async () => {
    const compileStarted = deferred();
    const releaseCompile = deferred();
    const releaseFirstResponse = deferred();
    const { harness } = await setup({
      onCompileStart: async (modelId) => {
        if (modelId !== "faux-2") return;
        compileStarted.resolve();
        await releaseCompile.promise;
      },
    });
    const requests: string[][] = [];
    harness.setResponses([
      async (context) => {
        requests.push(userTexts(context.messages));
        await releaseFirstResponse.promise;
        return fauxAssistantMessage("first");
      },
      (context) => {
        requests.push(userTexts(context.messages));
        return fauxAssistantMessage("second");
      },
    ]);

    const switchPromise = harness.session.setModel(harness.getModel("faux-2")!);
    await compileStarted.promise;
    // Both wait for the switch while idle; a turn started by another path begins meanwhile.
    const customTurn = harness.session.sendCustomMessage(
      { customType: "note", content: "custom while switching", display: true },
      { triggerTurn: true },
    );
    const followUpPrompt = harness.session.prompt("follow-up while switching", { streamingBehavior: "followUp" });
    const otherTurn = harness.session.agent.prompt({
      role: "custom",
      customType: "note",
      content: "turn started elsewhere",
      display: true,
      timestamp: Date.now(),
    });

    releaseCompile.resolve();
    await Promise.all([switchPromise, customTurn]);
    releaseFirstResponse.resolve();
    await Promise.all([otherTurn, followUpPrompt]);

    expectNoFailedResponseSteps(harness);
    // Both joined the running turn (steer, then follow-up) instead of starting a second, conflicting run.
    expect(requests).toHaveLength(2);
    expect(requests[0][0]).toBe("turn started elsewhere");
    expect(requests.flat()).toContain("custom while switching");
    expect(requests[1]).toContain("follow-up while switching");
  });
});
