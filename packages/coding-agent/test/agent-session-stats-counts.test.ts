import { Agent, type AgentMessage } from "@dst0/p-agent-core";
import { type AssistantMessage, getModel, type ToolResultMessage, type Usage } from "@dst0/p-ai";
import { describe, expect, it } from "vitest";
import { AgentSession } from "../src/core/agent-session.ts";
import { AuthStorage } from "../src/core/auth-storage.ts";
import { ModelRegistry } from "../src/core/model-registry.ts";
import { SessionManager } from "../src/core/session-manager.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import { createTestResourceLoader } from "./utilities.ts";

const model = getModel("anthropic", "claude-sonnet-4-5")!;

function createSession(messages: AgentMessage[]): AgentSession {
  const authStorage = AuthStorage.inMemory();
  authStorage.setRuntimeApiKey("anthropic", "test-key");
  const session = new AgentSession({
    agent: new Agent({
      getApiKey: () => "test-key",
      initialState: { model, systemPrompt: "stats", tools: [], thinkingLevel: "high" },
    }),
    sessionManager: SessionManager.inMemory(),
    settingsManager: SettingsManager.inMemory(),
    cwd: process.cwd(),
    modelRegistry: ModelRegistry.inMemory(authStorage),
    resourceLoader: createTestResourceLoader(),
  });
  session.agent.state.messages = messages;
  return session;
}

function usage(input: number, output: number, cacheRead: number, cacheWrite: number, cost: number): Usage {
  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    totalTokens: input + output + cacheRead + cacheWrite,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: cost },
  };
}

function assistant(content: AssistantMessage["content"], messageUsage: Usage): AssistantMessage {
  return {
    role: "assistant",
    content,
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: messageUsage,
    stopReason: "stop",
    timestamp: 1,
  };
}

function toolCall(id: string): AssistantMessage["content"][number] {
  return { type: "toolCall", id, name: "read", arguments: { path: id } };
}

function toolResult(id: string): ToolResultMessage {
  return {
    role: "toolResult",
    toolCallId: id,
    toolName: "read",
    content: [{ type: "text", text: "ok" }],
    isError: false,
    timestamp: 1,
  };
}

describe("AgentSession.getSessionStats message counts and totals", () => {
  it("reports zero counts and totals for an empty conversation", () => {
    const session = createSession([]);
    try {
      const stats = session.getSessionStats();
      expect(stats).toMatchObject({
        userMessages: 0,
        assistantMessages: 0,
        toolCalls: 0,
        toolResults: 0,
        totalMessages: 0,
        cost: 0,
        tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      });
    } finally {
      session.dispose();
    }
  });

  it("counts every role once and sums assistant usage across a mixed conversation", () => {
    const session = createSession([
      { role: "user", content: "first", timestamp: 1 },
      assistant([{ type: "text", text: "reading" }, toolCall("a"), toolCall("b")], usage(100, 10, 1_000, 50, 0.25)),
      toolResult("a"),
      toolResult("b"),
      assistant([toolCall("c")], usage(200, 20, 2_000, 0, 0.5)),
      toolResult("c"),
      { role: "user", content: [{ type: "text", text: "second" }], timestamp: 2 },
      assistant([{ type: "text", text: "done" }], usage(300, 30, 0, 75, 0.125)),
    ]);
    try {
      const stats = session.getSessionStats();
      expect(stats.userMessages).toBe(2);
      expect(stats.assistantMessages).toBe(3);
      expect(stats.toolResults).toBe(3);
      expect(stats.toolCalls).toBe(3);
      expect(stats.totalMessages).toBe(8);
      expect(stats.tokens).toEqual({ input: 600, output: 60, cacheRead: 3_000, cacheWrite: 125, total: 3_785 });
      expect(stats.cost).toBeCloseTo(0.875, 10);
    } finally {
      session.dispose();
    }
  });
});
