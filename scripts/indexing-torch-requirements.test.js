import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

import { selectTorchInstallPlan } from "./indexing-install-plans.js";

const INTEL_MAC_MARKER = 'sys_platform == "darwin" and platform_machine == "x86_64"';
const OTHER_MARKER = 'sys_platform != "darwin" or platform_machine != "x86_64"';

function torchPins() {
  const pins = new Map();
  for (const line of readFileSync(resolve("packages/code-index/requirements.txt"), "utf8").split("\n")) {
    const match = /^torch==(\S+);\s*(.+)$/.exec(line.trim());
    if (match) pins.set(match[2], match[1]);
  }
  return pins;
}

// The installer force-installs the planned torch build (CPU, CUDA or ROCm wheel index) before
// `pip install -r requirements.txt`; a different requirements pin would replace that build with
// the default PyPI wheel.
test("installs the same torch version that requirements.txt pins for each platform", () => {
  const pins = torchPins();
  assert.deepEqual([...pins.keys()].sort(), [INTEL_MAC_MARKER, OTHER_MARKER].sort());
  const hosts = [
    { platform: "darwin", architecture: "x64", marker: INTEL_MAC_MARKER },
    { platform: "darwin", architecture: "arm64", marker: OTHER_MARKER },
    { platform: "linux", architecture: "x64", marker: OTHER_MARKER },
    { platform: "linux", architecture: "arm64", marker: OTHER_MARKER },
  ];
  for (const { platform, architecture, marker } of hosts) {
    const backends = platform === "linux" && architecture === "x64" ? ["cpu", "cuda", "rocm"] : ["auto"];
    for (const requestedBackend of backends) {
      const plan = selectTorchInstallPlan({
        platform,
        architecture,
        requestedBackend,
        hasAmdComputeDevice: false,
        hasNvidiaComputeDevice: false,
      });
      assert.equal(plan.version, pins.get(marker), `${platform}/${architecture}/${requestedBackend}`);
    }
  }
});

test("keeps torch at or above 2.13.0 wherever PyTorch still publishes wheels", () => {
  const [major, minor] = torchPins().get(OTHER_MARKER).split(".").map(Number);
  assert.ok(major > 2 || (major === 2 && minor >= 13), "torch 2.12.x and older carry CVE-2025-3000");
});
