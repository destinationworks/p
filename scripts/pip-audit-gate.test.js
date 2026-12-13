import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

const AUDIT_SCRIPT = "scripts/pip-audit-code-index.sh";
const CODE_INDEX_REQUIREMENTS = "packages/code-index/requirements.txt";
const ACCEPTED_ADVISORIES = ".github/pip-audit/accepted-advisories.txt";
const TOOL_REQUIREMENTS = ".github/pip-audit/requirements.txt";
const WORKFLOW = ".github/workflows/pip-audit.yml";

const read = (file) => readFileSync(resolve(file), "utf8");

function parseAcceptedAdvisories(text) {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"))
    .map((line) => {
      const [id, pin, ...reason] = line.split(/\s+/);
      return { id, pin, reason: reason.join(" ") };
    });
}

// Exact `name==version` pins, with any environment marker removed.
function exactPins(requirementsText) {
  return new Set(
    requirementsText
      .split("\n")
      .map((line) => line.split(";")[0].trim())
      .filter((line) => /^[A-Za-z0-9._-]+==[^\s]+$/.test(line)),
  );
}

function unboundAdvisories(advisories, requirementsText) {
  const pins = exactPins(requirementsText);
  return advisories.filter(({ pin }) => !pins.has(pin));
}

test("binds every accepted advisory to an exact code-index pin with a reason", () => {
  const advisories = parseAcceptedAdvisories(read(ACCEPTED_ADVISORIES));
  assert.ok(advisories.length > 0, "the accepted advisory list must not be empty while it exists");
  for (const { id, pin, reason } of advisories) {
    assert.match(id, /^(?:PYSEC|GHSA|CVE)-[\w-]+$/, `${id} must be a pip-audit advisory id`);
    assert.match(pin ?? "", /^[A-Za-z0-9._-]+==\S+$/, `${id} must name the exact pin it applies to`);
    assert.ok(reason.length > 0, `${id} must explain why it is accepted`);
  }
  assert.equal(new Set(advisories.map(({ id }) => id)).size, advisories.length, "advisory ids must be unique");
  assert.deepEqual(unboundAdvisories(advisories, read(CODE_INDEX_REQUIREMENTS)), []);
});

test("reports an accepted advisory as stale once its package pin changes", () => {
  const advisories = parseAcceptedAdvisories("# comment\n\nPYSEC-1 transformers==4.57.6 reason text\n");
  assert.deepEqual(advisories, [{ id: "PYSEC-1", pin: "transformers==4.57.6", reason: "reason text" }]);
  assert.deepEqual(unboundAdvisories(advisories, "transformers==4.57.6\n"), []);
  assert.deepEqual(
    unboundAdvisories(advisories, 'transformers==4.57.6; sys_platform == "darwin"\n'),
    [],
    "a marker-scoped pin still binds the advisory",
  );
  assert.deepEqual(unboundAdvisories(advisories, "transformers==5.10.0\n"), advisories);
  assert.deepEqual(unboundAdvisories(advisories, "transformers>=4.57.6\n"), advisories);
});

test("installs pip-audit from a fully hash-pinned requirement set", () => {
  const entries = read(TOOL_REQUIREMENTS)
    .replace(/\s*\\\n\s*/g, " ")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
  assert.ok(entries.some((entry) => /^pip-audit==\d+\.\d+\.\d+ /.test(entry)), "pip-audit must be pinned");
  // The universal lock keeps environment markers (`name==1.0 ; python_full_version < '3.13'`).
  const pinned = /^[A-Za-z0-9._-]+==[^\s;]+(?: ; .+?)?(?: --hash=sha256:[a-f0-9]{64})+$/;
  for (const entry of entries) {
    assert.match(entry, pinned, `${entry} must be pinned with hashes`);
  }
  const workflow = read(WORKFLOW);
  assert.match(workflow, /--require-hashes --no-deps\s+--only-binary=:all: --requirement \.github\/pip-audit\/requirements\.txt/);
});

// Runs the audit script under the system bash (3.2 on macOS) with a stand-in interpreter that
// prints the arguments pip-audit would receive, one per line.
function auditArguments(advisoriesText) {
  const directory = mkdtempSync(join(tmpdir(), "pip-audit-gate-"));
  try {
    const python = join(directory, "python");
    writeFileSync(python, '#!/bin/sh\nprintf "%s\\n" "$@"\n');
    chmodSync(python, 0o755);
    const advisories = join(directory, "accepted.txt");
    if (advisoriesText !== undefined) writeFileSync(advisories, advisoriesText);
    const result = spawnSync("/bin/bash", [resolve(AUDIT_SCRIPT), "reqs.txt", advisories], {
      encoding: "utf8",
      env: { PATH: process.env.PATH, PIP_AUDIT_PYTHON: python },
    });
    return { status: result.status, args: result.stdout.split("\n").filter(Boolean), stderr: result.stderr };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

const BASE_ARGUMENTS = ["-m", "pip_audit", "--strict", "--desc=on", "--progress-spinner=off", "--requirement", "reqs.txt"];

test("passes each accepted advisory to pip-audit as one ignore flag", () => {
  const ids = parseAcceptedAdvisories(read(ACCEPTED_ADVISORIES)).map(({ id }) => `--ignore-vuln=${id}`);
  const { status, args } = auditArguments(read(ACCEPTED_ADVISORIES));
  assert.equal(status, 0);
  assert.deepEqual(args, [...BASE_ARGUMENTS, ...ids]);
});

test("audits without ignore flags when no advisory is accepted", () => {
  for (const text of ["", "# only a comment\n\n   \n"]) {
    const { status, args, stderr } = auditArguments(text);
    assert.equal(status, 0, stderr);
    assert.deepEqual(args, BASE_ARGUMENTS);
  }
});

test("reads CRLF, indented and unterminated advisory lines", () => {
  const { status, args } = auditArguments("PYSEC-1 a==1 reason\r\n  # indented comment\r\n  PYSEC-2 b==2 reason\r\nPYSEC-3 c==3 last");
  assert.equal(status, 0);
  assert.deepEqual(args, [...BASE_ARGUMENTS, "--ignore-vuln=PYSEC-1", "--ignore-vuln=PYSEC-2", "--ignore-vuln=PYSEC-3"]);
});

test("fails instead of auditing when the accepted advisory list is missing", () => {
  const { status, args } = auditArguments(undefined);
  assert.notEqual(status, 0);
  assert.deepEqual(args, []);
});

test("audits the code-index requirements on Linux and Apple Silicon for every change it reads", () => {
  const workflow = read(WORKFLOW);
  assert.match(workflow, /^ {8}run: bash scripts\/pip-audit-code-index\.sh$/m);
  assert.match(workflow, /runner: ubuntu-24\.04/);
  assert.match(workflow, /runner: macos-15/);
  assert.match(workflow, /^ {2}schedule:\n {4}- cron: /m);
  const inputs = [CODE_INDEX_REQUIREMENTS, ".github/pip-audit/**", AUDIT_SCRIPT, WORKFLOW];
  for (const trigger of ["pull_request", "push"]) {
    const block = new RegExp(`^ {2}${trigger}:\\n {4}branches: \\[main\\]\\n {4}paths:\\n((?: {6}- .+\\n)+)`, "m").exec(workflow);
    assert.ok(block, `${trigger} must list the paths that run the audit`);
    assert.deepEqual(block[1].trim().split(/\n\s*- /).map((line) => line.replace(/^- /, "")), inputs);
  }
});
