import { isStopWord } from "./query-stop-words.js";

const PURE_NUMERIC_OR_DATE = /^\d+(?:[._\/-]\d+)*$/u;
const PATH_ROOT_PREFIX = /^(?:users|home|private|var|tmp|opt|usr|etc|volumes)\//iu;
const FILE_EXTENSIONS = new Set([
  "js", "mjs", "cjs", "ts", "tsx", "jsx", "rs", "py", "go", "sh", "zsh",
  "json", "jsonl", "yaml", "yml", "toml", "md", "txt", "sql", "css", "html",
]);
const TECH_TWO_CHAR = new Set(["ci", "cd", "db", "ui", "os", "pr", "vm", "ip", "ts", "js", "rs", "py", "kv"]);

const SYSTEM_BLOCK_TAGS = [
  "ADDITIONAL_METADATA",
  "USER_SETTINGS_CHANGE",
  "voice_instructions",
  "SYSTEM_MESSAGE",
  "environment_context",
  "turn_aborted",
  "user_instructions",
];

// Linear-time O(N) tag-block scanner; removes unclosed truncated system blocks too.
export function scanTagBlocks(text, tag, { removeUnclosed = false, collect = null } = {}) {
  const lower = text.toLowerCase();
  const openPrefix = "<" + tag.toLowerCase();
  const closeToken = "</" + tag.toLowerCase() + ">";
  let out = "";
  let pos = 0;

  while (pos < text.length) {
    const start = lower.indexOf(openPrefix, pos);
    if (start === -1) {
      out += text.slice(pos);
      break;
    }
    const nextChar = lower[start + openPrefix.length];
    if (nextChar !== ">" && nextChar !== " " && nextChar !== "\t" && nextChar !== "\n" && nextChar !== "\r") {
      out += text.slice(pos, start + openPrefix.length);
      pos = start + openPrefix.length;
      continue;
    }
    const openEnd = text.indexOf(">", start + openPrefix.length);
    if (openEnd === -1) {
      if (removeUnclosed) {
        out += text.slice(pos, start);
        break;
      }
      out += text.slice(pos);
      break;
    }
    const closeIdx = lower.indexOf(closeToken, openEnd + 1);
    if (closeIdx === -1) {
      if (removeUnclosed) {
        out += text.slice(pos, start);
        break;
      }
      out += text.slice(pos);
      break;
    }
    out += text.slice(pos, start) + " ";
    if (collect) collect.push(text.slice(openEnd + 1, closeIdx));
    pos = closeIdx + closeToken.length;
  }
  return out;
}

function stripLooseXmlTags(text) {
  let out = "";
  let pos = 0;
  while (pos < text.length) {
    const lt = text.indexOf("<", pos);
    if (lt === -1) {
      out += text.slice(pos);
      break;
    }
    const after = text[lt + 1] ?? "";
    const checkChar = after === "/" ? (text[lt + 2] ?? "") : after;
    if (!/[A-Za-z_]/u.test(checkChar)) {
      out += text.slice(pos, lt + 1);
      pos = lt + 1;
      continue;
    }
    const gt = text.indexOf(">", lt + 1);
    if (gt === -1) {
      out += text.slice(pos, lt);
      break;
    }
    const nl = text.indexOf("\n", lt + 1);
    if (nl !== -1 && nl < gt) {
      out += text.slice(pos, lt + 1);
      pos = lt + 1;
      continue;
    }
    out += text.slice(pos, lt) + " ";
    pos = gt + 1;
  }
  return out;
}

export function extractLatestTalkerUserUtterance(text) {
  if (typeof text !== "string" || !text.includes("<")) return "";
  // Strip <voice_instructions> first so prose mentions of <talker_agent_context> inside it never interfere.
  const withoutVoice = scanTagBlocks(text, "voice_instructions", { removeUnclosed: true });
  const blocks = [];
  scanTagBlocks(withoutVoice, "talker_agent_context", { removeUnclosed: false, collect: blocks });
  if (!blocks.length) {
    const openIdx = withoutVoice.toLowerCase().lastIndexOf("<talker_agent_context");
    if (openIdx !== -1) {
      const openEnd = withoutVoice.indexOf(">", openIdx);
      if (openEnd !== -1) blocks.push(withoutVoice.slice(openEnd + 1));
    }
  }
  if (!blocks.length) return "";

  const latestBlock = blocks[blocks.length - 1];
  const lines = latestBlock.split(/\r?\n/u);
  let latestUserLines = [];
  let inUser = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const userMatch = /^(?:\[[^\]]{1,48}\]\s*)?user\s*:\s*(.*)$/iu.exec(line);
    if (userMatch) {
      let utterance = userMatch[1].trim();
      if (utterance.length >= 2 && utterance.startsWith('"') && utterance.endsWith('"')) {
        utterance = utterance.slice(1, -1).trim();
      }
      if (!inUser) {
        latestUserLines = utterance ? [utterance] : [];
        inUser = true;
      } else if (utterance) {
        latestUserLines.push(utterance);
      }
      continue;
    }
    const talkerMatch = /^(?:\[[^\]]{1,48}\]\s*)?talker\s*:/iu.test(line);
    if (talkerMatch) {
      inUser = false;
      continue;
    }
    if (inUser) {
      latestUserLines.push(line);
    }
  }
  return latestUserLines.join(" ").trim();
}

function redactBoilerplateAndSecrets(text) {
  // Drop a whole statement for free-form disclosures. Strip an inline assignment
  // only when its value is a single, bounded token with an unambiguous end.
  const sensitive = /(?:\b(?:password|passphrase|api[ _-]?key|(?:access[_-]|refresh[_-])?token|secret|bearer|authorization|credential|private[ _-]?key|customer|patient|client\s+name|account\s+(?:id|number))\b|парол|токен|ключ\s+api|клиент|номер\s+сч[её]та)/iu;
  const safeText = stripLooseXmlTags(text.normalize("NFKC"))
    .replace(/\b(?:token|secret|api[_-]?key)=[a-z0-9_-]+(?=\s|$)/giu, " ")
    .replace(/\[file\s+"[^"\r\n]*"\]/giu, " ")
    .split(/(?<=[.!?])\s+|\r?\n+/u)
    .filter(statement => !sensitive.test(statement))
    .join(" ");
  return safeText
    .replace(/\[\d{4}-\d{2}-\d{2}[^\]\n]{0,48}\]/gu, " ")
    .replace(/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?\b/giu, " ")
    .replace(/^\s*(?:\$|%|❯|>>>)\s+/gmu, " ")
    .replace(/(?:^|(?<=\s))[^\s@]+@[^\s@]+/gu, " ")
    .replace(/https?:\/\/\S+/giu, " ")
    .replace(/file:\/\/\S+/giu, " ")
    .replace(/\b(?:api[_-]?key|token|password|secret|bearer|authorization)\s*[:=]\s*\S+/giu, " ")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/giu, " ")
    .replace(/\b[A-Za-z0-9_]+(?:-[A-Za-z0-9_]+)+\b/gu, (m) => (m.length <= 48 && !/[A-Za-z0-9_]{20,}/u.test(m) ? m : " "))
    .replace(/\b[A-Za-z0-9_]{24,}\b/gu, " ");
}

export function stripPromptBoilerplate(prompt) {
  if (typeof prompt !== "string" || !prompt) return "";
  // Strip system blocks before slicing to 16KB so oversized blocks cannot hide or leak into the query.
  let text = prompt.slice(0, 512 * 1024);
  for (const tag of SYSTEM_BLOCK_TAGS) {
    text = scanTagBlocks(text, tag, { removeUnclosed: true });
  }

  const userRequests = [];
  scanTagBlocks(text, "USER_REQUEST", { removeUnclosed: false, collect: userRequests });
  const joinedUserRequests = userRequests.join(" ").trim();
  if (joinedUserRequests) {
    text = joinedUserRequests;
    for (const tag of SYSTEM_BLOCK_TAGS) {
      text = scanTagBlocks(text, tag, { removeUnclosed: true });
    }
  }

  const voiceFallback = extractLatestTalkerUserUtterance(text);
  const withoutTalker = scanTagBlocks(text, "talker_agent_context", { removeUnclosed: true });
  const cleanedOutside = redactBoilerplateAndSecrets(withoutTalker.slice(0, 16384)).trim();

  if (cleanedOutside) {
    const outsideUnits = extractQueryUnits(cleanedOutside, { minSingleLength: 3, stripBoilerplate: false });
    if (outsideUnits.length > 0 || !voiceFallback) return cleanedOutside;
  }
  return voiceFallback ? redactBoilerplateAndSecrets(voiceFallback.slice(0, 16384)).trim() : "";
}

export function tokenizeRaw(text) {
  if (typeof text !== "string" || !text) return [];
  return text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+(?:[._\/-][\p{L}\p{N}]+)*/gu) ?? [];
}

function expandPathTokens(token) {
  if (!token.includes("/")) return [token];
  const segments = token.split("/").filter(Boolean);
  if (segments.length <= 2 && !PATH_ROOT_PREFIX.test(token) && token.length <= 32) {
    return [token];
  }
  const kept = [];
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (i === 0 && ["users", "home", "private", "var", "tmp", "opt", "usr", "etc", "volumes"].includes(seg)) continue;
    if (i === 1 && segments[0] === "users") continue;
    if (["dev", "src", "lib", "local", "share", "config"].includes(seg) && segments.length > 2) continue;
    if (seg.length >= 3 || seg.includes("-") || seg.includes("_") || seg.includes(".")) kept.push(seg);
  }
  return kept;
}

export function splitCompoundParts(token) {
  return token
    .split(/[._\/-]+/u)
    .filter((part) => part.length >= 2 && !PURE_NUMERIC_OR_DATE.test(part) && !isStopWord(part) && !FILE_EXTENSIONS.has(part));
}

export function isCompoundIdentifier(token) {
  if (typeof token !== "string" || token.length < 5 || token.length > 48) return false;
  if (!/[._\/-]/u.test(token)) return false;
  if (!/\p{L}/u.test(token)) return false;
  if (PURE_NUMERIC_OR_DATE.test(token) || isStopWord(token)) return false;
  const parts = token.split(/[._\/-]+/u).filter(Boolean);
  if (parts.length < 2) return false;
  const informative = parts.filter((part) => part.length >= 2 && !PURE_NUMERIC_OR_DATE.test(part) && !isStopWord(part) && !FILE_EXTENSIONS.has(part));
  return informative.length >= 1 && informative.some((part) => part.length >= 3 || parts.length >= 2);
}

export function extractQueryUnits(text, { minSingleLength = 3, stripBoilerplate = true } = {}) {
  const cleaned = stripBoilerplate ? stripPromptBoilerplate(text) : String(text ?? "");
  const rawTokens = tokenizeRaw(cleaned);
  const seen = new Set();
  const units = [];

  for (const rawToken of rawTokens) {
    for (const token of expandPathTokens(rawToken)) {
      if (token.length > 48 || PURE_NUMERIC_OR_DATE.test(token) || isStopWord(token)) continue;
      const compound = isCompoundIdentifier(token);
      if (!compound && token.length < minSingleLength && !(minSingleLength <= 3 && TECH_TWO_CHAR.has(token))) continue;
      if (!/\p{L}/u.test(token) && token.length < 4) continue;
      if (seen.has(token)) continue;
      seen.add(token);
      const parts = compound ? splitCompoundParts(token) : [];
      units.push({ raw: token, parts, isCompound: compound });
      if (units.length >= 24) return units;
    }
  }
  return units;
}

export function hasMinimumQuerySignal(units) {
  if (!Array.isArray(units) || units.length === 0) return false;
  if (units.length >= 2) return true;
  return units[0].isCompound === true;
}

export function buildAutoRecallQuery(prompt) {
  if (typeof prompt !== "string" || !prompt.trim()) return "";
  const units = extractQueryUnits(prompt, { minSingleLength: 3, stripBoilerplate: true });
  if (!hasMinimumQuerySignal(units)) return "";
  let query = "";
  for (const unit of units) {
    if (query.length + unit.raw.length + 1 > 512) break;
    query = query ? query + " " + unit.raw : unit.raw;
  }
  return query;
}

export function indexDocumentTokens(text) {
  const tf = new Map();
  let length = 0;
  for (const rawToken of tokenizeRaw(text)) {
    for (const token of expandPathTokens(rawToken)) {
      if (token.length > 48 || PURE_NUMERIC_OR_DATE.test(token) || isStopWord(token)) continue;
      if (token.length >= 2) {
        tf.set(token, (tf.get(token) ?? 0) + 1);
        length++;
      }
      if (/[._\/-]/u.test(token)) {
        for (const part of splitCompoundParts(token)) {
          if (part !== token) {
            tf.set(part, (tf.get(part) ?? 0) + 1);
          }
        }
      }
    }
  }
  return { tf, length };
}
