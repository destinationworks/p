import { describe, expect, it } from "vitest";
import { getCompat } from "../src/providers/openai-completions/error-handling.ts";
import { buildParams } from "../src/providers/openai-completions/streaming-delta.ts";
import type { Model } from "../src/types.ts";

function model(baseUrl: string, provider = "custom-gateway"): Model<"openai-completions"> {
  return {
    id: "model-under-test",
    name: "Model under test",
    api: "openai-completions",
    provider,
    baseUrl,
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128_000,
    maxTokens: 8_192,
  };
}

const promptCacheKey = (baseUrl: string) =>
  buildParams(model(baseUrl), { messages: [] }, { sessionId: "session-1" }).prompt_cache_key;

describe("openai-completions provider detection by base URL host", () => {
  it("detects providers on their own host and its subdomains", () => {
    expect(getCompat(model("https://api.openai.com/v1")).sendSessionAffinityHeaders).toBe(false);
    expect(getCompat(model("https://api.deepseek.com/v1")).thinkingFormat).toBe("deepseek");
    expect(getCompat(model("https://eu.api.together.xyz/v1")).thinkingFormat).toBe("together");
    expect(getCompat(model("https://openrouter.ai/api/v1")).thinkingFormat).toBe("openrouter");
    expect(getCompat(model("https://api.moonshot.cn/v1")).supportsStrictMode).toBe(false);
    expect(getCompat(model("https://llm.chutes.ai/v1")).maxTokensField).toBe("max_tokens");
    expect(getCompat(model("https://LLM.ORG/v1")).cachePrompt).toBe(true);
    expect(promptCacheKey("https://api.openai.com/v1")).toBe("session-1");
  });

  it("ignores a provider domain in the path or as the prefix of another host", () => {
    expect(getCompat(model("https://api.openai.com.gateway.example/v1")).sendSessionAffinityHeaders).toBe(true);
    expect(getCompat(model("https://gateway.example/api.openai.com/v1")).sendSessionAffinityHeaders).toBe(true);
    expect(getCompat(model("https://gateway.example/deepseek.com/v1")).thinkingFormat).toBe("openai");
    expect(getCompat(model("https://gateway.example/openrouter.ai/v1")).thinkingFormat).toBe("openai");
    expect(getCompat(model("https://notdeepseek.com/v1")).thinkingFormat).toBe("openai");
    expect(getCompat(model("https://gateway.example/v1?via=api.together.ai")).thinkingFormat).toBe("openai");
    expect(promptCacheKey("https://gateway.example/api.openai.com/v1")).toBeUndefined();
  });

  it("falls back to the provider id when the base URL is not absolute", () => {
    expect(getCompat(model("api.deepseek.com/v1")).thinkingFormat).toBe("openai");
    expect(getCompat(model("api.deepseek.com/v1", "deepseek")).thinkingFormat).toBe("deepseek");
  });
});
