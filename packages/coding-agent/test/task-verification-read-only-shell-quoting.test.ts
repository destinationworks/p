import { describe, expect, it } from "vitest";
import {
  isConfidentlyReadOnlyShellCommand,
  isReadOnlyDiscoveryShellCommand,
  sanitizeReadOnlyShellCommand,
} from "../src/core/task-verification/read-only-shell-command-classification.ts";
import { resolvedTaskVerificationToolEffect } from "../src/core/task-verification/taskverificationcontroller-methods/tool-effect-resolution.ts";
import {
  isConfidentlyReadOnlyShellTool,
  isReadOnlyDiscoveryShellTool,
} from "../src/core/task-verification/tool-classification.ts";

function isDiscoveryReadOnly(command: string): boolean {
  return isReadOnlyDiscoveryShellTool("bash", { command });
}

function isNarrowReadOnly(command: string): boolean {
  return isConfidentlyReadOnlyShellTool("bash", { command });
}

describe("read-only shell null-redirect boundaries and quoted metacharacters", () => {
  describe("safe /dev/null redirects before shell operators", () => {
    it.each([
      "cat package.json 2>/dev/null; ls src tests 2>/dev/null",
      "ls src 2>/dev/null|head -20",
      "ls src 2>/dev/null&&pwd",
      "cat missing.txt 2>/dev/null||echo fallback",
      "cat README.md >/dev/null; pwd",
      "cat README.md 2>>/dev/null; ls",
    ])("allows %s as read-only", (command) => {
      expect(isDiscoveryReadOnly(command)).toBe(true);
      expect(isNarrowReadOnly(command)).toBe(true);
      expect(resolvedTaskVerificationToolEffect({ toolCall: { name: "bash" }, args: { command } }).kind).toBe("read");
    });

    it.each([
      "cat package.json 2>/dev/null2; ls",
      "cat package.json 2>/dev/null/evil",
      "cat package.json 2>/dev/null>out.txt",
      "cat package.json 2>/dev/null&>out.txt",
      "cat package.json 2>/dev/null; rm -rf tmp",
      "cat package.json 2>/dev/null & rm tmp",
      "echo pwned >&1\f; ls",
      "echo pwned >&1\u00a0; ls",
      "echo pwned >\f/dev/null",
      "echo pwned >\n/dev/null",
      "echo pwned 2>/dev/null\v; ls",
      "ls # '\n>/dev/null; echo PWNED # '",
      "ls # '\n2>&1; echo PWNED # '",
    ])("rejects %j", (command) => {
      expect(isDiscoveryReadOnly(command)).toBe(false);
      expect(isNarrowReadOnly(command)).toBe(false);
    });

    it.each(["echo pwned >&1\f", "echo pwned >&1\u00a0"])(
      "rejects trailing non-blank whitespace %j in the raw command classifier",
      (command) => {
        expect(isReadOnlyDiscoveryShellCommand(command)).toBe(false);
        expect(isConfidentlyReadOnlyShellCommand(command)).toBe(false);
      },
    );

    it.each(["ls 2>&1; pwd", "ls 2>&1&&pwd", "ls 2>&1||echo err", "ls 2>&1|head"])(
      "keeps %s discovery-only rather than narrow trusted",
      (command) => {
        expect(isDiscoveryReadOnly(command)).toBe(true);
        expect(isNarrowReadOnly(command)).toBe(false);
      },
    );
  });

  describe("quoted literal metacharacters", () => {
    it.each([
      "grep -c 'expect(' tests/*.test.js",
      'grep -c "expect(" tests/*.test.js',
      "grep -E 'foo(bar|baz)' src/app.ts",
      "grep '<div class=\"x\">' index.html",
      "grep '^done$' status.txt",
      "grep '$(literal)' docs/notes.md",
      "grep '`code`' README.md",
      "grep 'a'\\''expect(' tests/a.test.js",
      'grep "a\\"expect(" tests/a.test.js',
      'grep "a\\(b" tests/a.test.js',
      "grep '#heading' README.md",
      "echo foo#bar",
      "grep -c 'expect(' tests/*.test.js 2>/dev/null; ls src",
    ])("allows %s as read-only", (command) => {
      expect(isDiscoveryReadOnly(command)).toBe(true);
      expect(isNarrowReadOnly(command)).toBe(true);
      expect(resolvedTaskVerificationToolEffect({ toolCall: { name: "bash" }, args: { command } }).kind).toBe("read");
    });

    it.each([
      "ls\nrm x",
      "echo 'a\nb'",
      "echo 'a\rb'",
      'echo "a\nb"',
      "echo \\\nrm x",
      "grep -c 'expect( tests/*.test.js",
      'grep -c "expect( tests/*.test.js',
      "grep foo tests/a.js\\",
      "echo $(id)",
      'echo "$(id)"',
      'echo "\\$(id)"',
      'echo "\\\\$(id)"',
      "echo `id`",
      'echo "`id`"',
      'echo "\\`id\\`"',
      "echo $HOME",
      'echo "$HOME"',
      "echo $'foo\\'bar' > out.txt",
      "cat <(ls)",
      "cat >(tee x)",
      "(ls)",
      "echo x > out.txt",
      "cat < in.txt",
      'grep "a > b" f > out.txt',
      'grep "expect(" f > out.txt',
      "echo '\\' > out.txt",
      'echo "a\\\\" > out.txt',
      "echo \\' > out.txt",
      "echo \\> out.txt",
      "echo \\$(id)",
      "echo \\(ls\\)",
      "# comment",
      "ls; # comment",
      "ls # ' >/dev/null; echo PWNED # '",
    ])("rejects unsafe shell syntax in %j", (command) => {
      expect(isDiscoveryReadOnly(command)).toBe(false);
      expect(isNarrowReadOnly(command)).toBe(false);
    });

    it("preserves literal redirect tokens inside quotes while stripping unquoted safe redirects", () => {
      expect(sanitizeReadOnlyShellCommand("grep 'foo >/dev/null ' file.txt", false)).toBe(
        "grep 'foo >/dev/null ' file.txt",
      );
      expect(sanitizeReadOnlyShellCommand('grep "foo >/dev/null " file.txt', false)).toBe(
        'grep "foo >/dev/null " file.txt',
      );
      expect(sanitizeReadOnlyShellCommand("grep 'foo 2>&1 ' file.txt", true)).toBe("grep 'foo 2>&1 ' file.txt");
      expect(sanitizeReadOnlyShellCommand('grep "foo 2>&1 " file.txt', true)).toBe('grep "foo 2>&1 " file.txt');
      expect(sanitizeReadOnlyShellCommand("grep 'foo >/dev/null ' file.txt 2>/dev/null", false)).toBe(
        "grep 'foo >/dev/null ' file.txt  ",
      );
      expect(sanitizeReadOnlyShellCommand("grep 'foo >/dev/null ' file.txt 2>&1", true)).toBe(
        "grep 'foo >/dev/null ' file.txt  ",
      );
      expect(isNarrowReadOnly("grep 'foo >/dev/null ' file.txt")).toBe(true);
      expect(isDiscoveryReadOnly("grep 'foo >/dev/null ' file.txt")).toBe(true);
      expect(isNarrowReadOnly('grep "foo 2>&1 " file.txt')).toBe(true);
      expect(isDiscoveryReadOnly('grep "foo 2>&1 " file.txt')).toBe(true);
      expect(isNarrowReadOnly("grep 'foo >/dev/null ' file.txt 2>&1")).toBe(false);
      expect(isDiscoveryReadOnly("grep 'foo >/dev/null ' file.txt 2>&1")).toBe(true);
      expect(sanitizeReadOnlyShellCommand("ls\t2>/dev/null", false)).toBe("ls\t ");
      expect(isNarrowReadOnly("ls\t2>/dev/null")).toBe(true);
    });

    it.each(["find . -name '*.ts'", "find . -delete", "find . -exec rm {} +"])(
      "keeps non-allowlisted find invocation %s rejected",
      (command) => {
        expect(isDiscoveryReadOnly(command)).toBe(false);
        expect(isNarrowReadOnly(command)).toBe(false);
      },
    );
  });
});
