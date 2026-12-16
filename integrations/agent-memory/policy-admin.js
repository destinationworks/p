import { randomUUID } from "node:crypto";
import { renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { readPrivateFile, readStream } from "./private-io.js";
import { loadPolicy } from "./project-policy.js";

const file = join(homedir(), ".config/agent-memory-policy/projects.json");

try {
  const request = JSON.parse(await readStream(process.stdin, 64 * 1024));
  const current = readPrivateFile(file, 64 * 1024, true);
  const policy = JSON.parse(current);
  loadPolicy(policy);
  if (request.operation === "set") {
    const previous = policy.projects.find((project) => project.id === request.id);
    const aliases = [...new Set([...(previous?.aliases ?? []), ...request.aliases])];
    const roots = [...new Set([...(previous?.roots ?? []), ...request.roots])];
    const next = { id: request.id, mode: request.mode, aliases, roots };
    policy.projects = policy.projects.filter((project) => project.id !== request.id).concat(next);
    loadPolicy(policy);
    const candidate = file + "." + randomUUID();
    try {
      writeFileSync(candidate, JSON.stringify(policy, null, 2) + "\n", { mode: 0o600, flag: "wx", flush: true });
      renameSync(candidate, file);
    } finally {
      rmSync(candidate, { force: true });
    }
  } else if (request.operation !== "list") {
    throw new Error("Unknown policy operation");
  }
  process.stdout.write(JSON.stringify(policy) + "\n");
} catch {
  process.stderr.write("Agent Memory project policy could not be verified or updated.\n");
  process.exitCode = 1;
}
