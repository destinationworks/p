import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { trayLaunchdJob } from "../src/core/indexing-tray-launchd-job.ts";
import { canCompileTrayLogic, useTrayLogicHarness } from "./tray-macos-logic-test-harness.ts";

describe.skipIf(!canCompileTrayLogic)("macOS tray ServicePersistence (compiled Swift)", () => {
  const { one } = useTrayLogicHarness();
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "p-swift-persist-"));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it("computes the exact same tray LaunchAgent label hash as TypeScript trayLaunchdJob", () => {
    const agentDir = path.join(tempDir, ".p", "agent");
    expect(one({ kind: "trayLabel", agentDir })).toBe(trayLaunchdJob(agentDir, 501).label);
  });

  it("persists, reads, and rolls back serviceEnabled with mode 0600 without clobbering malformed JSON", () => {
    const agentDir = path.join(tempDir, "agent");
    const configPath = path.join(agentDir, "code-rag.json");

    expect(one({ kind: "persistReadServiceEnabled", agentDir })).toBeNull();
    one({ kind: "persistSetServiceEnabled", agentDir, enabled: false });
    expect(one({ kind: "persistReadServiceEnabled", agentDir })).toBe(false);
    expect(fs.statSync(configPath).mode & 0o777).toBe(0o600);
    expect(fs.statSync(agentDir).mode & 0o777).toBe(0o700);

    // Rollback to nil removes the key while preserving other settings.
    fs.writeFileSync(configPath, JSON.stringify({ qdrantApiKey: "secret-key", serviceEnabled: false }), {
      mode: 0o600,
    });
    one({ kind: "persistSetServiceEnabled", agentDir });
    const rolledBack = JSON.parse(fs.readFileSync(configPath, "utf8")) as Record<string, unknown>;
    expect(rolledBack).toEqual({ qdrantApiKey: "secret-key" });
    expect(fs.statSync(configPath).mode & 0o777).toBe(0o600);

    // Malformed JSON is never clobbered.
    fs.writeFileSync(configPath, "{ corrupt");
    one({ kind: "persistSetServiceEnabled", agentDir, enabled: true });
    expect(fs.readFileSync(configPath, "utf8")).toBe("{ corrupt");
  });

  it("checks both code-rag.json enableTray and settings.json enableIndexingTray", () => {
    const agentDir = path.join(tempDir, "agent");
    fs.mkdirSync(agentDir, { recursive: true });
    expect(one({ kind: "persistIsTrayEnabled", agentDir })).toBe(true);

    fs.writeFileSync(path.join(agentDir, "settings.json"), JSON.stringify({ enableIndexingTray: false }));
    expect(one({ kind: "persistIsTrayEnabled", agentDir })).toBe(false);

    fs.rmSync(path.join(agentDir, "settings.json"));
    fs.writeFileSync(path.join(agentDir, "code-rag.json"), JSON.stringify({ enableTray: false }));
    expect(one({ kind: "persistIsTrayEnabled", agentDir })).toBe(false);
  });

  it("updates both XML and binary launchd plists on disk with mode 0600", () => {
    const plistPath = path.join(tempDir, "com.dst.p.code-index.plist");
    const xml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
      '<plist version="1.0">',
      "<dict>",
      "    <key>Label</key><string>com.dst.p.code-index</string>",
      "    <key>KeepAlive</key><true/>",
      "    <key>RunAtLoad</key><true/>",
      "</dict>",
      "</plist>",
      "",
    ].join("\n");
    fs.writeFileSync(plistPath, xml);
    // Convert to binary1 plist to verify PropertyListSerialization handles binary plists too.
    expect(spawnSync("/usr/bin/plutil", ["-convert", "binary1", plistPath]).status).toBe(0);

    one({ kind: "persistUpdatePlistFile", plistPath, enabled: false });
    const updated = fs.readFileSync(plistPath, "utf8");
    expect(updated).toMatch(/<key>KeepAlive<\/key>\s*<false\/>/);
    expect(updated).toMatch(/<key>RunAtLoad<\/key>\s*<false\/>/);
    expect(fs.statSync(plistPath).mode & 0o777).toBe(0o600);
    expect(spawnSync("/usr/bin/plutil", ["-lint", plistPath]).status).toBe(0);
  });

  it("marks running status as stopped with mode 0600 and mirrors/removes only regular default-agentDir tray plists", () => {
    const fakeHome = path.join(tempDir, "home");
    const defaultAgentDir = path.join(fakeHome, ".p", "agent");
    const serviceDir = path.join(defaultAgentDir, "indexing-service");
    const launchAgentsDir = path.join(fakeHome, "Library", "LaunchAgents");
    fs.mkdirSync(serviceDir, { recursive: true });

    const statusPath = path.join(defaultAgentDir, "indexing-service-status.json");
    fs.writeFileSync(statusPath, JSON.stringify({ pid: 123, running: true, updatedAt: "2026-01-01T00:00:00Z" }));
    one({ kind: "persistMarkStopped", agentDir: defaultAgentDir });
    const status = JSON.parse(fs.readFileSync(statusPath, "utf8")) as { running: boolean; updatedAt: string };
    expect(status.running).toBe(false);
    expect(status.updatedAt).not.toBe("2026-01-01T00:00:00Z");
    expect(fs.statSync(statusPath).mode & 0o777).toBe(0o600);

    const label = trayLaunchdJob(defaultAgentDir, 501).label;
    const expectedSrc = path.join(serviceDir, `${label}.plist`);
    const staleSrc = path.join(serviceDir, "com.dst.p.code-index-tray.000000000000.plist");
    fs.writeFileSync(staleSrc, "<plist>stale</plist>");

    // Symlink at expectedSrc must be rejected (never mirrored into ~/Library/LaunchAgents).
    const secretTarget = path.join(tempDir, "secret.txt");
    fs.writeFileSync(secretTarget, "secret");
    fs.symlinkSync(secretTarget, expectedSrc);
    one({ kind: "persistSyncTray", agentDir: defaultAgentDir, home: fakeHome });
    expect(fs.existsSync(launchAgentsDir)).toBe(false);
    fs.rmSync(expectedSrc);

    // Regular file at expectedSrc is mirrored; stale unrelated tray plist is ignored.
    fs.writeFileSync(expectedSrc, "<plist>valid</plist>");
    one({ kind: "persistSyncTray", agentDir: defaultAgentDir, home: fakeHome });
    const mirrored = path.join(launchAgentsDir, `${label}.plist`);
    expect(fs.readFileSync(mirrored, "utf8")).toBe("<plist>valid</plist>");
    expect(fs.statSync(mirrored).mode & 0o777).toBe(0o600);
    expect(fs.existsSync(path.join(launchAgentsDir, "com.dst.p.code-index-tray.000000000000.plist"))).toBe(false);

    // Non-default agentDir never touches ~/Library/LaunchAgents on sync or remove.
    const customDir = path.join(tempDir, "other-agent");
    fs.mkdirSync(customDir, { recursive: true });
    one({ kind: "persistRemoveTray", agentDir: customDir, home: fakeHome });
    expect(fs.existsSync(mirrored)).toBe(true);

    // disableTrayIcon persists enableTray: false with 0600 and removes mirrored LaunchAgent plist.
    one({ kind: "persistDisableTray", agentDir: defaultAgentDir, home: fakeHome });
    expect(fs.existsSync(mirrored)).toBe(false);
    const cfgPath = path.join(defaultAgentDir, "code-rag.json");
    expect(JSON.parse(fs.readFileSync(cfgPath, "utf8"))).toMatchObject({ enableTray: false });
    expect(fs.statSync(cfgPath).mode & 0o777).toBe(0o600);
  });
});
