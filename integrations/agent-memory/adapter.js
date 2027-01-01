import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { readPrivateFile } from "./private-io.js";
import { isProjectId } from "./project-policy.js";

const remoteCommand = 'exec /usr/bin/flock --shared "$HOME/.config/agent-memory-policy/lock" /usr/local/bin/node "$HOME/.local/lib/agent-memory-policy/gateway.js"';

function git(cwd, args) {
  // A parent agent can inherit Git overrides from another repository.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
  const result = spawnSync("git", ["-C", cwd, ...args], {
    env, encoding: "utf8", timeout: 2000, maxBuffer: 16384, windowsHide: true,
  });
  if (result.error) throw result.error;
  return result.status === 0 ? result.stdout.trim() : undefined;
}

export function normalizeOrigin(value) {
  try {
    const url = new URL(value.includes("://") ? value : value.replace(/^([^@/:]+@)?([^/:]+):(.+)$/u, "ssh://$1$2/$3"));
    if (!["https:", "http:", "ssh:", "git:"].includes(url.protocol) || !url.hostname || url.password ||
      url.search || url.hash || url.pathname.includes("%")) return undefined;
    const host = url.hostname.toLowerCase();
    const path = url.pathname.replace(/^\/|\/+$/gu, "").replace(/\.git$/u, "");
    const name = host === "github.com" ? path.toLowerCase() : path;
    const port = url.port && !(url.protocol === "ssh:" && url.port === "22") ? ":" + url.port : "";
    const id = "git:" + host + port + "/" + name;
    return name.split("/").length >= 2 && isProjectId(id) ? id : undefined;
  } catch {
    return undefined;
  }
}

export function identifyWorkspace(cwd) {
  if (typeof cwd !== "string" || !isAbsolute(cwd)) throw new Error("Missing workspace");
  const physical = realpathSync(cwd);
  const root = git(physical, ["rev-parse", "--show-toplevel"]);
  const common = root && git(root, ["rev-parse", "--git-common-dir"]);
  const gitDirectory = common ? realpathSync(resolve(root, common)) : undefined;
  const workspace = [...new Set([physical, root, gitDirectory].filter(Boolean))];
  const origin = root && git(root, ["config", "--local", "--get", "remote.origin.url"]);
  const project = origin ? normalizeOrigin(origin) :
    "local:" + createHash("sha256").update(gitDirectory ?? physical).digest("hex");
  if (!project) throw new Error("Cannot verify Git project origin");
  return { project, root: root ?? physical, workspace };
}

export function resolveProject(cwd) {
  return identifyWorkspace(cwd).project;
}

function credential() {
  const file = readPrivateFile(join(homedir(), ".p/config.env"), 64 * 1024);
  const matches = [...file.matchAll(/^\s*(?:export\s+)?AGENTMEMORY_SECRET\s*=\s*(?:'([^'\r\n]+)'|"([^"\r\n]+)"|([^\s#\r\n]+))\s*$/gmu)];
  if (matches.length !== 1) throw new Error("Could not read the Agent Memory credential");
  const value = matches[0][1] ?? matches[0][2] ?? matches[0][3];
  if (!value || /[\u0000-\u001f\u007f]/u.test(value)) throw new Error("Invalid Agent Memory credential");
  return value;
}

export function callMemory(cwd, operation, args = {}) {
  const { project, workspace } = identifyWorkspace(cwd);
  const result = spawnSync(process.platform === "win32" ? "ssh.exe" : "/usr/bin/ssh", [
    "-T", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes", "-o", "ConnectTimeout=4",
    "-o", "ConnectionAttempts=1", "-o", "ClearAllForwardings=yes", "-o", "ForwardAgent=no",
    "-o", "ForwardX11=no", "-o", "PermitLocalCommand=no", "-o", "ProxyCommand=none", "-o", "ProxyJump=none",
    "mini-pc", remoteCommand,
  ], {
    env: Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("AGENTMEMORY_"))),
    input: JSON.stringify({ credential: credential(), project, workspace, operation, args }),
    encoding: "utf8", timeout: 25000, maxBuffer: 256 * 1024, windowsHide: true,
  });
  if (result.status !== 0 || result.error) throw new Error("Agent Memory operation unavailable");
  const response = JSON.parse(result.stdout);
  if (response.error || response.project !== project || !/^[a-f0-9]{64}$/u.test(response.generation ?? "")) {
    throw new Error("Agent Memory operation could not be verified");
  }
  return response;
}
