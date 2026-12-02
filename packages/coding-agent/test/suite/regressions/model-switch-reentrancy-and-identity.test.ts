import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentTool } from "@dst0/p-agent-core";
import { fauxAssistantMessage, fauxToolCall } from "@dst0/p-ai";
import { Type } from "typebox";
import { afterEach, describe, expect, it } from "vitest";
import { createProjectInstructionController } from "../../../src/core/project-instructions/index.ts";
import { PROJECT_INSTRUCTION_COMPILER_SYSTEM_PROMPT } from "../../../src/core/project-instructions/model-compiler-prompt.ts";
import { createSessionProjectInstructionController } from "../../../src/core/project-instructions/session-controller.ts";
import type { ResourceLoader } from "../../../src/core/resource-loader.ts";
import type { ExtensionFactory } from "../../../src/index.ts";
import {
  cleanupProjectInstructionModeWorkspaces,
  createProjectInstructionModeWorkspace,
} from "../../project-instruction-delivery-fixture.ts";
import { createTestExtensionsResult } from "../../utilities.ts";
import { createHarness } from "../harness.ts";
import { expectNoFailedResponseSteps } from "../model-switch-fixture.ts";

async function withExtensionFactory(
  base: ResourceLoader,
  cwd: string,
  factory: ExtensionFactory,
): Promise<ResourceLoader> {
  const extensionsResult = await createTestExtensionsResult([factory], cwd);
  return {
    ...base,
    getExtensions: () => extensionsResult,
  };
}

describe("model switch reentrancy and compiler identity", () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
    cleanupProjectInstructionModeWorkspaces();
  });

  it("allows re-entrant setModel from a model_select listener without deadlocking", async () => {
    const workspace = createProjectInstructionModeWorkspace();
    const compiledModels: string[] = [];
    const seenSelections: string[] = [];
    let sessionRef: Awaited<ReturnType<typeof createHarness>> | undefined;

    const resourceLoader = await withExtensionFactory(workspace.resourceLoader, workspace.root, (pi) => {
      pi.on("model_select", async (event) => {
        seenSelections.push(`${event.previousModel?.id ?? "none"}->${event.model.id}`);
        if (event.model.id === "faux-2" && sessionRef) {
          await sessionRef.session.setModel(sessionRef.getModel("faux-3")!);
        }
      });
    });

    const harness = await createHarness({
      tempRoot: workspace.root,
      resourceLoader,
      models: [
        { id: "faux-1", name: "Faux One" },
        { id: "faux-2", name: "Faux Two" },
        { id: "faux-3", name: "Faux Three" },
      ],
      completionMode: "implicit",
      projectInstructions: async (context) => {
        const controller = createProjectInstructionController({
          cwd: workspace.root,
          getContextFiles: () => resourceLoader.getAgentsFiles().agentsFiles,
          getSkills: () => resourceLoader.getSkills().skills,
          getCompilerIdentity: () => context.getModel()?.id ?? "none",
          compiler: async (request, compileOptions) => {
            compiledModels.push(context.getModel()?.id ?? "none");
            return workspace.compiler(request, compileOptions);
          },
        });
        await controller.refresh();
        return controller;
      },
    });
    sessionRef = harness;
    cleanups.push(() => harness.cleanup());

    await harness.session.setModel(harness.getModel("faux-2")!);

    expect(harness.session.model?.id).toBe("faux-3");
    expect(seenSelections).toEqual(["faux-1->faux-2", "faux-2->faux-3"]);
    expect(compiledModels).toEqual(["faux-1", "faux-2", "faux-3"]);
  });

  it("compiles project instructions immediately when setModel runs inside before_agent_start", async () => {
    const workspace = createProjectInstructionModeWorkspace();
    const compiledModels: string[] = [];
    let sessionRef: Awaited<ReturnType<typeof createHarness>> | undefined;

    const resourceLoader = await withExtensionFactory(workspace.resourceLoader, workspace.root, (pi) => {
      pi.on("before_agent_start", async () => {
        if (sessionRef) {
          await sessionRef.session.setModel(sessionRef.getModel("faux-2")!);
        }
      });
    });

    const harness = await createHarness({
      tempRoot: workspace.root,
      resourceLoader,
      models: [
        { id: "faux-1", name: "Faux One" },
        { id: "faux-2", name: "Faux Two" },
      ],
      completionMode: "implicit",
      projectInstructions: async (context) => {
        const controller = createProjectInstructionController({
          cwd: workspace.root,
          getContextFiles: () => resourceLoader.getAgentsFiles().agentsFiles,
          getSkills: () => resourceLoader.getSkills().skills,
          getCompilerIdentity: () => context.getModel()?.id ?? "none",
          compiler: async (request, compileOptions) => {
            compiledModels.push(context.getModel()?.id ?? "none");
            return workspace.compiler(request, compileOptions);
          },
        });
        await controller.refresh();
        return controller;
      },
    });
    sessionRef = harness;
    cleanups.push(() => harness.cleanup());

    const initialHash = harness.session._projectInstructions.state.current!.manifest.inputHash;
    let promptContextHash = "";
    let requestSystemPrompt = "";
    let seenModel = "";
    harness.setResponses([
      (context, _opts, _state, model) => {
        seenModel = model.id;
        promptContextHash = harness.session._projectInstructions.state.current!.manifest.inputHash;
        requestSystemPrompt = context.systemPrompt ?? "";
        return fauxAssistantMessage("done");
      },
    ]);

    await harness.session.prompt("Check model switch during before_agent_start");

    expectNoFailedResponseSteps(harness);
    expect(seenModel).toBe("faux-2");
    expect(requestSystemPrompt).toContain(promptContextHash);
    expect(requestSystemPrompt).toContain("<session_state_protocol>");
    expect(requestSystemPrompt).toContain("<subagent_profiles>");
    expect(compiledModels).toEqual(["faux-1", "faux-2"]);
    expect(promptContextHash).not.toBe(initialHash);
    expect(harness.session._pendingModelProjectInstructionRefresh).toBe(false);
  });

  it("compiles a preserved-identity mid-turn refresh with that identity's model so cache entries never mix models", async () => {
    const workspace = createProjectInstructionModeWorkspace();
    const neutralRules = Array.from(
      { length: 45 },
      (_, index) => `## Alpha Topic ${index}\n\nMaintain neutral invariant ${index}. ${"detail ".repeat(12)}\n`,
    ).join("");
    writeFileSync(workspace.agentsPath, neutralRules, "utf8");
    const compilerCalls: string[] = [];
    const taskCalls: string[] = [];
    const validCompilerEnvelope = () => fauxAssistantMessage('{"alwaysOn":[]}');

    let touchExecuted = 0;
    const touchAgentsTool: AgentTool = {
      name: "touch_agents",
      label: "Touch AGENTS.md",
      description: "Modifies AGENTS.md on disk",
      parameters: Type.Object({}),
      execute: async () => {
        touchExecuted += 1;
        const current = readFileSync(join(workspace.root, "AGENTS.md"), "utf8");
        writeFileSync(
          join(workspace.root, "AGENTS.md"),
          `${current}\n## Mid-Turn Addition\n\nAlways verify mid-turn additions carefully.\n`,
          "utf8",
        );
        await workspace.resourceLoader.reload();
        return { content: [{ type: "text", text: "updated" }], details: {} };
      },
    };
    const followupTool: AgentTool = {
      name: "followup_action",
      label: "Followup Action",
      description: "Second mutating action after AGENTS.md change",
      parameters: Type.Object({}),
      execute: async () => ({ content: [{ type: "text", text: "followup" }], details: {} }),
    };

    const harness = await createHarness({
      tempRoot: workspace.root,
      resourceLoader: workspace.resourceLoader,
      models: [
        { id: "faux-1", name: "Faux One" },
        { id: "faux-2", name: "Faux Two" },
      ],
      tools: [touchAgentsTool, followupTool],
      completionMode: "implicit",
      projectInstructions: (context) => {
        context.faux.setResponses([
          (_ctx, _opts, _state, model) => {
            compilerCalls.push(`init:${model.id}`);
            return validCompilerEnvelope();
          },
        ]);
        return createSessionProjectInstructionController({
          cwd: workspace.root,
          resourceLoader: context.resourceLoader,
          modelRegistry: context.modelRegistry,
          settingsManager: context.settingsManager,
          getModel: context.getModel,
        });
      },
    });
    cleanups.push(() => harness.cleanup());

    const faux2 = harness.getModel("faux-2")!;
    harness.setResponses([
      async (ctx, _opts, _state, model) => {
        if (ctx.systemPrompt === PROJECT_INSTRUCTION_COMPILER_SYSTEM_PROMPT) {
          compilerCalls.push(`unexpected-1:${model.id}`);
          return validCompilerEnvelope();
        }
        taskCalls.push(`turn1:${model.id}`);
        await harness.session.setModel(faux2);
        return fauxAssistantMessage(fauxToolCall("touch_agents", {}), { stopReason: "toolUse" });
      },
      (ctx, _opts, _state, model) => {
        if (ctx.systemPrompt === PROJECT_INSTRUCTION_COMPILER_SYSTEM_PROMPT) {
          compilerCalls.push(`unexpected-2:${model.id}`);
          return validCompilerEnvelope();
        }
        taskCalls.push(`turn2:${model.id}`);
        return fauxAssistantMessage(fauxToolCall("followup_action", {}), { stopReason: "toolUse" });
      },
      (ctx, _opts, _state, model) => {
        if (ctx.systemPrompt === PROJECT_INSTRUCTION_COMPILER_SYSTEM_PROMPT) {
          compilerCalls.push(`midturn:${model.id}`);
          return validCompilerEnvelope();
        }
        taskCalls.push(`unexpected-task:${model.id}`);
        return fauxAssistantMessage("done");
      },
      (ctx, _opts, _state, model) => {
        if (ctx.systemPrompt === PROJECT_INSTRUCTION_COMPILER_SYSTEM_PROMPT) {
          compilerCalls.push(`unexpected-3:${model.id}`);
          return validCompilerEnvelope();
        }
        taskCalls.push(`turn3:${model.id}`);
        return fauxAssistantMessage("done");
      },
      (ctx, _opts, _state, model) => {
        if (ctx.systemPrompt === PROJECT_INSTRUCTION_COMPILER_SYSTEM_PROMPT) {
          compilerCalls.push(`nextturn:${model.id}`);
          return validCompilerEnvelope();
        }
        taskCalls.push(`unexpected-4:${model.id}`);
        return fauxAssistantMessage("extra");
      },
      (ctx, _opts, _state, model) => {
        if (ctx.systemPrompt === PROJECT_INSTRUCTION_COMPILER_SYSTEM_PROMPT) {
          compilerCalls.push(`unexpected-5:${model.id}`);
          return validCompilerEnvelope();
        }
        taskCalls.push(`turn4:${model.id}`);
        return fauxAssistantMessage("done");
      },
    ]);

    await harness.session.prompt("Proceed with neutral step");

    // The mid-turn tool hook refresh (preserveCompilerIdentity) keeps faux-1's identity, so it MUST also compile
    // with faux-1, the model bound to that identity, although the session is already on faux-2.
    expectNoFailedResponseSteps(harness);
    expect(touchExecuted).toBe(1);
    expect(taskCalls).toEqual(["turn1:faux-1", "turn2:faux-2", "turn3:faux-2"]);
    expect(compilerCalls).toEqual(["init:faux-1", "midturn:faux-1"]);
    expect(harness.session._pendingModelProjectInstructionRefresh).toBe(true);

    // The deferred refresh runs when the next turn starts, under faux-2's identity and with faux-2.
    await harness.session.prompt("Next neutral step");
    expectNoFailedResponseSteps(harness);
    expect(compilerCalls).toEqual(["init:faux-1", "midturn:faux-1", "nextturn:faux-2"]);
    expect(taskCalls).toEqual(["turn1:faux-1", "turn2:faux-2", "turn3:faux-2", "turn4:faux-2"]);
    expect(harness.session._pendingModelProjectInstructionRefresh).toBe(false);
  });
});
