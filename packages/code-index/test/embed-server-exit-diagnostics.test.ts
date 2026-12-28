import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EmbeddingServerManager } from "../src/embed/server.ts";

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close(() => reject(new Error("Could not allocate free port")));
        return;
      }
      const port = address.port;
      server.close(() => resolve(port));
    });
  });
}

describe("EmbeddingServerManager early-exit stderr diagnostics", () => {
  const dirs: string[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it("preserves the final two non-empty stderr lines across trailing warnings and install errors", async () => {
    const dir = mkdtempSync(join(tmpdir(), "p-embed-stderr-"));
    dirs.push(dir);
    const scriptPath = join(dir, "fail-mem.js");
    writeFileSync(
      scriptPath,
      [
        `#!${process.execPath}`,
        'console.error("Noise: " + "z".repeat(4500));',
        'console.error("RuntimeError: Refusing to load Qwen/Qwen3-Embedding-0.6B: insufficient system memory for the embedding model and safety reserve.");',
        'console.error("UserWarning: resource_tracker: leaked semaphore");',
        "process.exit(1);",
      ].join("\n"),
    );
    chmodSync(scriptPath, 0o755);

    const manager = new EmbeddingServerManager(await freePort(), "Qwen/Qwen3-Embedding-0.6B", {
      pythonExecutable: scriptPath,
      startupTimeoutMs: 5000,
    });

    await expect(manager.ensureStarted()).rejects.toThrow(
      /Embedding server exited before readiness \(code 1, signal null\): RuntimeError: Refusing to load .*insufficient system memory.* \| UserWarning: resource_tracker/u,
    );
  });

  it("keeps the base exit error message when stderr is empty", async () => {
    const dir = mkdtempSync(join(tmpdir(), "p-embed-silent-"));
    dirs.push(dir);
    const scriptPath = join(dir, "fail-silent.js");
    writeFileSync(scriptPath, `#!${process.execPath}\nprocess.exit(2);\n`);
    chmodSync(scriptPath, 0o755);

    const manager = new EmbeddingServerManager(await freePort(), "Qwen/Qwen3-Embedding-0.6B", {
      pythonExecutable: scriptPath,
      startupTimeoutMs: 5000,
    });

    await expect(manager.ensureStarted()).rejects.toThrow(
      /^Embedding server exited before readiness \(code 2, signal null\)$/u,
    );
  });

  it("captures SIGKILL exits and bounds oversized single-line stderr", async () => {
    const dir = mkdtempSync(join(tmpdir(), "p-embed-long-"));
    dirs.push(dir);
    const longPath = join(dir, "fail-long.js");
    writeFileSync(
      longPath,
      [
        `#!${process.execPath}`,
        `process.stderr.write("RuntimeError: " + "x".repeat(700) + "\\n   \\n\\n");`,
        "process.exit(1);",
      ].join("\n"),
    );
    chmodSync(longPath, 0o755);

    const manager = new EmbeddingServerManager(await freePort(), "Qwen/Qwen3-Embedding-0.6B", {
      pythonExecutable: longPath,
      startupTimeoutMs: 5000,
    });

    let message = "";
    try {
      await manager.ensureStarted();
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toMatch(/^Embedding server exited before readiness \(code 1, signal null\): RuntimeError: x+/u);
    expect((message.split("): ")[1] ?? "").length).toBe(500);

    const killPath = join(dir, "fail-sigkill.js");
    writeFileSync(killPath, `#!${process.execPath}\nprocess.kill(process.pid, "SIGKILL");\n`);
    chmodSync(killPath, 0o755);
    const killManager = new EmbeddingServerManager(await freePort(), "Qwen/Qwen3-Embedding-0.6B", {
      pythonExecutable: killPath,
      startupTimeoutMs: 5000,
    });
    await expect(killManager.ensureStarted()).rejects.toThrow(
      /^Embedding server exited before readiness \(code null, signal SIGKILL\)$/u,
    );
  });

  it("rejects promptly via exit grace timer even if a grandchild holds stderr open", async () => {
    const dir = mkdtempSync(join(tmpdir(), "p-embed-grandchild-"));
    dirs.push(dir);
    const scriptPath = join(dir, "exit-with-grandchild.js");
    writeFileSync(
      scriptPath,
      [
        `#!${process.execPath}`,
        'const { spawn } = require("node:child_process");',
        'console.error("RuntimeError: insufficient system memory");',
        'const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 1200)"], { stdio: "inherit", detached: true });',
        "child.unref();",
        "process.exit(1);",
      ].join("\n"),
    );
    chmodSync(scriptPath, 0o755);

    const manager = new EmbeddingServerManager(await freePort(), "Qwen/Qwen3-Embedding-0.6B", {
      pythonExecutable: scriptPath,
      startupTimeoutMs: 10_000,
    });
    const startedAt = Date.now();
    await expect(manager.ensureStarted()).rejects.toThrow(
      /Embedding server exited before readiness \(code 1, signal null\): RuntimeError: insufficient system memory/u,
    );
    expect(Date.now() - startedAt).toBeLessThan(2000);
  });

  it("stops readiness polling when child exits while a health probe is in flight", async () => {
    const dir = mkdtempSync(join(tmpdir(), "p-embed-poll-race-"));
    dirs.push(dir);
    const triggerPath = join(dir, "exit-now");
    const scriptPath = join(dir, "exit-during-poll.js");
    writeFileSync(
      scriptPath,
      [
        `#!${process.execPath}`,
        'const fs = require("node:fs");',
        `const trigger = ${JSON.stringify(triggerPath)};`,
        'setInterval(() => { if (fs.existsSync(trigger)) { console.error("RuntimeError: insufficient system memory"); process.exit(1); } }, 25);',
      ].join("\n"),
    );
    chmodSync(scriptPath, 0o755);

    const port = await freePort();
    let healthCalls = 0;
    const realFetch = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      if (String(input).includes(`127.0.0.1:${port}/health`)) {
        healthCalls++;
        if (healthCalls === 4) {
          writeFileSync(triggerPath, "1");
          await new Promise((resolve) => setTimeout(resolve, 400));
        }
        return new Response("loading", { status: 503 });
      }
      return realFetch(input, init);
    });

    const manager = new EmbeddingServerManager(port, "Qwen/Qwen3-Embedding-0.6B", {
      pythonExecutable: scriptPath,
      startupTimeoutMs: 15_000,
    });
    await expect(manager.ensureStarted()).rejects.toThrow(/insufficient system memory/u);
    const callsAfterReject = healthCalls;
    expect(callsAfterReject).toBeGreaterThanOrEqual(4);
    await new Promise((resolve) => setTimeout(resolve, 1300));
    expect(healthCalls).toBe(callsAfterReject);
  }, 15_000);
});
