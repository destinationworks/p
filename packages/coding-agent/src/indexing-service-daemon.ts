#!/usr/bin/env node

import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { getAgentDir } from "./config.ts";
import { acquireDaemonLock, releaseDaemonLock } from "./core/indexing-daemon/helpers.ts";
import { IndexingDaemon } from "./core/indexing-daemon.ts";
import { createIndexingDaemonOptions, isIndexingServiceEnabled } from "./core/indexing-daemon-config.ts";
import { INDEXING_SERVICE_REINSTALL_FILE, INDEXING_SERVICE_STATUS_FILE } from "./core/indexing-service.ts";
import { IndexingTrayManager } from "./core/indexing-tray-manager.ts";

const REINSTALL_CONTROL_FILE = "reinstall-control.json";
const REINSTALL_READY_FILE = "reinstall-ready.json";
const REINSTALL_STOP_LEASE_MS = 60_000;
const REINSTALL_MARKER_MAX_AGE_MS = 5 * 60_000;
const REINSTALL_MARKER_POLL_MS = 200;

export function getIndexingReinstallControlPath(agentDir: string): string {
  return path.join(agentDir, "indexing-service", REINSTALL_CONTROL_FILE);
}

export function getIndexingReinstallReadyPath(agentDir: string): string {
  return path.join(agentDir, "indexing-service", REINSTALL_READY_FILE);
}

export function isIndexingReinstallMarkerActive(agentDir: string, now: number = Date.now()): boolean {
  const markerPath = path.join(agentDir, INDEXING_SERVICE_REINSTALL_FILE);
  try {
    const marker = JSON.parse(fs.readFileSync(markerPath, "utf8")) as unknown;
    if (typeof marker !== "object" || marker === null || Array.isArray(marker)) return false;
    const candidate = marker as { pid?: unknown; startedAt?: unknown };
    if (typeof candidate.pid !== "number" || !Number.isSafeInteger(candidate.pid) || candidate.pid <= 0) return false;
    if (typeof candidate.startedAt !== "string") return false;
    const startedAt = Date.parse(candidate.startedAt);
    if (!Number.isFinite(startedAt)) return false;
    const ageMs = now - startedAt;
    return ageMs >= 0 && ageMs <= REINSTALL_MARKER_MAX_AGE_MS;
  } catch {
    return false;
  }
}

function markServiceStoppedInStatus(agentDir: string): void {
  const statusPath = path.join(agentDir, INDEXING_SERVICE_STATUS_FILE);
  let tmp: string | undefined;
  try {
    if (!fs.existsSync(statusPath)) return;
    const parsed = JSON.parse(fs.readFileSync(statusPath, "utf8")) as Record<string, unknown> | null;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return;
    if (parsed.running === false) return;
    parsed.running = false;
    parsed.updatedAt = new Date().toISOString();
    tmp = `${statusPath}.${process.pid}.${randomUUID()}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(parsed, undefined, 2)}\n`, { flag: "wx", mode: 0o600 });
    fs.chmodSync(tmp, 0o600);
    fs.renameSync(tmp, statusPath);
  } catch {
    // Best-effort status cleanup.
  } finally {
    if (tmp) fs.rmSync(tmp, { force: true });
  }
}

export async function runIndexingService(options: { platform?: NodeJS.Platform } = {}): Promise<void> {
  const agentDir = getAgentDir();
  const platform = options.platform ?? process.platform;
  await waitForIndexingReinstallMarkerClear(agentDir);
  if (!isIndexingServiceEnabled(agentDir)) {
    const lock = acquireDaemonLock(agentDir);
    try {
      if (platform === "darwin") {
        new IndexingTrayManager({ agentDir, platform }).start();
      }
      markServiceStoppedInStatus(agentDir);
    } finally {
      releaseDaemonLock(lock);
    }
    return;
  }
  const reinstallControlPath = getIndexingReinstallControlPath(agentDir);
  const reinstallReadyPath = getIndexingReinstallReadyPath(agentDir);
  fs.mkdirSync(path.dirname(reinstallControlPath), { recursive: true, mode: 0o700 });
  fs.rmSync(reinstallReadyPath, { force: true });
  fs.writeFileSync(
    reinstallControlPath,
    `${JSON.stringify({ pid: process.pid, protocolVersion: 1, startedAt: new Date().toISOString() })}\n`,
    { mode: 0o600 },
  );
  const daemon = new IndexingDaemon({
    ...createIndexingDaemonOptions(agentDir),
    trayManager: new IndexingTrayManager({ agentDir }),
  });
  try {
    await daemon.start();

    await new Promise<void>((resolve) => {
      let stopping = false;
      let preparedForRestart = false;
      let preparePromise: Promise<void> | undefined;
      let restartLeaseTimer: ReturnType<typeof setTimeout> | undefined;
      const stop = (waitForPreparation: boolean) => {
        if (stopping) return;
        stopping = true;
        if (restartLeaseTimer) clearTimeout(restartLeaseTimer);
        process.off("SIGUSR1", prepareForRestart);
        void stopIndexingDaemonAfterSignal(daemon, preparePromise, preparedForRestart, waitForPreparation).finally(
          resolve,
        );
      };
      const prepareForRestart = () => {
        if (stopping || preparePromise) return;
        preparePromise = daemon
          .prepareForRestart()
          .then(() => {
            if (stopping) return;
            fs.writeFileSync(
              reinstallReadyPath,
              `${JSON.stringify({ pid: process.pid, readyAt: new Date().toISOString() })}\n`,
              { mode: 0o600 },
            );
            preparedForRestart = true;
            restartLeaseTimer = setTimeout(() => {
              console.error("Indexing reinstall did not stop the prepared daemon; restarting it safely");
              stop(true);
            }, REINSTALL_STOP_LEASE_MS);
          })
          .catch((error: unknown) => {
            if (stopping) return;
            console.error(
              `Failed to prepare code indexing service for reinstall: ${error instanceof Error ? error.message : String(error)}`,
            );
          });
      };
      process.on("SIGUSR1", prepareForRestart);
      process.once("SIGINT", () => stop(false));
      process.once("SIGTERM", () => stop(false));
    });
  } finally {
    fs.rmSync(reinstallControlPath, { force: true });
    fs.rmSync(reinstallReadyPath, { force: true });
  }
}

export async function stopIndexingDaemonAfterSignal(
  daemon: Pick<IndexingDaemon, "stop">,
  preparePromise: Promise<void> | undefined,
  preparedForRestart: boolean,
  waitForPreparation: boolean,
): Promise<void> {
  if (waitForPreparation) await (preparePromise ?? Promise.resolve());
  await daemon.stop({ graceful: waitForPreparation && preparedForRestart });
}

export async function waitForIndexingReinstallMarkerClear(agentDir: string): Promise<void> {
  let announced = false;
  while (isIndexingReinstallMarkerActive(agentDir)) {
    if (!announced) {
      console.log("Code indexing service start deferred until the active reinstall completes.");
      announced = true;
    }
    await new Promise((resolve) => setTimeout(resolve, REINSTALL_MARKER_POLL_MS));
  }
}

const invokedPath = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : undefined;
if (invokedPath === import.meta.url) {
  void runIndexingService().catch((error: unknown) => {
    console.error(`Code indexing service failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
