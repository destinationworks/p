import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { operate } from "./memory-service.js";
import { readPrivateFile, readStream } from "./private-io.js";
import { isProjectId, loadPolicy } from "./project-policy.js";

const policyPath = join(homedir(), ".config/agent-memory-policy/projects.json");
const base = "http://127.0.0.1:3111/agentmemory/";

async function main() {
  const request = JSON.parse(await readStream(process.stdin, 64 * 1024));
  const { credential, project, workspace, operation, args } = request;
  if (!isProjectId(project) || typeof credential !== "string" || !credential ||
    credential.length > 4096 || /[\u0000-\u001f\u007f]/u.test(credential)) throw new Error("Invalid request");
  const config = readPrivateFile(policyPath, 64 * 1024, true);
  const policy = loadPolicy(JSON.parse(config));
  const generation = createHash("sha256").update(config).digest("hex");
  const deadline = AbortSignal.timeout(12000);
  const backend = async (method, route, body) => {
    const response = await fetch(base + route, {
      method,
      redirect: "error",
      signal: AbortSignal.any([deadline, AbortSignal.timeout(5000)]),
      headers: { authorization: "Bearer " + credential, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (response.status === 404 && method === "GET" && route.startsWith("memories/")) return null;
    if (!response.ok) throw new Error("Agent Memory operation failed");
    return JSON.parse(await readStream(response.body, 2 * 1024 * 1024));
  };
  const result = await operate({ backend, policy, project, workspace, operation, args, generation });
  if (readPrivateFile(policyPath, 64 * 1024, true) !== config) throw new Error("Agent Memory policy changed");
  process.stdout.write(JSON.stringify({ ...result, project, generation }) + "\n");
}

main().catch(() => {
  process.exitCode = 1;
  process.stdout.write('{"error":"Agent Memory policy or operation could not be verified"}\n');
});
