import { spawn } from "node:child_process";
import { connect } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export interface EmbeddingServerManagerOptions {
  pythonExecutable: string;
  startupTimeoutMs: number;
  configPath?: string;
  onLog?: (level: "debug" | "error", message: string) => void;
}

const DEFAULT_SERVER_OPTIONS: EmbeddingServerManagerOptions = {
  pythonExecutable: "python3",
  startupTimeoutMs: 120_000,
};
const SERVER_STOP_TIMEOUT_MS = 5_000;
const PORT_PROBE_TIMEOUT_MS = 1_000;
const READINESS_POLL_INTERVAL_MS = 1_000;

/**
 * Manages the lifecycle of the Python embedding server subprocess.
 * Starts the server on demand, polls /health until ready, and cleans up on exit.
 */
export class EmbeddingServerManager {
  private child: ReturnType<typeof spawn> | null = null;
  private scriptPath: string;
  private port: number;
  private model: string;
  private startPromise: Promise<boolean> | undefined;
  private stopPromise: Promise<void> | undefined;
  private options: EmbeddingServerManagerOptions;

  constructor(
    port: number = 18742,
    model: string = "Qwen/Qwen3-Embedding-0.6B",
    options: Partial<EmbeddingServerManagerOptions> = {},
  ) {
    this.port = port;
    this.model = model;
    this.options = { ...DEFAULT_SERVER_OPTIONS, ...options };
    // Resolve the Python script relative to this package
    this.scriptPath = path.join(__dirname, "..", "..", "embedding_server.py");
  }

  /**
   * Start the embedding server if not already running.
   * Always checks health first to detect externally-killed servers.
   * Returns true if this instance started the server, false if already running.
   */
  async ensureStarted(signal?: AbortSignal): Promise<boolean> {
    if (this.stopPromise) await this.stopPromise;
    // Always check health — server could have died externally
    if (await this.checkHealth()) return false;

    // Server is down — restart
    if (this.startPromise) return this.startPromise;
    this.startPromise = this.start(signal).finally(() => {
      this.startPromise = undefined;
    });
    return this.startPromise;
  }

  private async start(signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted) throw signal.reason ?? new Error("Embedding server startup cancelled");

    // Check if something is already listening on the port
    const alreadyRunning = await this.checkHealth();
    if (alreadyRunning) {
      this.options.onLog?.("debug", `Embedding server already running on port ${this.port}`);
      return false;
    }
    // A slow /health answer does not mean the server is gone. Spawning while a server is busy, still loading,
    // or our own child is alive only creates a duplicate that loads the model and cannot bind the port.
    if (this.childIsAlive() || (await this.portHasListener())) {
      this.options.onLog?.(
        "debug",
        `Embedding server on port ${this.port} is busy or still starting; waiting for readiness`,
      );
      await this.waitForReadiness(signal);
      return false;
    }

    this.options.onLog?.("debug", `Starting embedding server on port ${this.port}`);

    return new Promise((resolve, reject) => {
      let settled = false;
      let pollTimer: ReturnType<typeof setTimeout> | undefined;
      let closeTimer: ReturnType<typeof setTimeout> | undefined;
      let stderrTail = "";
      const settle = (callback: () => void) => {
        if (settled) return;
        settled = true;
        if (pollTimer) clearTimeout(pollTimer);
        if (closeTimer) clearTimeout(closeTimer);
        signal?.removeEventListener("abort", onAbort);
        callback();
      };
      const rejectExit = (code: number | null, exitSignal: NodeJS.Signals | null) => {
        const lines = stderrTail
          .split(/\r?\n/u)
          .map((line) => line.trim())
          .filter(Boolean)
          .slice(-2);
        const detail =
          lines.length === 1 ? lines[0].slice(0, 500) : lines.map((line) => line.slice(0, 248)).join(" | ");
        const suffix = detail ? `: ${detail}` : "";
        const message = `Embedding server exited before readiness (code ${code}, signal ${exitSignal})${suffix}`;
        settle(() => reject(new Error(message)));
      };
      const onAbort = () => {
        this.kill();
        settle(() => reject(signal?.reason ?? new Error("Embedding server startup cancelled")));
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      const arguments_ = [this.scriptPath, "--port", String(this.port), "--model", this.model];
      if (this.options.configPath) arguments_.push("--config", this.options.configPath);
      const child = spawn(this.options.pythonExecutable, arguments_, {
        stdio: ["ignore", "pipe", "pipe"],
        detached: false,
        env: { ...process.env, PYTORCH_ENABLE_MPS_FALLBACK: "1" },
      });
      this.child = child;

      child.stdout?.on("data", (data) => {
        const text = data.toString().trim();
        if (text) this.options.onLog?.("debug", text);
      });

      child.stderr?.on("data", (data) => {
        const chunk = data.toString();
        stderrTail = `${stderrTail}${chunk}`.slice(-4_096);
        const text = chunk.trim();
        if (text) this.options.onLog?.("error", text);
      });

      child.on("error", (err) => {
        if (this.child === child) this.child = null;
        settle(() => reject(new Error(`Failed to start embedding server: ${err.message}`)));
      });

      child.on("exit", (code, exitSignal) => {
        if (this.child === child) {
          this.options.onLog?.("error", `Embedding server exited with code ${code}, signal ${exitSignal}`);
          this.child = null;
        }
        if (!settled) closeTimer = setTimeout(() => rejectExit(code, exitSignal), 250);
      });

      child.on("close", (code, exitSignal) => rejectExit(code, exitSignal));

      const deadline = Date.now() + this.options.startupTimeoutMs;
      const poll = async () => {
        const ok = await this.checkHealth();
        if (settled) return;
        if (ok) {
          this.options.onLog?.("debug", "Embedding server ready");
          settle(() => resolve(true));
          return;
        }
        if (Date.now() >= deadline) {
          this.kill();
          settle(() => reject(new Error("Embedding server failed to start within timeout")));
          return;
        }
        pollTimer = setTimeout(() => void poll(), 1000);
      };

      pollTimer = setTimeout(() => void poll(), 2000);
    });
  }

  /**
   * Kill the managed server process.
   */
  kill(): void {
    void this.stop();
  }

  /** Stop the managed process and wait until it no longer owns the port. */
  async stop(): Promise<void> {
    if (this.stopPromise) return this.stopPromise;
    const child = this.child;
    this.child = null;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;

    const operation = new Promise<void>((resolve) => {
      let forceTimer: ReturnType<typeof setTimeout> | undefined;
      let giveUpTimer: ReturnType<typeof setTimeout> | undefined;
      const finish = () => {
        if (forceTimer) clearTimeout(forceTimer);
        if (giveUpTimer) clearTimeout(giveUpTimer);
        child.removeListener("exit", finish);
        child.removeListener("error", finish);
        resolve();
      };
      child.once("exit", finish);
      child.once("error", finish);
      child.kill("SIGTERM");
      forceTimer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
        giveUpTimer = setTimeout(finish, 1_000);
      }, SERVER_STOP_TIMEOUT_MS);
    });
    this.stopPromise = operation;
    try {
      await operation;
    } finally {
      if (this.stopPromise === operation) this.stopPromise = undefined;
    }
  }

  async waitUntilIdle(timeoutMs: number = 1_000): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const remainingMs = deadline - Date.now();
      try {
        const response = await fetch(`http://127.0.0.1:${this.port}/health`, {
          signal: AbortSignal.timeout(Math.min(500, Math.max(1, remainingMs))),
        });
        if (!response.ok) {
          await response.body?.cancel();
        } else {
          const health = (await response.json()) as { embeddingRequests?: { active?: unknown } };
          if (Date.now() >= deadline) return false;
          if (health.embeddingRequests?.active === 0) return true;
        }
      } catch {
        // A transient probe failure does not exhaust the remaining global wait budget.
      }
      const retryDelayMs = Math.min(50, deadline - Date.now());
      if (retryDelayMs <= 0) return false;
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
    }
    return false;
  }

  private childIsAlive(): boolean {
    return this.child !== null && this.child.exitCode === null && this.child.signalCode === null;
  }

  /** Whether anything accepts TCP connections on the port; only a refused connection means it is free. */
  private portHasListener(): Promise<boolean> {
    return new Promise((resolve) => {
      const socket = connect({ host: "127.0.0.1", port: this.port });
      const finish = (listening: boolean) => {
        socket.destroy();
        resolve(listening);
      };
      socket.setTimeout(PORT_PROBE_TIMEOUT_MS, () => finish(true));
      socket.once("connect", () => finish(true));
      socket.once("error", (error: NodeJS.ErrnoException) => finish(error.code !== "ECONNREFUSED"));
    });
  }

  private async waitForReadiness(signal?: AbortSignal): Promise<void> {
    const deadline = Date.now() + this.options.startupTimeoutMs;
    while (Date.now() < deadline) {
      if (signal?.aborted) throw signal.reason ?? new Error("Embedding server startup cancelled");
      // A busy server answers /health late, so a listening port gets the remaining budget, not the 2 s probe.
      if (await this.checkHealth(Math.max(1, deadline - Date.now()), signal)) return;
      if (!this.childIsAlive() && !(await this.portHasListener())) {
        throw new Error(`Embedding server on port ${this.port} stopped before it became ready`);
      }
      await new Promise((resolve) => setTimeout(resolve, READINESS_POLL_INTERVAL_MS));
    }
    if (this.childIsAlive()) this.kill();
    throw new Error(
      `Embedding server port ${this.port} is occupied but did not become ready within ${this.options.startupTimeoutMs}ms`,
    );
  }

  /**
   * Check if the server is healthy and ready.
   */
  private async checkHealth(timeoutMs = 2_000, signal?: AbortSignal): Promise<boolean> {
    try {
      const timeout = AbortSignal.timeout(timeoutMs);
      const resp = await fetch(`http://127.0.0.1:${this.port}/health`, {
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      if (!resp.ok) return false;
      const body = (await resp.json()) as Record<string, string>;
      return body.status === "ready";
    } catch {
      return false;
    }
  }
}
