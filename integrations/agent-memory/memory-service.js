import { randomUUID } from "node:crypto";
import { safeLearning } from "./learning-content.js";
import { canForget, canRead, effectiveProject, isProjectId } from "./project-policy.js";

const PREFIX = "agent-memory-policy-v1:";
const TYPES = new Set(["fact", "pattern", "preference", "architecture", "bug", "workflow"]);
const ID = /^[a-zA-Z0-9_.:-]{1,128}$/u;
const PAGE_LIMIT = 64;
const MAX_PAGES = 512;
const MAX_CONTENT = 2000;

function words(text) {
  return new Set(text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}_-]{2,}/gu) ?? []);
}

function decodeContent(content) {
  if (!content.startsWith(PREFIX)) return content;
  const [nonce, encoded, extra] = content.slice(PREFIX.length).split(".");
  if (extra !== undefined || !/^[a-f0-9-]{36}$/u.test(nonce) || !/^[a-zA-Z0-9_-]+$/u.test(encoded ?? "")) return "";
  return Buffer.from(encoded, "base64url").toString("utf8");
}

function scoredMemory(record, terms) {
  if (typeof record.content !== "string" || typeof record.id !== "string" || !ID.test(record.id)) return undefined;
  const content = decodeContent(record.content).trim();
  if (!content) return undefined;
  const document = words(content);
  const score = Array.from(terms).filter((term) => document.has(term)).length;
  return score ? { id: record.id, content: content.slice(0, MAX_CONTENT), score } : undefined;
}

async function search({ backend, policy, project, query, limit }) {
  if (typeof query !== "string" || query.length > 512 || !query.trim() ||
    !Number.isInteger(limit) || limit < 1 || limit > 10) throw new Error("Invalid memory search");
  const terms = words(query);
  if (!terms.size) return { results: [] };

  const seen = new Set();
  const best = new Map();
  let total;
  for (let page = 0; page < MAX_PAGES; page++) {
    const offset = page * PAGE_LIMIT;
    const params = new URLSearchParams({ latest: "true", limit: String(PAGE_LIMIT), offset: String(offset) });
    const response = await backend("GET", "memories?" + params);
    if (!Array.isArray(response?.memories) || !Number.isSafeInteger(response.total) || response.total < 0 ||
      (total !== undefined && response.total !== total) ||
      response.memories.length !== Math.min(PAGE_LIMIT, Math.max(0, response.total - offset))) {
      throw new Error("Invalid or changing Agent Memory page");
    }
    total = response.total;
    for (const record of response.memories) {
      if (!record || typeof record.id !== "string" || seen.has(record.id)) {
        throw new Error("Agent Memory page did not provide a stable record set");
      }
      seen.add(record.id);
      if (!canRead(policy, project, record)) continue;
      const result = scoredMemory(record, terms);
      if (!result) continue;
      best.set(result.id, result);
      if (best.size > limit) {
        const worst = [...best.values()].sort(compare).pop();
        best.delete(worst.id);
      }
    }
    if (seen.size === total) return { results: [...best.values()].sort(compare) };
  }
  throw new Error("Agent Memory result scan exceeded its limit");
}

function compare(a, b) {
  return b.score - a.score || a.id.localeCompare(b.id);
}

export async function operate({ backend, policy, project: suppliedProject, workspace, operation, args, generation }) {
  if (!isProjectId(suppliedProject) || !args || typeof args !== "object" || Array.isArray(args)) {
    throw new Error("Invalid Agent Memory request");
  }
  const project = effectiveProject(policy, suppliedProject, workspace);
  if (operation === "health") {
    const response = await backend("GET", "health");
    const healthy = response?.status === "healthy" || response?.health?.status === "healthy";
    if (!healthy) throw new Error("Agent Memory health check failed");
    return { healthy, mode: policy.projects.get(project) ?? "shared" };
  }
  if (operation === "search") {
    return search({ backend, policy, project, query: args.query, limit: args.limit ?? 5 });
  }
  if (operation === "learn") {
    if (suppliedProject !== args.project || project !== args.project || typeof generation !== "string" ||
      generation !== args.generation || !safeLearning(args.content)) {
      throw new Error("Automatic learning scope or content could not be verified");
    }
    return operate({ backend, policy, project, workspace, operation: "save", args: { content: args.content, type: "fact" } });
  }
  if (operation === "save") {
    if (typeof args.content !== "string" || !args.content.trim() || args.content.length > MAX_CONTENT ||
      !TYPES.has(args.type ?? "fact")) throw new Error("Invalid durable memory");
    // A single token avoids superseding historical unscoped entries through upstream Jaccard deduplication.
    const content = PREFIX + randomUUID() + "." + Buffer.from(args.content.trim(), "utf8").toString("base64url");
    const result = await backend("POST", "remember", { content, type: args.type ?? "fact", project });
    const id = result?.memoryId ?? result?.memory?.id;
    if (result?.success !== true || typeof id !== "string" || !ID.test(id)) {
      throw new Error("Agent Memory save outcome could not be confirmed");
    }
    const stored = await backend("GET", "memories/" + encodeURIComponent(id));
    if (stored?.memory?.project !== project || stored.memory.content !== content) {
      throw new Error("Agent Memory save outcome could not be confirmed");
    }
    return { id, saved: true };
  }
  if (operation === "forget") {
    const id = args.memoryId;
    if (typeof id !== "string" || !ID.test(id)) throw new Error("Invalid memory ID");
    const response = await backend("GET", "memories/" + encodeURIComponent(id));
    if (response?.memory?.id !== id || !canForget(policy, project, response.memory)) {
      throw new Error("Memory is outside the current project scope");
    }
    const result = await backend("POST", "forget", { memoryId: id });
    if (result?.success !== true || result.deleted !== 1) throw new Error("Agent Memory delete outcome could not be confirmed");
    const after = await backend("GET", "memories/" + encodeURIComponent(id));
    if (after !== null) throw new Error("Agent Memory delete outcome could not be confirmed");
    return { id, deleted: true };
  }
  throw new Error("Unknown Agent Memory operation");
}
