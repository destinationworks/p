import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getSelfUpdateCommandForMethod } from "../src/config/package-roots.ts";
import { getSelfUpdateUnavailableInstruction, PACKAGE_NAME } from "../src/config.ts";
import { runSelfUpdate } from "../src/package-manager-cli/list-command.ts";

describe("source checkout self-update command", () => {
  let tempDir: string;
  const originalPackageDir = process.env.P_PACKAGE_DIR;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "p-source-checkout-"));
  });

  afterEach(() => {
    if (originalPackageDir === undefined) delete process.env.P_PACKAGE_DIR;
    else process.env.P_PACKAGE_DIR = originalPackageDir;
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("pulls and rebuilds the enclosing git checkout instead of installing a package", () => {
    const packageDir = join(tempDir, "packages", "coding-agent");
    mkdirSync(join(tempDir, ".git"), { recursive: true });
    writeFileSync(join(tempDir, ".git", "HEAD"), "ref: refs/heads/main\n");
    mkdirSync(packageDir, { recursive: true });
    process.env.P_PACKAGE_DIR = packageDir;

    const expected = {
      command: "bash",
      args: ["-c", 'cd -- "$1" && git pull && npm run build', "bash", tempDir],
      display: `cd '${tempDir}' && git pull && npm run build`,
    };
    expect(getSelfUpdateCommandForMethod("source-checkout", PACKAGE_NAME)).toEqual(expected);
    // A checkout builds whatever it pulls, so it is never pinned or version-verified.
    expect(getSelfUpdateCommandForMethod("source-checkout", PACKAGE_NAME, undefined, "1.2.4")).toEqual(expected);
  });

  it.skipIf(process.platform === "win32")(
    "pulls and builds a checkout whose path holds spaces, quotes and command substitution as literal text",
    () => {
      const checkout = join(tempDir, "check out 'q' $(touch pwned)");
      mkdirSync(join(checkout, ".git"), { recursive: true });
      writeFileSync(join(checkout, ".git", "HEAD"), "ref: refs/heads/main\n");
      mkdirSync(join(checkout, "packages", "coding-agent"), { recursive: true });
      process.env.P_PACKAGE_DIR = join(checkout, "packages", "coding-agent");
      const fakeBin = join(tempDir, "bin");
      const log = join(tempDir, "calls.log");
      mkdirSync(fakeBin);
      for (const tool of ["git", "npm"]) {
        writeFileSync(join(fakeBin, tool), `#!/bin/sh\nprintf '%s|%s\\n' "$PWD" "${tool} $*" >> '${log}'\n`, {
          mode: 0o755,
        });
      }

      const command = getSelfUpdateCommandForMethod("source-checkout", PACKAGE_NAME);
      const result = spawnSync(command?.command ?? "", command?.args ?? [], {
        cwd: tempDir,
        encoding: "utf8",
        env: { ...process.env, PATH: `${fakeBin}:${process.env.PATH ?? ""}` },
      });

      expect(result.status, result.stderr).toBe(0);
      expect(readFileSync(log, "utf8")).toBe(`${checkout}|git pull\n${checkout}|npm run build\n`);
      expect(existsSync(join(tempDir, "pwned"))).toBe(false);
      expect(command?.display).toBe(
        `cd '${tempDir}/check out '\\''q'\\'' $(touch pwned)' && git pull && npm run build`,
      );
    },
  );

  it("quotes the checkout path in the manual update instruction", () => {
    const checkout = join(tempDir, "node_modules", "it's here");
    mkdirSync(join(checkout, ".git"), { recursive: true });
    writeFileSync(join(checkout, ".git", "HEAD"), "ref: refs/heads/main\n");
    process.env.P_PACKAGE_DIR = checkout;
    const execPath = Object.getOwnPropertyDescriptor(process, "execPath");
    // Install detection reads the executable path; a node_modules path selects the source-checkout probe.
    Object.defineProperty(process, "execPath", { value: join(checkout, "bin", "node"), configurable: true });
    try {
      expect(getSelfUpdateUnavailableInstruction(PACKAGE_NAME)).toBe(
        `Run: cd '${tempDir}/node_modules/it'\\''s here' && git pull && npm run build`,
      );
    } finally {
      if (execPath) Object.defineProperty(process, "execPath", execPath);
    }
  });

  it("offers no command when the package directory is not inside a git checkout", () => {
    process.env.P_PACKAGE_DIR = tempDir;

    expect(getSelfUpdateCommandForMethod("source-checkout", PACKAGE_NAME)).toBeUndefined();
  });
});

describe("pinned self-update commands", () => {
  it.each([
    ["npm", ["npm"], "npm", ["install", "-g", "--ignore-scripts", "--min-release-age=0", `${PACKAGE_NAME}@1.2.4`]],
    ["yarn", undefined, "yarn", ["global", "add", "--ignore-scripts", `${PACKAGE_NAME}@1.2.4`]],
    [
      "bun",
      undefined,
      "bun",
      ["install", "-g", "--ignore-scripts", "--minimum-release-age=0", `${PACKAGE_NAME}@1.2.4`],
    ],
  ] as const)("pins %s installs to the checked version", (method, npmCommand, command, args) => {
    expect(
      getSelfUpdateCommandForMethod(method, PACKAGE_NAME, npmCommand ? [...npmCommand] : undefined, "1.2.4"),
    ).toEqual({
      command,
      args,
      display: [command, ...args].join(" "),
      pinnedVersion: "1.2.4",
    });
  });

  it("pins pnpm installs to the checked version", () => {
    const command = getSelfUpdateCommandForMethod("pnpm", PACKAGE_NAME, undefined, "1.2.4");

    expect(command?.command).toBe("pnpm");
    expect(command?.args.at(-1)).toBe(`${PACKAGE_NAME}@1.2.4`);
    expect(command?.pinnedVersion).toBe("1.2.4");
  });

  it("leaves installs unpinned without a checked version", () => {
    expect(getSelfUpdateCommandForMethod("npm", PACKAGE_NAME, ["npm"])).toEqual({
      command: "npm",
      args: ["install", "-g", "--ignore-scripts", "--min-release-age=0", PACKAGE_NAME],
      display: `npm install -g --ignore-scripts --min-release-age=0 ${PACKAGE_NAME}`,
    });
  });
});

describe("runSelfUpdate", () => {
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const nodeCommand = (script: string) => ({
    command: process.execPath,
    args: ["-e", script],
    display: "package-manager install",
  });

  it("resolves when the package manager exits successfully", async () => {
    await expect(runSelfUpdate(nodeCommand("process.exit(0)"))).resolves.toBeUndefined();
  });

  it("rejects with the exit code when the package manager fails", async () => {
    await expect(runSelfUpdate(nodeCommand("process.exit(3)"))).rejects.toThrow(
      "package-manager install exited with code 3",
    );
  });

  it.skipIf(process.platform === "win32")("rejects when the package manager is terminated by a signal", async () => {
    await expect(runSelfUpdate(nodeCommand("process.kill(process.pid, 'SIGTERM')"))).rejects.toThrow(
      "package-manager install terminated by signal SIGTERM",
    );
  });

  it("rejects when the package manager cannot be started", async () => {
    const missing = join(tmpdir(), `p-missing-package-manager-${process.pid}-${Date.now()}`);

    await expect(runSelfUpdate({ command: missing, args: ["install"], display: "missing install" })).rejects.toThrow(
      /ENOENT/,
    );
  });
});
