import { spawnSync } from "node:child_process";
import { callMemory, identifyWorkspace, resolveProject } from "./adapter.js";
import { readStream } from "./private-io.js";

const cwd = process.cwd();
const [operation, ...options] = process.argv.slice(2);
const admin = 'exec /usr/bin/flock --exclusive "$HOME/.config/agent-memory-policy/lock" /usr/local/bin/node "$HOME/.local/lib/agent-memory-policy/policy-admin.js"';

try {
  if (operation === "project-id") {
    console.log(resolveProject(cwd));
  } else if (operation === "scope") {
    const [mode, ...aliases] = options;
    if (!["list", "isolated", "shared"].includes(mode)) throw new Error("Invalid project mode");
    const { project: id, root } = identifyWorkspace(cwd);
    const legacyName = id.startsWith("git:") ? id.split("/").at(-1) : undefined;
    const input = mode === "list" ? { operation: "list" } : {
      operation: "set", id, mode, aliases: [...new Set([...(legacyName ? [legacyName] : []), ...aliases])], roots: [root],
    };
    const result = spawnSync("ssh", ["-T", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes",
      "-o", "ConnectTimeout=4", "-o", "ClearAllForwardings=yes", "mini-pc", admin], {
      input: JSON.stringify(input), encoding: "utf8", timeout: 10000, maxBuffer: 128 * 1024, windowsHide: true,
    });
    if (result.status !== 0 || result.error) throw new Error("Could not verify policy update");
    const policy = JSON.parse(result.stdout);
    if (mode !== "list" && !policy.projects?.some((entry) => entry.id === id && entry.mode === mode)) {
      throw new Error("Policy readback failed");
    }
    console.log(JSON.stringify(mode === "list" ? policy : { id, mode }));
  } else if (["search", "save", "forget", "health"].includes(operation)) {
    const args = operation === "health" ? {} : JSON.parse(await readStream(process.stdin, 16 * 1024));
    console.log(JSON.stringify(callMemory(cwd, operation, args)));
  } else {
    throw new Error("Expected health, search, save, forget, project-id or scope");
  }
} catch {
  console.error("Agent Memory operation could not be verified. Do not retry a write with an unknown outcome.");
  process.exitCode = 1;
}
