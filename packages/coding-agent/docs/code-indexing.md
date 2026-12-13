# Code Indexing

p can maintain a local semantic index for repositories that you explicitly enable. The `semantic_search` tool uses the index to find code by concept when an exact symbol, literal, or path is not known.

Code indexing is local by default. Repository text is sent to the local embedding server and stored in a local Qdrant database. It is not sent to a remote embedding provider unless you explicitly configure remote backends.

See [Architecture](architecture.md) for a detailed overview of the indexing service and data flow.

## Install the background service

For a source checkout, run:

```bash
./reinstall.sh
```

On supported macOS and Linux systems, this requires a clean committed Git checkout, copies its exact HEAD into a fresh `~/.p/install/versions/` directory, and builds and relinks p from that centralized copy before installing the per-user `com.dst.p.code-index` service. `~/.p/install/current` is updated only after the service and a real semantic-search smoke test succeed; `previous` retains the prior successful runtime. Reinstalling from an already installed runtime relinks and checks it without rebuilding its files. If a new install fails, the source wrapper attempts to restore `current`; a first install has no previous centralized runtime to restore. The restoration reruns the previous runtime's own `reinstall.sh` with `P_INDEXING_RESTORING_VERIFIED_RUNTIME=1`: that runtime already passed the semantic-search smoke when it was installed, so if the smoke fails again now (for example, the embedding server refuses to load because too little memory is free at that moment), the failure is reported and the restored service still starts instead of leaving indexing stopped. This applies when the previous runtime already contains this behaviour. A per-home lock in `~/.p/install/` serializes global CLI and service changes across custom agent directories, while each agent directory retains its indexing reinstall lock. To roll back both the CLI and service, run `bash ~/.p/install/previous/reinstall.sh` and let its checks complete; changing only the `current` symlink is not a rollback because the global npm link and service point directly to a version directory. Both the global CLI and service execute from the installed copy, not the source worktree. The installer supports arm64 and x64, downloads a checksummed native Qdrant binary, creates a Python virtual environment with pinned embedding dependencies, and finishes with a real end-to-end semantic-search smoke test against a temporary repository. Docker is not used.

On Linux x64, the installer selects a PyTorch build from the available compute device: ROCm 7.2 when `/dev/kfd` exposes AMD compute, CUDA 12.6 when an NVIDIA compute device is present, and CPU-only otherwise. The selected flavor is part of the environment marker, so rerunning `./reinstall.sh` replaces an old CPU-only environment after ROCm or CUDA becomes available. Set `torchBackend` to `cpu`, `rocm`, or `cuda` in `~/.p/agent/code-rag.json` to override automatic selection.

Indexing-mode selection is hardware-aware. The interactive installer always offers `fast (BM25)`, which builds and queries only the local sparse lexical index without starting the embedding server. It also detects supported NPU, GPU, and CPU paths and displays only hybrid-search choices that the current host can use. A saved accelerator selection is rejected and replaced when its hardware or supported host runtime is no longer present. NPU installation is automatic on supported Linux x64 hosts: the installer reads PCI vendor/device IDs, installs the matched system and Python components, verifies that the runtime enumerates the NPU, and then runs the same real semantic-search smoke test used by every reinstall. A generic `"embeddingDevice": "npu"` selects the detected vendor. Use `amd-phoenix-npu`, `amd-ryzenai-npu`, or `intel-openvino-npu` when a machine exposes multiple supported NPUs or when an explicit backend is desired.

- AMD Phoenix and Hawk Point install the pinned AMD XRT PPA, MLIR-AIE 1.4.0, and matched Peano toolchain on Ubuntu 24.04 with Linux 6.17 or newer. The installer compiles an `npu1` probe and the full BF16 Qwen3 embedding encoder, then validates one and batch inputs against CPU golden vectors before marking the backend ready. Tokenization, last-token pooling, and L2 normalization remain on the host; Qwen projections, RMSNorm, RoPE, attention and softmax, SiLU/SwiGLU, and residual flow dispatch to the NPU. Compiled artifacts are keyed by the model and weight revision, precision, fixed sequence variants, batch contract, NPU generation, MLIR-AIE, Peano, and XRT.
- AMD Strix Point and Krackan Point install the official Ryzen AI 1.8 Linux XRT/plugin bundle and EULA-distributed `ryzen_ai-1.8.0.tgz` package on Ubuntu 24.04. AMD requires the package archive to be downloaded once through its account/EULA flow; after it is placed in `~/Downloads` or the configured archive path, extraction, installation, and validation are automatic. The installer runs AMD's package installer inside the managed Python 3.12 environment and validates the versions that the package actually installed, including VOE, ONNX Runtime, and `VitisAIExecutionProvider`; it does not substitute the Phoenix IRON flow or guess compatible wheel versions.
- Intel Core Ultra installs the pinned Intel NPU 1.32.1, Level Zero 1.27.0, OpenVINO 2026.1, and Optimum Intel 2.1 stack on Ubuntu 24.04. Meteor Lake, Arrow Lake, Lunar Lake, Panther Lake, and Wildcat Lake PCI devices are recognized. The installer configures `render` access and requires OpenVINO to enumerate and compile the embedding model for `NPU`.

All Linux NPU paths fail closed inside the embedding runtime: they never silently execute the requested NPU workload on CPU. If NPU driver installation, provider validation, model compilation, or the inference probe fails during an interactive install, the installer explains the reason and asks the user to choose from the detected GPU backends and CPU. The fallback is persisted and independently validated; a GPU whose PyTorch accelerator probe fails is removed from the next fallback prompt. Non-interactive installs still fail instead of choosing for the user. If the installed kernel is below the supported minimum, the installer installs Ubuntu's HWE kernel and offers the same fallback while reporting that a reboot and reinstall rerun are required before NPU validation can continue. Downloads are version-pinned and checksum-verified; the AMD source checkout is additionally revision-verified.

On Apple Silicon, the installer labels PyTorch Metal as **GPU (MPS)** and offers **NPU (Apple Neural Engine)** separately. macOS 27 and newer use the verified Core AI Qwen artifact fully placed on ANE; long inputs are covered by bounded 64-token ANE windows so the service does not load a second full model graph. The worker is recycled before its native NDArray/IOSurface pool can be exhausted, and an unexpected worker exit is restarted and retried once. Older macOS releases preserve the ONNX Runtime CoreML EP path, which executes supported subgraphs on ANE and the remainder on CPU. Intel macOS continues to use its compatible CPU path.

## Official accelerator references

The accelerator implementations and installers are based on the primary vendor and runtime documentation below. Hardware detection alone is not treated as backend support: p exposes an accelerator only after the required runtime can enumerate it and the embedding pipeline passes its inference probe. Installer manifests pin exact versions instead of following an unversioned latest release.

| Platform | Indexing runtime | Official references |
|---|---|---|
| AMD Phoenix and Hawk Point NPU (`npu1`, AIE2) | AMD XDNA/XRT with MLIR-AIE IRON and compiled NPU kernels | [MLIR-AIE device support](https://xilinx.github.io/mlir-aie/dev/Devices/), [Linux and IRON setup](https://xilinx.github.io/mlir-aie/dev/getting-started/), [IRON NPU tutorial](https://xilinx.github.io/mlir-aie/dev/programming_guide/mini_tutorial/), [IRON compilation stages](https://xilinx.github.io/mlir-aie/dev/programming_guide/compilation_stages/), [AMD XDNA Linux driver](https://github.com/amd/xdna-driver) |
| AMD Strix Point and Krackan Point NPU (`npu2`, AIE2P) | AMD Ryzen AI/Vitis AI | [Ryzen AI release notes and compatibility table](https://ryzenai.docs.amd.com/en/latest/relnotes.html), [Ryzen AI Linux installation](https://ryzenai.docs.amd.com/en/latest/linux.html), [ONNX Runtime Vitis AI Execution Provider](https://onnxruntime.ai/docs/execution-providers/Vitis-AI-ExecutionProvider.html), [AMD XDNA Linux driver](https://github.com/amd/xdna-driver) |
| Intel Core Ultra NPU | Intel Linux NPU driver with OpenVINO `NPU` device | [OpenVINO NPU device](https://docs.openvino.ai/2026/openvino-workflow/running-inference/inference-devices-and-modes/npu-device.html), [Intel Linux NPU driver](https://github.com/intel/linux-npu-driver), [Intel NPU driver releases](https://github.com/intel/linux-npu-driver/releases) |
| Apple Silicon | Core AI on ANE for macOS 27+; ONNX Runtime CoreML EP hybrid on older macOS; PyTorch MPS as the separate GPU path | [ONNX Runtime CoreML Execution Provider](https://onnxruntime.ai/docs/execution-providers/CoreML-ExecutionProvider.html), [PyTorch MPS backend](https://docs.pytorch.org/docs/stable/notes/mps.html), [Apple: Accelerated PyTorch training on Mac](https://developer.apple.com/metal/pytorch/) |
| AMD GPU fallback | PyTorch for ROCm | [ROCm installation for Linux](https://rocm.docs.amd.com/projects/install-on-linux/en/latest/), [PyTorch on ROCm](https://rocm.docs.amd.com/projects/ai-ecosystem/en/latest/frameworks/pytorch/install.html) |
| NVIDIA GPU fallback | PyTorch for CUDA | [PyTorch local installation](https://pytorch.org/get-started/locally/), [PyTorch CUDA semantics](https://docs.pytorch.org/docs/stable/notes/cuda.html) |

AMD's current Ryzen AI compatibility matrix and the lower-level MLIR-AIE device matrix describe different support layers. Ryzen AI documents the model types supported by its packaged inference stack, while MLIR-AIE documents programmable access to the underlying `npu1` and `npu2` hardware. p therefore keeps the Phoenix/Hawk Point IRON path separate from the Strix/Krackan Vitis AI path rather than interpreting general XDNA device support as proof that a particular embedding graph can run.

The service starts at login and restarts after failures. Its status file and the repository registry (`indexed-repos.json`) are written through per-process temporary files; a failed write or rename removes that file, and each daemon start removes temporary status and registry files left by writers that are no longer running. The embedding server starts lazily after at least one repository is enabled. Qdrant also starts lazily on a new installation, but an existing local database starts with the daemon so collection maintenance can run. Persisted Qdrant recovery has a five-minute default startup budget and does not block indefinitely. The first index may download the configured embedding model and can take several minutes for a large repository.

The background daemon (`indexing-service-daemon.js`) manages the lifecycle of the Qdrant and embedding server processes, ensuring they are only running when needed and restarting them if they crash. A per-agent-directory daemon lock prevents manual, launchd, and systemd starts from running overlapping index writers. Reinstall also stops validated stale daemon and managed-backend processes left by an older service installation before running its smoke test.

The service installer currently supports:

- macOS arm64 and x64 through launchd, although the pinned Python dependencies do not currently install on Intel macOS (see [Python dependency security](#python-dependency-security));
- Linux arm64 and x64 through a systemd user service;
- Python 3.10 or newer, except Intel macOS, which requires Python 3.10–3.12.

The generated service launches the Node binary that ran the installer through a stable path. When a `node` on the installing shell's `PATH` resolves to that same binary and is not itself version- or session-scoped, the service records that link, for example Homebrew's `/opt/homebrew/bin/node` instead of `/opt/homebrew/Cellar/node/<version>/bin/node`, which `brew upgrade node` deletes. Version-specific installs such as nvm, asdf, Volta, Homebrew `HEAD` builds, or snap revisions have no such link; the installer then keeps the running binary and warns that `./reinstall.sh` must be rerun after upgrading or removing that Node version. The service `PATH` starts with the managed Python environment, followed by the installing shell's `PATH` without empty, relative, missing, duplicate, or temporary entries (the system temporary directory, `/tmp`, `/private/tmp`, `/var/folders`, `/private/var/folders`, and any `tmp` or `temp` path segment).

Normal npm installation does not run this source-checkout service installer.

## Enable a repository

When interactive p first opens a repository with no saved indexing decision, it asks whether to index it:

- **Yes** enables the repository and starts background indexing.
- **No** records the decision and does not ask again for that repository.
- Dismissing the selector records the repository as disabled and does not ask again. The canonical repository path and decision are saved in `~/.p/agent/indexed-repos.json`; use `/index enable` to opt in later.

p uses the nearest parent containing `.git` as the repository root. A directory outside a Git repository is treated as its own indexing root.

Indexing decisions are independent of project trust. Enabling indexing authorizes the local service to read indexable repository files and store their derived chunks and vectors locally.

## Commands

| Command | Behavior |
|---|---|
| `/index` | Show the repository decision, backend/device, measured real-model vectors per second, background-service state, index state, file/chunk counts, and last error |
| `/index enable` | Enable indexing for the active repository |
| `/index disable` | Stop watching and refreshing the active repository |
| `/index up` | Cancel the active lower-priority refresh, release the embedding device, and index the active repository next |

Disabling a repository preserves its existing index data. It can be enabled again without discarding the last compatible generation.

`/index up` requires indexing to be enabled. The daemon has one repository-indexing worker because one embedding device can execute one model request at a time. When lower-priority work is active, the daemon cancels its embedding request, waits until the device is idle (or stops its managed embedding process), keeps the interrupted repository queued for resumption, and only then starts the requested repository. The one-shot request is stored in `indexed-repos.json` until the daemon activates or recognizes an already active repository, so it survives a service restart without becoming a permanent priority.

## Footer status

The footer shows indexing state for the active repository by default:

| Service state or phase | Footer | Meaning |
|---|---|---|
| no decision | `🔎 ?` | No indexing decision has been saved yet |
| `disabled` | `🔎 OFF` | Indexing is disabled for this repository |
| service unavailable | `🔎 ON!` | Indexing is enabled, but the daemon is not running |
| `queued` | `🔎 queued` | The repository is waiting for the single indexing worker |
| `initializing` | `🔎 init` | The daemon is starting the backend or loading persisted index state |
| `scanning` | `🔎 scanning N/M` | Repository files are being discovered; no embedding percentage is shown |
| `preparing` | `🔎 preparing N/M` | Files are being read, chunked, and added to the sparse vocabulary; no embedding percentage is shown |
| `indexing` | `🔎 42.0% (N/M chunks)` | Chunks are being copied or embedded; the percentage is calculated from real chunk progress |
| `finalizing` | `🔎 finalizing` | The refreshed manifest is being committed atomically |
| `ready` | `🔎: ✅` | The repository has a ready index |
| `stale` | `🔎 ON` or a queued/active phase | The last generation is readable but source files require refresh |
| `partial`, `unavailable`, or `error` | `🔎 ON!` | The latest refresh or local backend failed; `/index` shows the error |

ETA is shown only during `indexing`, after at least five seconds of measured percentage movement. Scanning, preparing, and finalizing never borrow a synthetic percentage from the full operation, so backend startup cannot appear as an immediate jump to 15%.

Open `/settings` and change **Indexing info** to hide or show both the marker and percentage. This setting only controls footer visibility; use `/index enable` or `/index disable` to change whether the repository is indexed.

## Background behavior

For every enabled repository, the service:

1. initializes the local Qdrant and embedding backends on demand;
2. builds or incrementally refreshes the repository index;
3. watches the repository recursively for file changes;
4. debounces bursts of writes before refreshing;
5. retries transient failures;
6. periodically reconciles the repository to recover from missed filesystem events;
7. prioritizes an enabled repository when PAgent opens its `semantic_search` tool while preserving FIFO order for ordinary file-change refreshes;
8. honors `/index up` as an explicit higher-priority request and safely preempts the single lower-priority repository worker.
9. reconciles owned local Qdrant collections at startup and again after every completed 24-hour maintenance interval.

```mermaid
sequenceDiagram
    participant Watcher as FS Watcher
    participant Daemon as Indexing Daemon
    participant Embed as Embedding Server
    participant Qdrant as Qdrant DB
    
    Watcher->>Daemon: File Changed event
    Daemon->>Daemon: Debounce (750ms)
    Daemon->>Daemon: Queue for refresh
    Daemon->>Embed: Embed new/changed chunks
    Embed-->>Daemon: Chunks vectors
    Daemon->>Qdrant: Upsert vectors
    Daemon->>Daemon: Update indexing-service-status.json
```

Refreshes compare current file hashes with the stored manifest. Added and changed files are embedded, deleted files are removed, and unchanged files are not re-embedded. Hashing and chunk preparation run in a bounded worker-thread pool inside the active repository refresh. The pool leaves one logical CPU available, observes cgroup memory limits on Linux, preserves an explicit memory reserve, and caps both worker count and estimated in-flight memory. If the remaining budget cannot safely fit one preparation worker, indexing stops with a resource error instead of consuming the reserve.

Changed files are written before their prior point IDs are removed. Cleanup scrolls only the indexed `repoId` and `fileId` fields, compares `fileHash` client-side, and deletes explicit obsolete IDs; this keeps strict remote Qdrant deployments compatible without a high-cardinality `fileHash` payload index. Deleted files use the same indexed repository/file identity filter to remove all of their points.

```mermaid
flowchart TD
    Start[Daemon start or completed 24h interval] --> Ready[Ensure local Qdrant is ready]
    Ready --> Ownership{Anonymous request rejected and saved key accepted?}
    Ownership -- No --> Skip[Skip this collection pass]
    Ownership -- Yes --> S1[Snapshot registry, manifests, checkpoints, and refresh locks]
    S1 --> Inventory[List exact managed-namespace collections]
    Inventory --> S2[Repeat protection snapshot]
    S2 --> Unsafe{Live or ambiguous refresh lock?}
    Unsafe -- Yes --> Retain[Retain every collection]
    Unsafe -- No --> Protect[Protect union of both snapshots]
    Protect --> Eligible{Not referenced by a live repository, exact managed name, at least 24h old?}
    Eligible -- No --> Retain
    Eligible -- Yes --> Delete[Delete collection]
    Skip --> Retry[Retry after 15 minutes]
    Retain --> Schedule[Schedule next run after 24h]
    Delete --> Schedule
```

Collection deletion is deliberately conservative. Before every startup or daily pass, the collector itself proves ownership by requiring the endpoint to reject an anonymous health request and accept its saved API key. These probes allow 15 seconds, because Qdrant can stall for seconds while it optimizes segments, and they run in the background, so a slow probe never delays indexing. If ownership is unproven, that pass is skipped before inventory and retried 15 minutes later instead of after the daily interval. Both manifest/checkpoint snapshots and the indexed-repository registry must be readable, a cross-process repository refresh lock blocks deletion, names must match the exact p generation grammar, and new collections receive at least a 24-hour grace period.

Only live repositories keep their collections: enabled registry entries whose directory exists. For each one the collector computes the code-rag directory id the indexing service uses now (a hash of the canonical root and its `origin` remote) and protects the collections that directory's manifest and rebuild checkpoint reference. A remote change starts a new directory, so the previous directory for the same root becomes a superseded generation; it stays protected until the current directory has a committed manifest at least as recent as its own and no rebuild checkpoint of its own is pending. Collections of disabled repositories, of unregistered roots, and of enabled repositories whose directory is gone while its parent directory still exists are deleted after the grace period. Re-enabling such a repository rebuilds its index. An enabled repository whose parent directory is also missing, as on an unmounted volume, keeps every generation. Startup maintenance is asynchronous after Qdrant readiness, so schema backfills or cleanup cannot consume the backend startup timeout. Remote and externally managed Qdrant endpoints never receive local orphan deletion because this installation cannot prove ownership of other clients' collections. After the collection pass, the same snapshots also remove a repository's code-rag directory (its manifest, rebuild checkpoint and BM25 vocabulary) once nothing protects it, none of the collections it references remain in Qdrant, and none of its direct entries changed for 24 hours; only directories named like a repository id (64 hexadecimal characters) are ever considered, so an embedded Qdrant storage directory or any other folder in the data directory is never touched. Before a referenced manifest collection is first searched, incrementally refreshed, or scanned for a sparse-generation refresh, it receives shared, retryable required-index maintenance. Search waits are bounded by the search timeout and revalidate a replacement collection after concurrent generation changes; index creation waits for Qdrant to report the operation completed before filtered operations can use it, without delaying daemon readiness.

Full rebuilds stream prepared chunks through a private mode-`0600` disk spool while building the frozen BM25 vocabulary. This keeps source-text memory bounded by the preparation window and embedding batch rather than the total repository size. The service checks free disk space before creating the spool, preserves a disk reserve, and removes the spool after success, cancellation, or failure.

If a changed file changes again between scanning and embedding, the refresh reads its latest stable contents; later changes remain queued for the next pass. Per-file reads are hard-capped at `maxFileBytes`, including when a file grows after discovery. Repository locks prevent concurrent refreshes from corrupting an index, and a live lock is never stolen solely because it is old. Each repository operation has a 30-minute deadline; expiration cancels the active backend request before the daemon schedules a retry. Small change sets update the current Qdrant collection in place: the refresh records the touched paths in `pending-file-cleanup.json`, stores the new file versions next to the old ones, atomically commits the manifest, and only then deletes the old versions. Search returns only chunks whose file hash matches the committed manifest, so cancellation cannot expose a partially updated index, and the next refresh reclaims any versions a cancelled or failed refresh left behind. Cleanup never fails a refresh, keeps failed or cancelled paths recorded, and a committed generation copy or rebuild discards the record. A refresh builds a new isolated generation only when more than `fullSparseRebuildChangeRatio` of the files changed or accumulated sparse-vocabulary drift exceeds `sparseRebuildDriftRatio`; that copy rewrites every point of the repository, while an in-place refresh writes only the changed chunks. Changes that arrive during an active refresh remain queued behind older work. Explicit `/index up` preemption preserves the interrupted repository as queued work rather than treating cancellation as an indexing failure.

The daemon owns local backend processes and repository refreshes; repository and tool service instances do not independently spawn competing Qdrant or embedding servers. Creating the real `semantic_search` tool for an already enabled repository only refreshes that repository's request timestamp in `indexed-repos.json`; the daemon observes the registry change and performs the prioritized work. A `semantic_search` service reloads the atomically written manifest before every search, so a long-running p process observes a newer generation written by the daemon. A `require_fresh` search returns a stale or not-ready error until the daemon commits a fresh generation; it does not index in the PAgent process. A manifest whose Qdrant collection has disappeared is incompatible and forces a full daemon rebuild; it cannot pass through the no-change incremental path as ready.

The embedding server measures currently available system and accelerator memory before loading the model. It keeps a safety reserve, selects CPU thread count and embedding micro-batch size from the remaining budget, and refuses to load when neither backend can safely fit. Automatic device selection may use CPU when an accelerator cannot fit, but an explicitly selected accelerator fails closed instead of silently changing performance characteristics. During indexing it recalculates memory headroom before requests and halves the micro-batch after an out-of-memory error. On MPS it leaves PyTorch's allocator watermarks at their framework defaults instead of imposing a smaller application-level hard limit; it never disables the high watermark. Repeated successful requests release the temporary OOM batch ceiling.

At model startup the server runs the fixed benchmark corpus through the real selected model, then accumulates the same timing across real multi-vector indexing requests. `/index` reports the observed vectors per second, sample size, elapsed embedding time, and backend. Single-vector semantic-search queries do not replace the indexing measurement.

NPU health is based on the active runtime, not merely a device node. Phoenix health reports `selectedBackend: amd-phoenix-npu`, generation `npu1`, the MLIR-AIE runtime and artifact hashes, covered encoder operations, and the real dispatch count. STX/KRK health reports `selectedBackend: amd-ryzenai-npu` and `executionProvider: VitisAIExecutionProvider`; Intel health reports `selectedBackend: intel-openvino-npu`, `executionProvider: OpenVINO Runtime`, and an Intel OpenVINO NPU execution device. The runtime section independently reports whether each vendor runtime is currently available. `fallbackOccurred` remains false for a healthy NPU and no NPU request is allowed to start as CPU.

Qwen3 embedding vectors use last non-padding token pooling with L2 normalization. Manifests include the embedding compatibility group, pooling, and normalization metadata; indexes created without matching metadata are stale and rebuild before search so vectors produced by different pooling rules are not mixed.

Common generated and dependency directories such as `.git`, `node_modules`, `dist`, `build`, `coverage`, `target`, and `storage` are ignored by the watcher. Repository discovery also applies `.gitignore`, secret-file exclusions, binary and file-size limits, and out-of-root symlink protection.

macOS and Windows watch each repository with one native recursive watcher. On Linux the daemon places one inotify watch on each non-ignored directory, never on files, ignored directories, or symlinked directories, so a repository costs about as many of the user's `fs.inotify.max_user_watches` as it has source directories. (Node's own recursive `fs.watch` on Linux watches every file and directory, ignored trees included, and silently stops at the first watch it cannot place.) If a watch still cannot be placed, the daemon logs `Recursive file watch failed for <repository>`, watches only the repository root, and nested changes wait for the five-minute reconciliation; raise `fs.inotify.max_user_watches` and restart the service.

The `semantic_search` tool checks the repository opt-in registry before accessing the index. When indexing is disabled or has not been approved, it returns `RAG_DISABLED` and directs the agent to exact search and file reads. Backend failures returned with an empty result are exposed as tool errors; a healthy ready index with no matching chunks is reported as a successful no-match result.

## Menu bar and system tray

The daemon starts a small status indicator: a menu-bar item on macOS (`p-indexing-tray`, built from `packages/coding-agent/src/tray/macos`) and a GTK/AppIndicator item on Linux desktops with a display (`indexing_tray.py`). Set `enableTray` to `false` in `code-rag.json` to disable it. The daemon starts the tray as soon as it holds its lock, before Qdrant and the registry sync, which can take minutes after a restart. After a clean stop the tray reads "Starting..." until the new daemon writes its first status to `indexing-service-status.json`. A second daemon that fails to take the lock leaves the running daemon's tray alone.

On macOS the tray is not a child of the daemon. launchd gives the daemon's job (no `ProcessType`) light resource limits that clamp it to utility QoS, and a child process inherits that clamp: under CPU load the menu took 10-30 s to open. The daemon therefore runs the tray as its own per-session launchd job, `com.dst.p.code-index-tray.<hash of the agent directory>`, with `ProcessType` `Interactive`, `RunAtLoad` and no `KeepAlive`. Its canonical plist lives in `~/.p/agent/indexing-service/`, and for the default `~/.p/agent` directory it is mirrored to `~/Library/LaunchAgents/com.dst.p.code-index-tray.<hash>.plist` so the menu-bar widget still starts at login when the indexing service is stopped/disabled (non-default `P_CODING_AGENT_DIR` jobs never write to `~/Library/LaunchAgents`, and disabling the tray removes the mirrored plist). The daemon runs `launchctl kickstart` (which leaves a running tray alone) at start, at each five-minute reconcile, and when `code-rag.json` or `settings.json` changes, at most once a minute between stops; it bootstraps the plist when launchd does not know the job and reloads it when the definition changes. The definition carries the SHA-256 of the tray binary in `P_INDEXING_TRAY_BINARY_SHA256`, because a reinstall writes the new build to the same path and a running tray keeps executing the file it started from. A changed binary therefore reloads the job, which restarts the tray exactly once: at the daemon restart that follows a reinstall, or at the next five-minute reconcile when the binary was replaced under a running daemon. A rebuild with identical bytes leaves the tray running, and while the binary cannot be read the daemon reports no tray and leaves launchd alone until the next attempt. `launchctl print gui/<uid>/com.dst.p.code-index-tray.<hash>` shows the digest the running tray was started with; compare it with `shasum -a 256 ~/.p/agent/indexing-service/bin/p-indexing-tray`. Daemon shutdown and disabling the tray send it `SIGTERM` with `launchctl kill` (except when the daemon stops while `serviceEnabled` is `false` and the tray remains enabled, so the tray stays alive to offer Start). The launchd-managed tray terminates a leftover `p-indexing-tray` that holds the single-instance lock, such as a tray an older daemon started as its child. A daemon constructed by library code or tests has no tray; only the service entry point starts one. Each agent directory used with the service gets its own tray job, which stays loaded (idle once the tray exits) until logout.

The menu shows the service state, compute device, repositories, and these actions:

| State | Service item | Other actions |
|---|---|---|
| Running | **Stop Indexing Service** | Restart, Reindex All Repositories, and per-repository Prioritize / Re-index are enabled |
| Stopped | **Start Indexing Service** | Restart, Reindex All, and Prioritize are disabled; the status line reads "Stopped" even if `indexing-service-status.json` is stale |
| Stopped, service not installed | **Start Indexing Service (not installed)**, disabled | Run `./reinstall.sh` to install it |
| Stop, Start, or Restart in progress | "Stopping..." / "Starting..." / "Restarting...", disabled | All service actions are disabled until it finishes |

Stopping frees the memory held by the daemon, its embedding server, and Qdrant. On macOS the tray persists `serviceEnabled: false` in `code-rag.json`, runs `launchctl bootout gui/<uid>/com.dst.p.code-index` and `launchctl disable gui/<uid>/com.dst.p.code-index`, and sets `RunAtLoad` and `KeepAlive` to `false` in `~/Library/LaunchAgents/com.dst.p.code-index.plist`. Choosing **Start Indexing Service** sets `serviceEnabled: true`, restores `RunAtLoad` and `KeepAlive` to `true`, runs `launchctl enable`, and bootstraps the plist. On Linux it runs `systemctl --user stop|start com.dst.p.code-index.service`.

On macOS, a stopped service stays stopped across logins and `./reinstall.sh` runs until you choose **Start Indexing Service** (or set `serviceEnabled: true` in `code-rag.json`), while only the tray widget launches at login. If the daemon is invoked while `serviceEnabled` is `false`, it refreshes the macOS tray if enabled, marks `indexing-service-status.json` as stopped, and exits without starting backends. While the service is stopped, the footer shows the service as unavailable (see Footer status) and nothing is indexed.

The macOS tray survives a Stop so it can offer Start: the daemon preserves an enabled tray when stopping with `serviceEnabled: false`, and the tray also ignores `SIGTERM` for the duration of the `bootout`. On Linux the tray is a child of the systemd unit, so systemd stops it together with the service; start the service again with `systemctl --user start com.dst.p.code-index.service`.

The menu is built from in-memory state only. The tray reads its JSON files, probes `launchctl print` (or `systemctl --user is-active`), and checks the plist on background queues every two seconds, so opening the menu never waits on disk or a subprocess. The menu-bar icon and tooltip are reassigned only when they change, because every assignment re-renders the item in the system menu bar. State older than ten seconds is shown with "(refreshing...)".

Both trays treat a repository as indexing while the daemon reports it as `initializing` or `updating`, the states it writes from the moment a refresh starts until it ends; the status file has no `indexing` state. During that time the macOS item shows the indexing dot, the tooltip and status line name the repository, and the repository entry reads `Indexing`. Like the footer, the trays show a percentage only in the `indexing` phase and name the `scanning`, `preparing` and `finalizing` phases instead, because those phases do not report overall progress. A `queued` repository is labelled `Queued` and a failed one `Error`.

On macOS, while the service runs, the menu shows a `Resources:` line with the CPU, memory and GPU used by the daemon and every process it spawned (Qdrant, the embedding server and their helpers). Its submenu lists each process with its own figures, plus the utilization of the whole GPU across all apps. CPU follows Activity Monitor: 100% is one core, so a busy tree can exceed 100%. Memory is the physical footprint, the figure Activity Monitor shows, not the resident size: on Apple silicon it includes the Metal buffers of the embedding model, while the resident size of the same process can be a few percent of it. GPU time per process comes from the GPU driver's IORegistry entries (`AppUsage` of each accelerator client), the source of Activity Monitor's GPU column; these keys are not public API, so the GPU figures are left out when the driver does not expose them. The tray samples only while the menu is open, once a second on a timer that keeps firing during menu tracking, so the closed menu costs nothing and the open one updates in place. The first sample shows memory at once; CPU and GPU appear a second later. A process that outlived its parent is re-parented to launchd and no longer counted. The tray refuses to sample a status-file pid whose process started after the daemon recorded `startedAt`, which means the pid was reused.

## Local files and processes

With the default agent directory, indexing state is stored under `~/.p/agent`:

| Path | Purpose |
|---|---|
| `indexed-repos.json` | Saved enabled/disabled decision and any unacknowledged one-shot priority request for each repository |
| `indexing-service-status.json` | Daemon PID, state, repository progress, counts, and errors |
| `indexing-service/daemon.lock` | Singleton ownership for the active daemon process |
| `code-rag.json` | User-level code-index configuration |
| `code-rag/<repo-id>/` | Repository manifests and sparse-vocabulary data |
| `code-rag/qdrant/` | Default managed Qdrant configuration and database; an explicit `qdrantDataDirectory` may place this root on another supported local filesystem |
| `indexing-service/bin/qdrant` | Managed Qdrant binary |
| `indexing-service/venv/` | Managed Python environment |
| `indexing-service/amd-phoenix-iron/` | Pinned MLIR-AIE source, compiled Qwen artifacts, and NPU1 JIT cache |
| `indexing-service/amd-ryzen-ai/` | Official Ryzen AI 1.8 driver bundle and installation record on STX/KRK hosts |
| `indexing-service/intel-openvino-npu/` | Intel NPU installation record on Intel NPU hosts |
| `indexing-service/vitisai-cache/` | Compiled AMD Vitis AI model cache |
| `indexing-service/openvino-cache/` | Compiled Intel OpenVINO model cache |
| `indexing-service/logs/` | Service stdout and stderr logs |
| `indexing-service/com.dst.p.code-index-tray.<hash>.plist` | macOS only: launchd definition of the menu-bar tray job, including the SHA-256 of the tray binary it runs |
| `indexing-tray.pid` | Single-instance lock and PID of the running tray |

Set `P_CODING_AGENT_DIR` to move the entire agent directory. The service installer records the selected absolute paths when it is installed, so rerun `./reinstall.sh` after changing that location. Moving or deleting the source checkout does not move the installed runtime.

## Configuration

Code-index settings are loaded in this order, with later sources overriding earlier ones:

1. built-in defaults;
2. `~/.p/agent/code-rag.json`;
3. `<repository>/.p/code-rag.json`;
4. explicit SDK options.

Important fields include:

```json
{
  "enabled": true,
  "autoRefresh": true,
  "allowStaleSearch": true,
  "qdrantUrl": "http://127.0.0.1:6333",
  "qdrantDataDirectory": "/Users/you/.p/agent/code-rag/qdrant",
  "qdrantStartupTimeoutMs": 300000,
  "embeddingServerUrl": "http://127.0.0.1:18742",
  "embeddingModel": "Qwen/Qwen3-Embedding-0.6B",
  "embeddingDevice": "auto",
  "embeddingDimensions": 1024,
  "torchBackend": "auto",
  "maxEmbeddingBatchSize": 64,
  "maxCpuThreads": 12,
  "maxSequenceLength": 2048,
  "searchTimeoutMs": 30000,
  "defaultLimit": 8,
  "maxLimit": 20,
  "maxFileBytes": 1048576,
  "maxSparseVocabularyTokens": 1000000,
  "preparationMaxWorkers": 32,
  "preparationWorkerMemoryBytes": 134217728,
  "preparationMemoryReserveBytes": 536870912
}
```

File-preparation controls are safety ceilings:

| Field | Behavior |
|---|---|
| `preparationMaxWorkers` | Maximum hashing/chunking workers, default 32; the planner can select fewer from CPU or memory limits |
| `preparationWorkerMemoryBytes` | Conservative memory budget per worker, default 128 MiB; large `maxFileBytes` settings automatically raise the effective estimate |
| `preparationMemoryReserveBytes` | RAM excluded from the worker budget, default 512 MiB |

The latest selected preparation plan is exposed in `RagStatus.preparation`, including worker count, effective available memory, reserve, in-flight memory ceiling, and whether worker startup fell back to in-process preparation. `maxSparseVocabularyTokens` is an additional hard ceiling; the active rebuild limit is the smaller of that value and a bound derived from currently available memory.

Embedding resource controls are safe caps rather than fixed utilization targets:

| Field | Behavior |
|---|---|
| `embeddingDevice` | Select `auto`, `cpu`, `cuda`, `rocm`, `mps`, `npu`, `apple-ane`, `apple-coreai`, `amd-phoenix-npu`, `amd-ryzenai-npu`, or `intel-openvino-npu`; explicit accelerator selections fail closed, `mps` is the Apple GPU, and Apple `npu` selects Core AI ANE on macOS 27+ or legacy CoreML EP on older Apple Silicon releases |
| `amdIronArtifactDirectory` | Managed Phoenix Qwen artifact manifests and model-validation identity |
| `amdIronCacheDirectory` | Managed content-addressed MLIR-AIE JIT cache |
| `amdIronSourceDirectory` | Revision-verified MLIR-AIE source used for the whole-array BF16 matrix design |
| `openvinoCacheDirectory` | Persistent Intel OpenVINO compiled-model cache directory |
| `vitisaiCacheDirectory` | Persistent AMD Vitis AI compiled-model cache directory |
| `vitisaiCacheKey` | AMD Vitis AI compiled-model cache key |
| `vitisaiConfigFile` | Optional Vitis AI provider configuration file for a custom validated deployment |
| `vitisaiLogLevel` | Vitis AI provider log level, default `error` |
| `maxCpuThreads` | Maximum PyTorch CPU threads; the planner can select fewer when RAM is constrained |
| `maxEmbeddingBatchSize` | Maximum embedding micro-batch, default 64; the planner and OOM backoff can select less |
| `maxSequenceLength` | Maximum model context, default 2048 tokens; longer contexts reduce the planned batch budget |
| `minSystemMemoryReserveBytes` | Minimum RAM left outside the model budget, default 1 GiB |
| `minAcceleratorMemoryReserveBytes` | Minimum VRAM left outside the model budget, default 512 MiB |
| `embeddingModelParameterCount` | Conservative parameter-count estimate for custom models whose name does not include a size such as `0.6B` |

Edit these fields in `~/.p/agent/code-rag.json` and rerun `./reinstall.sh`. The generated launchd or systemd service receives only the agent-directory and vendor runtime paths; indexing behavior always comes from the config file. An explicit `qdrantDataDirectory` is preserved by reinstall, so a verified local APFS destination is not silently replaced by the default path.

### Remote embeddings through llm-orchestrator

Dense embeddings can run on a GPU worker behind
[llm-orchestrator](https://github.com/destinationworks/llm-orchestrator) instead
of the local Python embedding server. The local server remains the fallback.
These settings are accepted only from the user's `~/.p/agent/code-rag.json`. A
repository's `.p/code-rag.json` cannot set them, so cloned code cannot send its
own source to a remote endpoint.

```json
{
  "remoteBackendsAllowed": true,
  "remoteEmbeddingUrl": "https://192.168.8.167:11450",
  "remoteEmbeddingModel": "mini-pc-2/qwen3-embedding-0.6b"
}
```

| Field | Behavior |
|---|---|
| `remoteEmbeddingUrl` | Orchestrator origin. HTTPS, or plain HTTP on loopback only; no path, query or credentials. Unset keeps embeddings local. |
| `remoteEmbeddingModel` | Canonical orchestrator model that serves `embeddingModel` |
| `remoteEmbeddingProvider` | Provider entry in `models.json` whose `apiKey` authenticates the requests, default `mini-pc-11450`. The key is re-read for every request, so credential rotation needs no restart. |
| `remoteEmbeddingModelsConfig` | Path of that `models.json`, default next to `code-rag.json` |
| `remoteEmbeddingCaFile` | PEM trust anchors for the orchestrator. The default is `ca.pem` next to `code-rag.json` if it exists, otherwise Node's trust store. launchd jobs do not inherit `NODE_EXTRA_CA_CERTS` from the login shell, so the file is read explicitly. |
| `remoteEmbeddingTimeoutMs` | Per-request deadline, default 120000 |
| `remoteEmbeddingCooldownMs` | How long to stay local after an outage, rejection or invalid response, default 300000 |
| `remoteEmbeddingBusyRetryMs` | Upper bound on the wait after a busy answer, default 60000. A shorter `Retry-After` is honoured. |

Requests carry `x-llm-orchestrator-switch-policy: if-idle`. The orchestrator
switches its GPU to the embedding model only when the worker is idle and its
current model has been unused long enough. Otherwise it answers `503` with
`Retry-After`, and p embeds that batch locally.

The response must name the configured model and contain one finite,
non-zero vector of `embeddingDimensions` per input; vectors are L2-normalised
client-side. Any other answer is treated as an outage. Caller cancellation is
never treated as an outage.

While the remote backend is healthy, the indexing daemon does not start the
local embedding server at all. The fallback starts it on first use. The daemon
reads these settings when it starts, so restart the indexing service after
changing them, for example with `./reinstall.sh`.

Vector compatibility: the compatibility group is model, dimensions, pooling and
normalisation; the device is not part of it. Existing collections stay valid
when both backends serve the same model with the same truncation. For Qwen3-Embedding-0.6B
served by llama.cpp (F16) with the orchestrator's Hugging Face style
512-token truncation, 512 real chunks had cosine similarity of at least 0.9993
to the vectors stored by the Apple MPS backend (median 0.9998), so no reindex
is needed. A different model, dimension or pooling needs a new index.

Remote Qdrant or embedding URLs are rejected unless `remoteBackendsAllowed` is explicitly enabled. Managed local Qdrant accepts plain HTTP on `127.0.0.1` (or canonicalized `localhost`), defaults a missing port to `6333`, and owns only that local process and storage. HTTPS loopback, IPv6 loopback, and remote endpoints are connected as externally managed services and are never spawned, stopped, or orphan-cleaned by p. Qdrant URLs with credentials, wildcard hosts, paths, queries, fragments, or non-HTTP(S) schemes are rejected.

## Python dependency security

`packages/code-index/requirements.txt` pins the managed Python environment. The `pip audit` workflow runs a hash-pinned `pip-audit` against it on Linux x86_64 and Apple Silicon macOS whenever the file changes and once a day, and fails on any advisory not listed with its reason in `.github/pip-audit/accepted-advisories.txt`. Current exceptions:

- **transformers 4.57.6.** Its advisories are fixed only in transformers 5.x, but `optimum-onnx` 0.1.0, the latest release, requires transformers older than 4.58 and fails to import under 5.x. It provides the ONNX Runtime model loader for the macOS CoreML and Ryzen AI embedding paths, so transformers stays on 4.x until those paths no longer use it. The embedding server does not run the affected training, conversion, LightGlue or text-generation code. The two remaining advisories need a malicious model repository, so set `embeddingModel` only to repositories you trust.
- **Intel macOS.** PyTorch publishes no x86_64 macOS wheel after 2.2.2, which carries critical advisories such as CVE-2025-32434 and cannot use NumPy 2. ONNX Runtime 1.28.0 publishes no x86_64 macOS wheel at all, so the pinned set does not install on Intel Macs, and the audit cannot resolve it there.

## Troubleshooting

Start with `/index`. If the background service is not running or reports an error:

1. rerun `./reinstall.sh` from a clean committed checkout, or from `~/.p/install/current` to reinstall that exact version;
2. inspect `~/.p/agent/indexing-service/logs/service-error.log`;
3. confirm the configured Python version is supported;
4. check available disk space for the model cache and Qdrant database;
5. use exact search and file reads while the index is initializing or unavailable.

If a first centralized reinstall fails after relinking, check where `p` and the service actually point before retrying; `current` only records successful installs and may not exist yet. If a later candidate fails and automatic restoration also fails, run `bash ~/.p/install/current/reinstall.sh` to restore the last verified runtime, then inspect the CLI and service paths. Do not move `current` by hand.

The embedding endpoint exposes its decision directly:

```bash
curl -s http://127.0.0.1:18742/health
```

Inspect `requestedBackend`, `selectedBackend`, `executionDevice`, `executionProvider`, `fallbackOccurred`, `performance.vectorsPerSecond`, `resource_plan.backend`, the RAM/VRAM byte counts under `memory`, and the vendor availability fields under `runtime`. On an AMD GPU machine, a null `torch_hip_version` means a CPU/non-ROCm PyTorch build is installed; rerun `./reinstall.sh` after confirming `/dev/kfd` exists, or set `"torchBackend": "rocm"` in `code-rag.json`. An explicitly selected accelerator must never report CPU; inspect the service error log and rerun the installer if it does not start.

Reinstalling is idempotent, migrates the former `com.dst.p.code-index-embedding` service to the current combined indexing service, removes validated stale daemon and local-backend processes from older installations, and fails if the real semantic-search smoke test cannot index and retrieve a temporary source file.

Install and reinstall serialize staging, configuration, service changes, and any failed-candidate restoration using a private `~/.p/agent/indexing-reinstall.lock`. They preserve an explicit `qdrantDataDirectory`. An unchanged service is reused only when a one-shot decision still matches the reinstall owner, indexing runtime hash, and effective configuration fingerprint; a changed or missing decision fails closed instead of silently reusing stale state.

Normal exit releases the lock. If an interrupted process leaves a stale lock, the next attempt reports its exact path and recorded owner. Confirm that no install or reinstall is running and that the recorded owner is gone before removing only that lock file, then rerun `./reinstall.sh`. Do not clear a live owner's lock or reuse decision; PID reuse can conservatively require additional process-identity checks.

The current UI exposes status, progress, queue promotion, enable, disable, and footer-visibility controls. Dedicated manual refresh/rebuild and index-data deletion commands are not yet exposed; the watcher and periodic reconciliation perform normal refreshes automatically.

### Persisted storage recovery and collection cleanup

Measure allocated disk space separately from file lengths and active collection reachability. A Qdrant storage directory includes WAL, reserved storage pages, metadata, and obsolete generations; its total size is not the size of the current repository index. Filesystem allocation units and macOS AppleDouble sidecars can add substantial overhead. Qdrant requires a POSIX-compatible persistent filesystem; see its [storage requirements](https://qdrant.tech/documentation/installation/).

Startup GC cannot repair a database that has not become ready. A malformed or retired-format manifest can separately block every GC pass because the collector cannot safely establish collection reachability. Do not weaken this guard or fabricate a missing collection name. A missing repository path makes a generation disposable only through the live-repository rule above, never for a manifest the collector cannot read.

For supervised recovery, first stop and identity-check all writers, resolve the actual storage location, and inventory every manifest, rebuild checkpoint, refresh lock, collection, alias, and cluster membership. A legacy manifest may be retired only after proving that its old identity is no longer registered or consumed and that the current repository identity and manifest are valid. The current identity includes both the canonical repository path and Git remote. Preserve the retired bytes and verify the unchanged GC planner against the remaining references before touching collection directories.

When API cleanup is unavailable, a specifically reviewed single-node recovery may quarantine exact unreferenced managed generations older than 24 hours using same-device directory renames. Preserve current references, recent generations, unknown collection names, global peer state, and aliases. Quarantine must be outside Qdrant's storage, snapshot, and temporary directories; startup can delete its own temporary paths. Reject changing reference hashes, active writers, symlinks, destination collisions, and unexpected inventory changes. Record every original/destination path and a tested rollback before applying the operation. This is an operator recovery procedure, not an automatic filesystem-deletion policy.

Quarantine is reversible but does not free disk space. Run the recovery probe with Qdrant alone, without the indexing daemon or automatic GC, and verify the retained inventory and real queries before deciding whether to archive or delete quarantined data. Normal Qdrant startup can replay WAL, optimize, or upgrade retained storage, so reversing directory renames is not a byte-for-byte rollback of startup; that requires a verified backup. Neither a successful empty-store probe nor successful sparse retrieval proves full hybrid-search or background-indexer health.

Rollback is another storage mutation: if a writer appears, freeze and record the incomplete transaction instead of immediately reversing renames. Re-prove writer exclusion and directory identities before each rollback move. An append-only journal alone is not a crash-durability guarantee. If a specific unfinished generation causes a reproducible startup panic, distinguish reversible incident isolation from age-based GC: preserve that generation intact, prove it is not referenced by a manifest/checkpoint, and retain the current predecessor. Do not weaken the automatic 24-hour grace period to handle an individual incident.

Verify recovery archives by decompressing and comparing hashes, and rehearse actual extraction before reclaiming raw data. On macOS, bsdtar may interpret `._*` entries as AppleDouble metadata instead of restoring their literal bytes. Even `--options '!mac-ext' --no-xattrs --no-mac-metadata` with `COPYFILE_DISABLE=1` did not preserve every real sidecar: the disk writer can convert and remove a genuine AppleDouble entry when its companion already exists. An ASCII `._*` fixture or different archive ordering can miss that behavior. Use a byte-preserving extraction path or retain a raw-byte sidecar supplement restored through direct writes; verify the complete restored union and bind every required archive digest before cleanup. Keep the restoration helper with the private backup bundle, and preserve originals until verification succeeds.

Bind the restore receipt to the exact archive bytes and every original/restored file hash. Before pruning raw quarantine directories, recheck that archive, the exact audited directory inventory, current references, refresh locks, and writer exclusion. Recheck authority and path identities before each removal; if state changes mid-operation, preserve remaining originals and the archive. Keep incident quarantine separate from verified obsolete-generation cleanup.

Even an empty current collection can retain substantial storage: segment/page allocation, WAL, and filesystem metadata create a per-collection floor. Measure segment counts and category-level allocation before tuning defaults; do not delete a referenced collection merely because its point count is small. Any new storage policy needs restart, update/delete, retrieval, and allocation regressions before migration.

### Moving managed Qdrant to another disk

`qdrantDataDirectory` in the user-level `code-rag.json` can move the managed Qdrant root independently of repository manifests and sparse vocabularies. Resolve symlinks first and verify that the actual destination device uses a supported filesystem. On macOS, an ordinary directory is not a `diskutil info` volume argument: inspect its containing mount and prove the directory has the same device identity.

For an ordered before/after comparison, run Qdrant alone on the original store first, record readiness and fixed-query results, and require a clean owned shutdown before copying. Keep the indexing daemon, GC and all other potential writers stopped. Defer even separate CLI metadata checks until the copy completes; conservative writer guards can intentionally interrupt the operation when another p process appears.

Copy the complete Qdrant root, including aliases, peer state, key/configuration, literal sidecars and empty directories, to a new destination without overwriting the original. Verify every file hash and the complete namespace. Recheck source and destination identities after hashing; a file changed after its individual hash or an empty directory added later must invalidate the proof. Keep incomplete copies unactivated when any guard fails.

Change only the copied configuration's storage path, run the same binary and queries there, and retain the original timing receipts. Qdrant startup can replay WAL or optimize the original store before copying, and copying warms caches: one ordered comparison is practical evidence, not an isolated or statistically controlled filesystem benchmark. Collection metadata point counts are approximate; use exact count queries if an exact logical count audit is required.

Top-k identity comparisons must handle equal-score boundary groups explicitly. Require identical above-cutoff ID/score sets and retrieve enough additional results to cross the tie boundary. Every original candidate must remain present at its exact score. An incomplete tie group is inconclusive, not a pass. Preserve the strict-comparison failure and bind any tie-equivalence adjudication to the original receipts, query inputs and copy proof.

Activate only after rechecking the prepared destination's current directory/device identity, configuration hash and canonical storage path. Preserve the previous settings bytes privately and switch the user setting atomically. Check effective settings for accessible repository roots and the daemon because repository configuration overrides user configuration. Then run a real temporary index/retrieval smoke and resume the background service. Retain the external original and recovery archives; once indexing resumes, that original is a historical checkpoint, so rollback requires fresh writer exclusion and reconciliation of later changes, not merely restoring the old setting.
