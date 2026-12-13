import type { Model } from "../../types.ts";
import { baseUrlHostname, isHostOrSubdomainOf } from "./base-url-host.ts";
import { isLocalOrPrivateBaseUrl } from "./streaming-accumulation.ts";
import type { ResolvedOpenAICompletionsCompat } from "./types.ts";

export function detectCompat(model: Model<"openai-completions">): ResolvedOpenAICompletionsCompat {
  const provider = model.provider;
  const baseUrl = model.baseUrl;
  const hostname = baseUrlHostname(baseUrl);
  const hostIs = (...domains: string[]) => isHostOrSubdomainOf(hostname, ...domains);

  const isZai = provider === "zai" || provider === "zai-coding-cn" || hostIs("api.z.ai", "open.bigmodel.cn");
  const isTogether = provider === "together" || hostIs("api.together.ai", "api.together.xyz");
  const isMoonshot = provider === "moonshotai" || provider === "moonshotai-cn" || hostname.startsWith("api.moonshot.");
  const isOpenRouter = provider === "openrouter" || hostIs("openrouter.ai");
  const isCloudflareWorkersAI = provider === "cloudflare-workers-ai" || hostIs("api.cloudflare.com");
  const isCloudflareAiGateway = provider === "cloudflare-ai-gateway" || hostIs("gateway.ai.cloudflare.com");
  const isNvidia = provider === "nvidia" || hostIs("integrate.api.nvidia.com");
  const isAntLing = provider === "ant-ling" || hostIs("api.ant-ling.com");
  const isOfficialOpenAI = hostIs("api.openai.com");
  const isLlamaCpp =
    provider.includes("llama") ||
    provider.includes("llm") ||
    provider.includes("orchestrator") ||
    baseUrl.includes("llama") ||
    hostIs("llm.org") ||
    baseUrl.includes("orchestrator") ||
    isLocalOrPrivateBaseUrl(baseUrl);

  const isNonStandard =
    isNvidia ||
    provider === "cerebras" ||
    hostIs("cerebras.ai") ||
    provider === "xai" ||
    hostIs("api.x.ai") ||
    isTogether ||
    hostIs("chutes.ai") ||
    hostIs("deepseek.com") ||
    isZai ||
    isMoonshot ||
    provider === "opencode" ||
    hostIs("opencode.ai") ||
    isCloudflareWorkersAI ||
    isCloudflareAiGateway ||
    isAntLing;

  const useMaxTokens =
    hostIs("chutes.ai") || isMoonshot || isCloudflareAiGateway || isTogether || isNvidia || isAntLing || isLlamaCpp;

  const isGrok = provider === "xai" || hostIs("api.x.ai");
  const isDeepSeek = provider === "deepseek" || hostIs("deepseek.com");
  const isOpenRouterDeveloperRoleModel =
    isOpenRouter && (model.id.startsWith("anthropic/") || model.id.startsWith("openai/"));
  const cacheControlFormat = provider === "openrouter" && model.id.startsWith("anthropic/") ? "anthropic" : undefined;

  return {
    supportsStore: !isNonStandard,
    supportsDeveloperRole: isOpenRouterDeveloperRoleModel || (!isNonStandard && !isOpenRouter),
    supportsReasoningEffort:
      !isGrok && !isZai && !isMoonshot && !isTogether && !isCloudflareAiGateway && !isNvidia && !isAntLing,
    supportsUsageInStreaming: true,
    maxTokensField: useMaxTokens ? "max_tokens" : "max_completion_tokens",
    requiresToolResultName: false,
    requiresAssistantAfterToolResult: false,
    requiresThinkingAsText: false,
    requiresReasoningContentOnAssistantMessages: isDeepSeek,
    thinkingFormat: isDeepSeek
      ? "deepseek"
      : isZai
        ? "zai"
        : isTogether
          ? "together"
          : isAntLing
            ? "ant-ling"
            : isOpenRouter
              ? "openrouter"
              : "openai",
    openRouterRouting: {},
    vercelGatewayRouting: {},
    zaiToolStream: false,
    supportsStrictMode: !isMoonshot && !isTogether && !isCloudflareAiGateway && !isNvidia,
    cacheControlFormat,
    sendSessionAffinityHeaders: !isOfficialOpenAI,
    supportsLongCacheRetention:
      isOfficialOpenAI ||
      !(isTogether || isCloudflareWorkersAI || isCloudflareAiGateway || isNvidia || isAntLing || !isNonStandard),
    cachePrompt: isLlamaCpp,
  };
}

export function getCompat(model: Model<"openai-completions">): ResolvedOpenAICompletionsCompat {
  const detected = detectCompat(model);
  if (!model.compat) return detected;

  return {
    supportsStore: model.compat.supportsStore ?? detected.supportsStore,
    supportsDeveloperRole: model.compat.supportsDeveloperRole ?? detected.supportsDeveloperRole,
    supportsReasoningEffort: model.compat.supportsReasoningEffort ?? detected.supportsReasoningEffort,
    supportsUsageInStreaming: model.compat.supportsUsageInStreaming ?? detected.supportsUsageInStreaming,
    maxTokensField: model.compat.maxTokensField ?? detected.maxTokensField,
    requiresToolResultName: model.compat.requiresToolResultName ?? detected.requiresToolResultName,
    requiresAssistantAfterToolResult:
      model.compat.requiresAssistantAfterToolResult ?? detected.requiresAssistantAfterToolResult,
    requiresThinkingAsText: model.compat.requiresThinkingAsText ?? detected.requiresThinkingAsText,
    requiresReasoningContentOnAssistantMessages:
      model.compat.requiresReasoningContentOnAssistantMessages ?? detected.requiresReasoningContentOnAssistantMessages,
    thinkingFormat: model.compat.thinkingFormat ?? detected.thinkingFormat,
    openRouterRouting: model.compat.openRouterRouting ?? {},
    vercelGatewayRouting: model.compat.vercelGatewayRouting ?? detected.vercelGatewayRouting,
    zaiToolStream: model.compat.zaiToolStream ?? detected.zaiToolStream,
    supportsStrictMode: model.compat.supportsStrictMode ?? detected.supportsStrictMode,
    cacheControlFormat: model.compat.cacheControlFormat ?? detected.cacheControlFormat,
    sendSessionAffinityHeaders: model.compat.sendSessionAffinityHeaders ?? detected.sendSessionAffinityHeaders,
    supportsLongCacheRetention: model.compat.supportsLongCacheRetention ?? detected.supportsLongCacheRetention,
    cachePrompt: model.compat.cachePrompt ?? detected.cachePrompt,
  };
}
