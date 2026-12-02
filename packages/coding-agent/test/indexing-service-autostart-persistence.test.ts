import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IndexingDaemon } from "../src/core/indexing-daemon/indexingdaemon.ts";
import {
  LAUNCHCTL_SERVICE_NOT_FOUND,
  type LaunchctlResult,
  removeUserLaunchAgentPlist,
  renderTrayLaunchdPlist,
  startTrayLaunchdJob,
  syncUserLaunchAgentPlist,
  trayLaunchdJob,
} from "../src/core/indexing-tray-launchd-job.ts";
import {
  IndexingTrayManager,
  type IndexingTrayService,
  TRAY_LAUNCHD_RECHECK_MS,
} from "../src/core/indexing-tray-manager.ts";

type Reply = Partial<LaunchctlResult>;

function fakeLaunchctl(replies: Record<string, Reply[] | Reply> = {}) {
  const calls: string[][] = [];
  const run = (args: string[]): LaunchctlResult => {
    calls.push(args);
    const scripted = replies[args[0]];
    const fallback: Reply = args[0] === "print" ? { status: LAUNCHCTL_SERVICE_NOT_FOUND } : {};
    const reply = Array.isArray(scripted) ? (scripted.shift() ?? fallback) : (scripted ?? fallback);
    return { status: 0, stdout: "", stderr: "", ...reply };
  };
  return { run, calls };
}

const noSleep = () => {};
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const neverSpawn = () => {
  throw new Error("the macOS tray must never be spawned as a child of the daemon");
};

function installMacTray(agentDir: string, build = "tray build 1"): string {
  const binDir = path.join(agentDir, "indexing-service", "bin");
  fs.mkdirSync(binDir, { recursive: true });
  const binary = path.join(binDir, "p-indexing-tray");
  fs.writeFileSync(`${binary}.tmp`, build, { mode: 0o755 });
  fs.renameSync(`${binary}.tmp`, binary);
  return binary;
}

function makeStartableDaemon(agentDir: string, tray: IndexingTrayService): IndexingDaemon {
  const daemon = new IndexingDaemon({
    agentDir,
    qdrantBinary: "unused",
    qdrantDataDirectory: path.join(agentDir, "qdrant"),
    pythonExecutable: "unused",
    embeddingModel: "unused",
    trayManager: tray,
    disposeBackends: async () => {},
  });
  vi.spyOn(daemon, "watchRegistry").mockImplementation(() => {});
  vi.spyOn(daemon, "writeStatus").mockImplementation(() => {});
  vi.spyOn(daemon, "startQdrantMaintenance").mockResolvedValue(undefined);
  vi.spyOn(daemon, "syncRegistry").mockResolvedValue(undefined);
  return daemon;
}

describe("indexing service autostart persistence and tray LaunchAgent mirroring", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "p-autostart-persist-"));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  describe("daemon stop tray preservation and lock cleanup", () => {
    it("keeps the tray running on daemon stop when serviceEnabled is false and the tray is enabled", async () => {
      const tray = { start: vi.fn(() => true), stop: vi.fn(), isRunning: vi.fn(() => true) };
      const daemon = makeStartableDaemon(tempDir, tray);
      await daemon.start();

      fs.writeFileSync(
        path.join(tempDir, "code-rag.json"),
        JSON.stringify({ serviceEnabled: false, enableTray: true }),
      );
      await daemon.stop();

      expect(tray.stop).not.toHaveBeenCalled();
      expect(fs.existsSync(path.join(tempDir, "indexing-service", "daemon.lock"))).toBe(false);
    });

    it("stops the tray on daemon stop when both serviceEnabled and enableTray are false, and releases lock even if tray.stop throws", async () => {
      const tray = {
        start: vi.fn(() => true),
        stop: vi.fn(() => {
          throw new Error("tray cleanup error");
        }),
        isRunning: vi.fn(() => true),
      };
      const daemon = makeStartableDaemon(tempDir, tray);
      await daemon.start();

      fs.writeFileSync(
        path.join(tempDir, "code-rag.json"),
        JSON.stringify({ serviceEnabled: false, enableTray: false }),
      );
      await daemon.stop();

      expect(tray.stop).toHaveBeenCalledOnce();
      expect(fs.existsSync(path.join(tempDir, "indexing-service", "daemon.lock"))).toBe(false);
    });
  });

  describe("tray user LaunchAgent plist mirroring", () => {
    const program = ["/opt/p/bin/p-indexing-tray"];
    const digest = sha256("tray build 1");

    it("mirrors only exact default ~/.p/agent plists, rejects nested dirs and traversal labels, and skips redundant rewrites", () => {
      const fakeHome = path.join(tempDir, "home");
      const defaultAgentDir = path.join(fakeHome, ".p", "agent");
      const defaultJob = trayLaunchdJob(defaultAgentDir, 501);
      const launchAgentPath = path.join(fakeHome, "Library", "LaunchAgents", `${defaultJob.label}.plist`);
      const defaultPlist = renderTrayLaunchdPlist(defaultJob.label, program, defaultAgentDir, digest);

      // Non-default AND nested-under-~/.p/agent directories must never touch ~/Library/LaunchAgents.
      const nestedAgentDir = path.join(defaultAgentDir, "worktree-test");
      const nestedJob = trayLaunchdJob(nestedAgentDir, 501);
      const nestedPlist = renderTrayLaunchdPlist(nestedJob.label, program, nestedAgentDir, digest);
      expect(startTrayLaunchdJob(nestedJob, nestedPlist, fakeLaunchctl().run, noSleep, fakeHome)).toBe(true);
      expect(fs.existsSync(path.join(fakeHome, "Library", "LaunchAgents"))).toBe(false);

      // Crafted traversal label or unexpected plist path is rejected.
      syncUserLaunchAgentPlist(
        {
          ...defaultJob,
          label: "../escaped",
          plistPath: path.join(defaultAgentDir, "indexing-service", "../escaped.plist"),
        },
        defaultPlist,
        fakeHome,
      );
      syncUserLaunchAgentPlist(
        { ...defaultJob, plistPath: path.join(defaultAgentDir, "other-dir", `${defaultJob.label}.plist`) },
        defaultPlist,
        fakeHome,
      );
      syncUserLaunchAgentPlist(
        { ...defaultJob, plistPath: path.join(defaultAgentDir, "indexing-service", "wrong-name.plist") },
        defaultPlist,
        fakeHome,
      );
      expect(fs.existsSync(path.join(fakeHome, "Library", "LaunchAgents"))).toBe(false);

      // Failed bootstrap leaves no LaunchAgent plist behind.
      expect(
        startTrayLaunchdJob(
          defaultJob,
          defaultPlist,
          fakeLaunchctl({ bootstrap: { status: 5 } }).run,
          noSleep,
          fakeHome,
        ),
      ).toBe(false);
      expect(fs.existsSync(launchAgentPath)).toBe(false);

      // Successful bootstrap mirrors the plist with 0600 permissions; identical sync does not rewrite.
      expect(startTrayLaunchdJob(defaultJob, defaultPlist, fakeLaunchctl().run, noSleep, fakeHome)).toBe(true);
      expect(fs.readFileSync(launchAgentPath, "utf8")).toBe(defaultPlist);
      if (process.platform !== "win32") expect(fs.statSync(launchAgentPath).mode & 0o777).toBe(0o600);
      const writeSpy = vi.spyOn(fs, "writeFileSync");
      syncUserLaunchAgentPlist(defaultJob, defaultPlist, fakeHome);
      expect(writeSpy).not.toHaveBeenCalled();
      writeSpy.mockRestore();

      // Kickstart and forgotten-job bootstrap re-sync if LaunchAgent copy was removed.
      fs.rmSync(launchAgentPath);
      expect(startTrayLaunchdJob(defaultJob, defaultPlist, fakeLaunchctl().run, noSleep, fakeHome)).toBe(true);
      expect(fs.readFileSync(launchAgentPath, "utf8")).toBe(defaultPlist);
      fs.rmSync(launchAgentPath);
      expect(
        startTrayLaunchdJob(
          defaultJob,
          defaultPlist,
          fakeLaunchctl({ kickstart: { status: LAUNCHCTL_SERVICE_NOT_FOUND } }).run,
          noSleep,
          fakeHome,
        ),
      ).toBe(true);
      expect(fs.readFileSync(launchAgentPath, "utf8")).toBe(defaultPlist);

      // Symlinked homeDir still matches canonical default agentDir for both sync and remove.
      const homeLink = path.join(tempDir, "home-link");
      fs.symlinkSync(fakeHome, homeLink);
      const updatedPlist = renderTrayLaunchdPlist(defaultJob.label, program, defaultAgentDir, sha256("tray build 2"));
      syncUserLaunchAgentPlist(defaultJob, updatedPlist, homeLink);
      expect(fs.readFileSync(launchAgentPath, "utf8")).toBe(updatedPlist);

      removeUserLaunchAgentPlist(nestedJob, fakeHome);
      expect(fs.existsSync(launchAgentPath)).toBe(true);
      removeUserLaunchAgentPlist(defaultJob, homeLink);
      expect(fs.existsSync(launchAgentPath)).toBe(false);

      // Still resolves canonical match when ~/.p/agent has not been created yet.
      const freshHome = path.join(tempDir, "fresh-home");
      const freshJob = trayLaunchdJob(path.join(freshHome, ".p", "agent"), 501);
      const freshLaunchAgents = path.join(freshHome, "Library", "LaunchAgents");
      const freshPlistPath = path.join(freshLaunchAgents, `${freshJob.label}.plist`);
      fs.mkdirSync(freshLaunchAgents, { recursive: true });
      fs.writeFileSync(freshPlistPath, "<plist>stale</plist>");
      removeUserLaunchAgentPlist(freshJob, freshHome);
      expect(fs.existsSync(freshPlistPath)).toBe(false);
    });

    it("updates mirrored LaunchAgent on binary digest rebuild and stays resilient when ~/Library/LaunchAgents is unwritable", () => {
      const fakeHome = path.join(tempDir, "mgr-home");
      const defaultAgentDir = path.join(fakeHome, ".p", "agent");
      installMacTray(defaultAgentDir, "tray build 1");
      const launchctl = fakeLaunchctl();
      const clock = { now: 1_000_000 };
      const manager = new IndexingTrayManager({
        agentDir: defaultAgentDir,
        homeDir: fakeHome,
        platform: "darwin",
        uid: 501,
        runLaunchctl: launchctl.run,
        spawnProcess: neverSpawn,
        now: () => clock.now,
      });

      expect(manager.start()).toBe(true);
      const launchAgentsDir = path.join(fakeHome, "Library", "LaunchAgents");
      const plists = fs.readdirSync(launchAgentsDir);
      expect(plists).toHaveLength(1);
      const launchAgentPath = path.join(launchAgentsDir, plists[0]);
      expect(fs.readFileSync(launchAgentPath, "utf8")).toContain(sha256("tray build 1"));

      // Binary rebuild updates BOTH job plist and mirrored LaunchAgent plist.
      installMacTray(defaultAgentDir, "tray build 2");
      clock.now += TRAY_LAUNCHD_RECHECK_MS;
      expect(manager.start()).toBe(true);
      expect(fs.readFileSync(launchAgentPath, "utf8")).toContain(sha256("tray build 2"));

      // Stopping while tray is enabled preserves LaunchAgent and sends SIGTERM.
      manager.stop();
      expect(launchctl.calls.at(-1)?.slice(0, 2)).toEqual(["kill", "TERM"]);
      expect(fs.existsSync(launchAgentPath)).toBe(true);

      // Disabling via settings.json removes the mirrored LaunchAgent on stop.
      fs.writeFileSync(path.join(defaultAgentDir, "settings.json"), JSON.stringify({ enableIndexingTray: false }));
      manager.stop();
      expect(launchctl.calls.at(-1)?.slice(0, 2)).toEqual(["kill", "TERM"]);
      expect(fs.existsSync(launchAgentPath)).toBe(false);

      // Unwritable ~/Library/LaunchAgents (file blocking directory) must not break start throttle or stop SIGTERM.
      fs.rmSync(path.join(defaultAgentDir, "settings.json"));
      fs.rmSync(path.join(fakeHome, "Library"), { recursive: true, force: true });
      fs.writeFileSync(path.join(fakeHome, "Library"), "not-a-directory");
      const callsBefore = launchctl.calls.length;
      expect(manager.start()).toBe(true);
      expect(launchctl.calls.length).toBeGreaterThan(callsBefore);
      const afterStart = launchctl.calls.length;
      expect(manager.start()).toBe(true);
      expect(launchctl.calls.length).toBe(afterStart);

      fs.writeFileSync(path.join(defaultAgentDir, "code-rag.json"), JSON.stringify({ enableTray: false }));
      expect(() => manager.stop()).not.toThrow();
      expect(launchctl.calls.at(-1)?.slice(0, 2)).toEqual(["kill", "TERM"]);
    });
  });
});
