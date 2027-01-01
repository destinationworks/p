const gitId = /^git:[a-z0-9.-]+(?::[0-9]{1,5})?\/[A-Za-z0-9._/-]+$/u;
const localId = /^local:[a-f0-9]{64}$/u;

export function isProjectId(value) {
  if (typeof value !== "string" || value.length > 512) return false;
  if (localId.test(value)) return true;
  return gitId.test(value) && !value.endsWith(".git") &&
    value.split("/").every((part) => part && part !== "." && part !== "..");
}

function normalize(value) {
  if (typeof value !== "string" || !value.trim() || value.length > 2048) return undefined;
  const tag = value.trim().replaceAll("\\", "/").replace(/\/+$/u, "");
  return /^(?:[a-z]:\/|\/\/)/iu.test(tag) ? tag.toLowerCase() : tag;
}

function allowKeys(value, keys) {
  return value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).every((key) => keys.includes(key));
}

export function loadPolicy(value) {
  if (!allowKeys(value, ["version", "projects"]) || value.version !== 1 || !Array.isArray(value.projects)) {
    throw new Error("Invalid Agent Memory project policy");
  }
  const projects = new Map();
  const aliases = new Map();
  const roots = new Map();
  for (const project of value.projects) {
    if (!allowKeys(project, ["id", "mode", "aliases", "roots"]) || !isProjectId(project.id) ||
      projects.has(project.id) || !["shared", "isolated"].includes(project.mode) ||
      !Array.isArray(project.aliases) || !Array.isArray(project.roots)) {
      throw new Error("Invalid Agent Memory project entry");
    }
    projects.set(project.id, project.mode);
    for (const alias of project.aliases) {
      const key = normalize(alias);
      if (!key || (/^(?:git|local):/u.test(key) && !isProjectId(key))) throw new Error("Invalid historical project alias");
      if (!aliases.has(key)) aliases.set(key, new Set());
      aliases.get(key).add(project.id);
    }
    for (const root of project.roots) {
      const key = normalize(root);
      if (!key || !/^(?:\/|[a-z]:\/)/u.test(key) || roots.has(key) ||
        key.split("/").some((part) => part === ".." || part === ".")) {
        throw new Error("Invalid or duplicate project root");
      }
      roots.set(key, project.id);
    }
  }
  return { projects, aliases, roots, restricted: Array.from(projects.values()).includes("isolated") };
}

function candidates(policy, raw) {
  const value = normalize(raw);
  if (!value) return [];
  const matches = new Set(policy.aliases.get(value));
  if (isProjectId(value) && (matches.size === 0 || policy.projects.has(value))) matches.add(value);
  if (/^(?:\/|[a-z]:\/)/u.test(value)) {
    if (value.split("/").some((part) => part === "." || part === "..")) return [];
    for (const [root, id] of policy.roots) {
      if (value === root || value.startsWith(root + "/")) matches.add(id);
    }
  }
  return [...matches];
}

export function effectiveProject(policy, id, workspace = []) {
  const matches = new Set(candidates(policy, id));
  if (!Array.isArray(workspace) || workspace.length > 3) throw new Error("Invalid workspace identity");
  for (const path of workspace) {
    if (typeof path !== "string" || !/^(?:\/|[a-z]:[\\/])/iu.test(path)) {
      throw new Error("Invalid workspace identity");
    }
    for (const owner of candidates(policy, path)) matches.add(owner);
  }
  if (matches.size !== 1) throw new Error("Ambiguous or changed Agent Memory project");
  return matches.values().next().value;
}

function recordOwner(policy, record) {
  const found = new Set([...candidates(policy, record.project), ...candidates(policy, record.cwd)]);
  return found.size === 1 ? found.values().next().value : undefined;
}

function personalPreference(record) {
  if (typeof record.project === "string" && /^orust[a-f0-9]{32}$/u.test(record.project)) return true;
  if (record.type !== "preference" || typeof record.content !== "string" ||
    record.content.length > 4096 || !record.content.startsWith("{")) return false;
  try {
    const body = JSON.parse(record.content);
    return body?.namespace === record.project && typeof body.namespace === "string" &&
      typeof body.key === "string" && typeof body.value_b64 === "string" && typeof body.nonce === "string";
  } catch {
    return false;
  }
}

export function canRead(policy, project, record) {
  if (personalPreference(record)) return false;
  const owner = recordOwner(policy, record);
  if (policy.projects.get(project) === "isolated") return owner === project;
  return owner ? policy.projects.get(owner) !== "isolated" : !policy.restricted;
}

export function canForget(policy, project, record) {
  return !personalPreference(record) && recordOwner(policy, record) === project;
}
