import { afterEach, describe, expect, it } from "vitest";
import { createProjectInstructionController } from "../src/core/project-instructions/index.ts";
import type { ProjectInstructionCompiler } from "../src/core/project-instructions/types.ts";
import {
  cleanupProjectInstructionModeWorkspaces,
  createProjectInstructionModeWorkspace,
} from "./project-instruction-delivery-fixture.ts";
import { deferred } from "./suite/model-switch-fixture.ts";

interface ControllerFixtureOptions {
  /** Runs inside the compiler before it answers, with the identity the compile was resolved for. */
  onCompile?: (identity: string, signal: AbortSignal | undefined) => Promise<void> | void;
  /** Throw from source collection once, after the compiler identity has been resolved. */
  failNextSourceRead?: () => boolean;
}

function createControllerFixture(options: ControllerFixtureOptions = {}) {
  const workspace = createProjectInstructionModeWorkspace();
  let identity = "model-a";
  let inFlight = 0;
  let maxInFlight = 0;
  /** The fixture's current identity each time the compiler actually ran (cache misses only). */
  const compiledIdentities: string[] = [];
  const identityResolutions: string[] = [];
  const selectedIdentities: Array<string | undefined> = [];
  const compiler: ProjectInstructionCompiler = async (request, compileOptions) => {
    const compiledFor = identity;
    compiledIdentities.push(compiledFor);
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    try {
      await options.onCompile?.(compiledFor, compileOptions?.signal);
      return await workspace.compiler(request, compileOptions);
    } finally {
      inFlight -= 1;
    }
  };
  const controller = createProjectInstructionController({
    cwd: workspace.root,
    getContextFiles: () => {
      if (options.failNextSourceRead?.()) throw new Error("source read failed");
      return workspace.resourceLoader.getAgentsFiles().agentsFiles;
    },
    getSkills: () => workspace.resourceLoader.getSkills().skills,
    getCompilerIdentity: () => {
      identityResolutions.push(identity);
      return identity;
    },
    onCompilerIdentitySelected: (selected) => void selectedIdentities.push(selected),
    compiler,
  });
  return {
    controller,
    compiledIdentities,
    identityResolutions,
    selectedIdentities,
    getMaxInFlight: () => maxInFlight,
    setIdentity: (next: string) => {
      identity = next;
    },
  };
}

describe("project instruction controller refresh serialization", () => {
  afterEach(() => cleanupProjectInstructionModeWorkspaces());

  it("runs one compile at a time and lets the newest queued refresh win", async () => {
    const compileStarted = deferred();
    const releaseFirstCompile = deferred();
    const fixture = createControllerFixture({
      onCompile: async (identity) => {
        if (identity !== "model-a") return;
        compileStarted.resolve();
        await releaseFirstCompile.promise;
      },
    });

    const first = fixture.controller.refresh();
    await compileStarted.promise;
    const abortController = new AbortController();
    fixture.setIdentity("model-b");
    const abortedWhileQueued = fixture.controller.refresh({ signal: abortController.signal });
    fixture.setIdentity("model-c");
    const third = fixture.controller.refresh();

    abortController.abort(new Error("caller cancelled while queued"));
    await expect(abortedWhileQueued).rejects.toThrow("caller cancelled while queued");

    releaseFirstCompile.resolve();
    const [firstResult, thirdResult] = await Promise.all([first, third]);
    expect(fixture.getMaxInFlight()).toBe(1);
    expect(fixture.compiledIdentities).toEqual(["model-a", "model-c"]);
    expect(fixture.identityResolutions).toEqual(["model-a", "model-c"]);
    expect(firstResult.manifest.inputHash).not.toBe(thirdResult.manifest.inputHash);
    expect(fixture.controller.state.current).toBe(thirdResult);
  });

  it("rejects a refresh whose signal was aborted before the call, without queueing or compiling", async () => {
    const compileStarted = deferred();
    const releaseCompile = deferred();
    const fixture = createControllerFixture({
      onCompile: async () => {
        compileStarted.resolve();
        await releaseCompile.promise;
      },
    });
    const inFlight = fixture.controller.refresh();
    await compileStarted.promise;

    const preAborted = new AbortController();
    preAborted.abort("caller gave up first");
    await expect(fixture.controller.refresh({ signal: preAborted.signal })).rejects.toThrow("caller gave up first");

    fixture.setIdentity("model-b");
    const queued = fixture.controller.refresh();
    releaseCompile.resolve();
    await Promise.all([inFlight, queued]);
    expect(fixture.compiledIdentities).toEqual(["model-a", "model-b"]);
    expect(fixture.identityResolutions).toEqual(["model-a", "model-b"]);
    expect(fixture.getMaxInFlight()).toBe(1);
  });

  it("rejects a refresh aborted synchronously after the call, before it takes its turn on an idle controller", async () => {
    const fixture = createControllerFixture();
    const abortController = new AbortController();
    const refresh = fixture.controller.refresh({ signal: abortController.signal });
    abortController.abort("");

    await expect(refresh).rejects.toThrow("Project instruction refresh aborted");
    expect(fixture.identityResolutions).toEqual([]);
    expect(fixture.compiledIdentities).toEqual([]);
    expect(fixture.controller.state.current).toBeUndefined();

    const next = await fixture.controller.refresh();
    expect(next.manifest.mode).toBe("compiled");
    expect(fixture.compiledIdentities).toEqual(["model-a"]);
  });

  it("leaves an abort after the refresh took its turn to the compile, which settles as a fallback", async () => {
    const abortController = new AbortController();
    let compileSawAbort: boolean | undefined;
    const fixture = createControllerFixture({
      onCompile: async (identity, signal) => {
        if (identity !== "model-a") return;
        abortController.abort(new Error("cancelled during compile"));
        // Recorded, not asserted: a throw here would only turn into a compile failure.
        compileSawAbort = signal?.aborted;
      },
    });

    const aborted = await fixture.controller.refresh({ signal: abortController.signal });
    expect(compileSawAbort).toBe(true);
    expect(aborted.manifest.mode).toBe("fallback");
    expect(fixture.controller.state.current).toBe(aborted);

    fixture.setIdentity("model-b");
    const recovered = await fixture.controller.refresh();
    expect(recovered.manifest.mode).toBe("compiled");
    expect(fixture.compiledIdentities).toEqual(["model-a", "model-b"]);
  });

  it("preserves the identity that produced the current state, not the last one resolved", async () => {
    let failSourceRead = false;
    const fixture = createControllerFixture({
      failNextSourceRead: () => {
        const fail = failSourceRead;
        failSourceRead = false;
        return fail;
      },
    });

    // Nothing compiled yet: a preserving refresh has no identity to keep and resolves the current one.
    const first = await fixture.controller.refresh({ preserveCompilerIdentity: true });
    expect(fixture.identityResolutions).toEqual(["model-a"]);
    expect(fixture.compiledIdentities).toEqual(["model-a"]);

    // A refresh that fails after resolving "model-b" leaves model-a's instructions, and their identity, in use.
    fixture.setIdentity("model-b");
    failSourceRead = true;
    await expect(fixture.controller.refresh()).rejects.toThrow("source read failed");
    const afterFailure = await fixture.controller.refresh({ preserveCompilerIdentity: true });
    expect(afterFailure.manifest.inputHash).toBe(first.manifest.inputHash);
    expect(fixture.compiledIdentities).toEqual(["model-a"]);

    // A caller that rolls back to an earlier result (as a failed model switch does) restores its identity too.
    const second = await fixture.controller.refresh();
    expect(second.manifest.inputHash).not.toBe(first.manifest.inputHash);
    fixture.controller.state.current = first;
    fixture.setIdentity("model-c");
    const afterRollback = await fixture.controller.refresh({ preserveCompilerIdentity: true });
    expect(afterRollback.manifest.inputHash).toBe(first.manifest.inputHash);

    expect(fixture.identityResolutions).toEqual(["model-a", "model-b", "model-b"]);
    expect(fixture.selectedIdentities).toEqual(["model-a", "model-b", "model-a", "model-b", "model-a"]);
    expect(fixture.compiledIdentities).toEqual(["model-a", "model-b"]);
  });
});
