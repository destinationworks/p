import { randomUUID } from "node:crypto";
import { safeLearning } from "./learning-content.js";
import { canForget, canRead, effectiveProject, isProjectId } from "./project-policy.js";
import { extractQueryUnits, hasMinimumQuerySignal, indexDocumentTokens } from "./query-terms.js";

const PREFIX = "agent-memory-policy-v1:";
const TYPES = new Set(["fact", "pattern", "preference", "architecture", "bug", "workflow"]);
const ID = /^[a-zA-Z0-9_.:-]{1,128}$/u;
const PAGE_LIMIT = 64;
const MAX_PAGES = 512;
const MAX_CONTENT = 2000;

const RECOVERED_HEADER_RE = /^Recovered Codex memory source:\s*([^\n]+?)(?:\s+\(chunk\s+\d+\/\d+\))?\r?\n+/iu;
function decodeContent(content) {
  if (!content.startsWith(PREFIX)) return content;
  const [nonce, encoded, extra] = content.slice(PREFIX.length).split(".");
  if (extra !== undefined || !/^[a-f0-9-]{36}$/u.test(nonce) || !/^[a-zA-Z0-9_-]+$/u.test(encoded ?? "")) return "";
  return Buffer.from(encoded, "base64url").toString("utf8");
}

function cleanRecoveredBody(decoded) {
  return decoded
    .replace(RECOVERED_HEADER_RE, "")
    .replace(/\bcwd=(?:"[^"\r\n]+"|'[^'\r\n]+'|[^\s`'")]+)[`'")\],;:]*/gu, " ")
    .trim();
}

function recordTimestamp(record) {
  const raw = record.updatedAt ?? record.createdAt;
  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || raw <= 0) return 0;
    return raw < 1e11 ? raw * 1000 : raw;
  }
  if (typeof raw !== "string") return 0;
  const trimmed = raw.trim();
  if (!trimmed) return 0;
  if (/^\d{10,16}$/u.test(trimmed)) {
    const num = Number(trimmed);
    if (!Number.isFinite(num) || num <= 0) return 0;
    return trimmed.length <= 10 ? num * 1000 : num;
  }
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? parsed : 0;
}

function unitTermFrequency(tfMap, unit) {
  if (!unit.isCompound) return tfMap.get(unit.raw) ?? 0;
  const exact = tfMap.get(unit.raw) ?? 0;
  if (exact > 0) return exact * 1.25;
  if (unit.parts.length >= 2 && unit.parts.every((part) => (tfMap.get(part) ?? 0) > 0)) {
    return Math.min(...unit.parts.map((part) => tfMap.get(part) ?? 0));
  }
  return 0;
}

async function search({ backend, policy, project, query, limit, purpose, scope }) {
  if (typeof query !== "string" || query.length > 512 || !query.trim() ||
    !Number.isInteger(limit) || limit < 1 || limit > 10 ||
    (purpose !== undefined && purpose !== "auto_recall" && purpose !== "manual") ||
    (scope !== undefined && scope !== "project" && scope !== "all")) {
    throw new Error("Invalid memory search");
  }

  const autoRecall = purpose === "auto_recall";

  const queryUnits = autoRecall
    ? extractQueryUnits(query)
    : [...new Set(query.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}_-]{2,}/gu) ?? [])].map(raw => ({ raw }));
  if (!queryUnits.length) return { results: [] };
  if (autoRecall && !hasMinimumQuerySignal(queryUnits)) return { results: [] };

  const seen = new Set();
  const docs = [];
  let total;
  let totalDocLen = 0;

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
      if (!ID.test(record.id) || typeof record.content !== "string") continue;
      if (!canRead(policy, project, record)) continue;

      const owned = canForget(policy, project, record);
      if (scope === "project" && !owned) continue;
      const isV1 = record.content.startsWith(PREFIX);
      const decoded = decodeContent(record.content).trim();
      if (!decoded) continue;

      const sourceKind = isV1 ? "v1"
        : decoded.startsWith("Recovered Codex memory source:") ? "recovered" : "raw";
      const sourceWeight = sourceKind === "v1" ? 1.5 : sourceKind === "recovered" ? 0.55 : 1.0;
      const bodyText = sourceKind === "recovered" ? cleanRecoveredBody(decoded) : decoded;
      if (!bodyText) continue;

      const { tf, length } = autoRecall ? indexDocumentTokens(bodyText) : {
        tf: new Map((bodyText.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}_-]{2,}/gu) ?? []).map(term => [term, 1])),
        length: 1,
      };
      if (length === 0) continue;

      docs.push({
        id: record.id,
        content: bodyText.slice(0, MAX_CONTENT),
        ts: recordTimestamp(record),
        sourceWeight,
        owned,
        frequencies: queryUnits.map(unit => unitTermFrequency(tf, unit)),
        length,
      });
      totalDocLen += length;
    }
    if (seen.size === total) break;
    if (page === MAX_PAGES - 1) throw new Error("Agent Memory result scan exceeded its limit");
  }

  if (!docs.length) return { results: [] };

  const N = docs.length;
  const avgdl = Math.max(1, totalDocLen / N);
  const k1 = 1.2;
  const b = 0.75;

  const idfs = queryUnits.map((_, index) => {
    let df = 0;
    for (const doc of docs) {
      if (doc.frequencies[index] > 0) df++;
    }
    return Math.log(1 + (N - df + 0.5) / (df + 0.5));
  });
  const totalIdf = idfs.reduce((sum, v) => sum + v, 0);
  if (totalIdf <= 0) return { results: [] };

  const nowMs = Date.now();
  const candidates = [];

  for (const doc of docs) {
    let matchedUnits = 0;
    let matchedIdf = 0;
    let rawBm25 = 0;
    const lenNorm = 1 - b + b * (doc.length / avgdl);

    for (let i = 0; i < queryUnits.length; i++) {
      const idf = idfs[i];
      const tf = doc.frequencies[i];
      if (tf > 0) {
        matchedUnits++;
        matchedIdf += idf;
        rawBm25 += idf * ((tf * (k1 + 1)) / (tf + k1 * lenNorm));
      }
    }

    if (matchedUnits < (autoRecall ? Math.min(2, queryUnits.length) : 1)) continue;
    const coverage = matchedIdf / totalIdf;
    const normBm25 = rawBm25 / totalIdf;
    const ageDays = doc.ts > 0 ? Math.max(0, (nowMs - doc.ts) / 86400000) : 365;
    const recencyBoost = 1 + 0.25 * Math.exp(-ageDays / 30);
    const scopeBoost = doc.owned ? 1.35 : 1.0;
    const score = normBm25 * doc.sourceWeight * scopeBoost * recencyBoost;

    if (autoRecall) {
      if (coverage < 0.45 || score < 0.45) continue;
    }

    candidates.push({
      id: doc.id,
      content: doc.content,
      score: autoRecall ? Math.round(score * 10000) / 10000 : matchedUnits,
      ts: autoRecall ? doc.ts : 0,
    });
  }

  candidates.sort(compare);
  return {
    results: candidates.slice(0, limit).map(({ id, content, score }) => ({ id, content, score })),
  };
}

function compare(a, b) {
  return b.score - a.score || b.ts - a.ts || a.id.localeCompare(b.id);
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
    return search({
      backend,
      policy,
      project,
      query: args.query,
      limit: args.limit ?? 5,
      purpose: args.purpose,
      scope: args.scope,
    });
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
