#!/usr/bin/env python3
"""Install scoped Agent Memory adapters into this user's existing profiles."""
import argparse
import json
import os
from pathlib import Path
import re
import shlex
import shutil
import stat
import subprocess
import tempfile
import tomllib

SOURCE = Path(__file__).resolve().parent
HOME = Path.home()
LIB = HOME / ".local/lib/agent-memory-policy"
STATE = HOME / ".config/agent-memory-policy"
PRIVATE = STATE / "rollback"
NODE = shutil.which("node")
BROTLI = shutil.which("brotli")
UNSPECIFIED = object()


def private_directory(path):
    path.mkdir(mode=0o700, parents=True, exist_ok=True)
    attrs = path.lstat()
    if not stat.S_ISDIR(attrs.st_mode) or attrs.st_mode & 0o077 or attrs.st_uid != os.getuid():
        raise RuntimeError(f"Unsafe private directory at {path.name}")


def snapshot(path, old):
    relative = "-".join(path.relative_to(HOME).parts)
    with tempfile.NamedTemporaryFile(dir=PRIVATE, prefix=relative + ".", suffix=".br", delete=False) as output:
        subprocess.run([BROTLI, "-q", "6", "-c"], input=old, stdout=output, check=True)
        output.flush()
        os.fsync(output.fileno())
        restored = subprocess.run([BROTLI, "-d", "-c", output.name], stdout=subprocess.PIPE, check=True)
        if restored.stdout != old:
            raise RuntimeError(f"Cannot verify backup at {path.name}")


def write(path, data, backup=True, expected=UNSPECIFIED):
    if path.is_symlink():
        raise RuntimeError(f"Will not replace a symlink at {path.name}")
    old = path.read_bytes() if path.is_file() else None
    if expected is not UNSPECIFIED and old != expected:
        raise RuntimeError(f"Concurrent update at {path.name}")
    if old == data:
        return
    if old is not None and backup:
        snapshot(path, old)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as temporary:
        temporary.write(data)
        temporary.flush()
        os.fsync(temporary.fileno())
    try:
        if (path.read_bytes() if path.is_file() else None) != old or path.is_symlink():
            raise RuntimeError(f"Concurrent update at {path.name}")
        os.replace(temporary.name, path)
    finally:
        Path(temporary.name).unlink(missing_ok=True)


def write_json(path, transform):
    if path.is_symlink():
        raise RuntimeError(f"Will not change a symlink at {path.name}")
    current = path.read_bytes() if path.is_file() else None
    original = json.loads(current) if current is not None else {}
    transform(original)
    write(path, (json.dumps(original, ensure_ascii=False, indent=2) + "\n").encode(), expected=current)


def add_hook(config, surface, timeout, completion=False):
    command = shlex.join([NODE, str(LIB / "lifecycle-hook.js"), surface])
    hooks = config.setdefault("hooks" if surface != "antigravity" else "agentMemory", {})
    if surface == "antigravity":
        events = hooks.setdefault("Stop" if completion else "PreInvocation", [])
        if not any(handler.get("command") == command for handler in events):
            events.append({"type": "command", "command": command, "timeout": timeout})
        return
    rules = hooks.setdefault("Stop" if completion else "UserPromptSubmit", [])
    matched = False
    for group in rules:
        for handler in group.get("hooks", []):
            if handler.get("command") != command:
                continue
            matched = True
            if surface == "claude" and handler.get("onFailure") == "block":
                del handler["onFailure"]
    if matched:
        return
    handler = {"type": "command", "command": command, "timeout": timeout}
    rules.append({"hooks": [handler]})


def replace_codex_connector():
    path = HOME / ".codex/config.toml"
    current = path.read_bytes() if path.exists() else None
    text = current.decode() if current is not None else ""
    section = re.compile(r"(?ms)^\[mcp_servers\.agentmemory(?:\.[^\]]+)?\][^\n]*\n(?:(?!^\[).)*")
    cleaned = section.sub("", text).rstrip()
    block = (
        "[mcp_servers.agentmemory]\n"
        + "command = " + json.dumps(NODE) + "\n"
        + "args = [" + json.dumps(str(LIB / "mcp-server.js")) + "]\n"
    )
    output = cleaned + "\n\n" + block
    previous = tomllib.loads(text)
    planned = tomllib.loads(output)
    for configuration in (previous, planned):
        configuration.get("mcp_servers", {}).pop("agentmemory", None)
    if previous != planned:
        raise RuntimeError("Refusing to modify unrelated Codex configuration")
    write(path, output.encode(), expected=current)


def install_p():
    directory = HOME / ".p/agent/extensions"
    previous = directory / "agentmemory"
    if previous.is_dir() and not previous.is_symlink():
        raise RuntimeError("P's old extension is a real directory; preserve it for manual migration")
    active = directory / "agentmemory"
    target = LIB / "p-extension"
    if active.is_symlink() and active.resolve() != target:
        rollback = PRIVATE / "p-extension-original-target"
        if not rollback.exists():
            write(rollback, os.readlink(active).encode(), backup=False)
    with tempfile.TemporaryDirectory(dir=directory, prefix=".agent-memory-install.") as temporary:
        candidate = Path(temporary) / "agentmemory"
        candidate.symlink_to(target, target_is_directory=True)
        os.replace(candidate, active)

    def disable_legacy(config):
        config.get("mcpServers", {}).pop("agentmemory", None)

    old_mcp = HOME / ".p/agent/mcp.json"
    if old_mcp.is_file():
        write_json(old_mcp, disable_legacy)


def install_runtime():
    private_directory(LIB)
    private_directory(STATE)
    private_directory(PRIVATE)
    private_directory(LIB / "p-extension")
    private_directory(LIB / "node_modules")
    binding = LIB / "node_modules/typebox"
    typebox = HOME / ".p/install/current/node_modules/typebox"
    if not typebox.is_dir():
        raise RuntimeError("Cannot locate the installed P TypeBox dependency")
    if not binding.is_symlink() and binding.exists():
        raise RuntimeError("Unexpected P dependency entry")
    if binding.is_symlink() and binding.resolve() != typebox.resolve():
        raise RuntimeError("Unexpected P TypeBox dependency link")
    # Install dependencies before their consumers. Preserve all prior bytes
    # before the first replacement, including locally modified helpers.
    targets = {LIB / name: SOURCE / name for name in (
        "package.json", "private-io.js", "project-policy.js", "adapter.js", "query-stop-words.js",
        "query-terms.js", "antigravity-answer.js", "learning-content.js", "learning-hook.js",
        "session-context.js", "memory-cli.js", "mcp-server.js", "lifecycle-hook.js",
    )}
    targets[LIB / "p-extension/index.ts"] = SOURCE / "p-extension.ts"
    targets[STATE / "orust-client.json"] = None
    changes = []
    for path, source in targets.items():
        if path.is_symlink() or (path.exists() and not path.is_file()):
            raise RuntimeError(f"Unsafe symlink or file type at {path.name}")
        old = path.read_bytes() if path.exists() else None
        if source is None:
            config = json.loads(old) if old is not None else {}
            config.update({"node": NODE, "hook": str(LIB / "lifecycle-hook.js")})
            data = (json.dumps(config, ensure_ascii=False, indent=2) + "\n").encode()
        else:
            data = source.read_bytes()
        if data != old:
            changes.append((path, old, data))
    for path, old, _ in changes:
        if old is not None:
            snapshot(path, old)
    if not binding.is_symlink():
        binding.symlink_to(typebox, target_is_directory=True)
    for path, old, data in changes:
        write(path, data, backup=False, expected=old)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("stage", choices=("runtime", "p", "codex", "claude", "antigravity", "codex-stop", "claude-stop", "antigravity-stop"))
    args = parser.parse_args()
    if not NODE or not BROTLI:
        raise RuntimeError("The installer requires Node and Brotli")
    if args.stage == "runtime":
        install_runtime()
    elif args.stage == "p":
        install_p()
    else:
        surface = args.stage.removesuffix("-stop")
        completion = args.stage.endswith("-stop")
        path = {
            "codex": HOME / ".codex/hooks.json",
            "claude": HOME / ".claude/settings.json",
            "antigravity": HOME / ".gemini/config/hooks.json",
        }[surface]
        write_json(path, lambda config: add_hook(config, surface, 35, completion))
        if surface == "codex" and not completion:
            replace_codex_connector()
    print(f"Configured Agent Memory stage {args.stage}")


if __name__ == "__main__":
    main()
