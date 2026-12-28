import type { AfterToolCallContext } from "@dst0/p-agent-core";
import { captureWorkspaceFingerprint } from "../../workspace-fingerprint.ts";
import type { TaskVerificationController } from "../taskverificationcontroller.ts";
import { argsRecord, isRecord, shellCommand } from "../tool-classification.ts";
import { runtimeWorkspaceExclusions } from "./source-mutation-tracking.ts";
import {
  captureSourceWorkspaceSnapshot,
  changedSourcePaths,
  type SourceWorkspaceSnapshot,
} from "./source-workspace-snapshot.ts";
import {
  captureTestWorkspaceSnapshot,
  changedTestPaths,
  type TestWorkspaceSnapshot,
} from "./test-workspace-snapshot.ts";

export interface TrackedProcessSnapshotHolder {
  sessionId: string;
  hadFingerprint: boolean;
  fingerprint?: string;
  sourceSnapshot?: SourceWorkspaceSnapshot;
  testSnapshot?: TestWorkspaceSnapshot;
}

const nativeYieldedShellSnapshots = new WeakMap<AfterToolCallContext, { sessionId: string; command: string }>();

export function processSessionId(args: unknown): string | undefined {
  const argSessionId = argsRecord(args).session_id;
  return typeof argSessionId === "string" && argSessionId.length > 0 ? argSessionId : undefined;
}

export function captureNativeYieldedShell(
  nativeContext: AfterToolCallContext,
  originalContext: AfterToolCallContext,
): void {
  const yielded = readYieldedShellDetails(originalContext);
  if (yielded) nativeYieldedShellSnapshots.set(nativeContext, yielded);
}

export function yieldedShellInfo(context: AfterToolCallContext): { sessionId: string; command: string } | undefined {
  return nativeYieldedShellSnapshots.get(context) ?? readYieldedShellDetails(context);
}

function readYieldedShellDetails(context: AfterToolCallContext): { sessionId: string; command: string } | undefined {
  const details = context.result.details;
  if (!isRecord(details) || details.status !== "running") return undefined;
  const sessionId = typeof details.sessionId === "string" ? details.sessionId.trim() : "";
  if (sessionId.length === 0) return undefined;
  const command = shellCommand(context.args);
  return command ? { sessionId, command } : undefined;
}

export function isTrackedProcessStillRunning(
  context: AfterToolCallContext,
  sessionId: string,
  nativeIsError: boolean,
): boolean {
  if (nativeIsError) return false;
  const lastText = lastTextContent(context.result.content).trimEnd();
  const statusLine = `Process is still running (session ${sessionId}).`;
  return lastText === statusLine || lastText.endsWith(`\n${statusLine}`);
}

export function isUnknownProcessSessionError(
  context: AfterToolCallContext,
  sessionId: string,
  nativeIsError: boolean,
): boolean {
  if (!nativeIsError) return false;
  return lastTextContent(context.result.content).trim() === `Unknown process session: ${sessionId}`;
}

export interface SyncTrackedProcessSnapshotsInput {
  sessions: readonly TrackedProcessSnapshotHolder[];
  sourceBefore?: SourceWorkspaceSnapshot;
  sourceAfter?: SourceWorkspaceSnapshot;
  testBefore?: TestWorkspaceSnapshot;
  testWorkspaceMutated: boolean;
  hasDirectPathHint: boolean;
  excludeSessionId?: string;
}

export async function syncTrackedProcessSnapshots(
  self: TaskVerificationController,
  input: SyncTrackedProcessSnapshotsInput,
): Promise<void> {
  const { sessions, sourceBefore, sourceAfter, testBefore, testWorkspaceMutated, hasDirectPathHint, excludeSessionId } =
    input;
  const targets = sessions.filter((session) => session.sessionId !== excludeSessionId);
  if (targets.length === 0) return;
  const cwd = self.sessionManager.getCwd();
  const sessionFile = self.sessionManager.getSessionFile();
  const changedPaths = sourceBefore && sourceAfter ? changedSourcePaths(sourceBefore, sourceAfter) : [];
  const needsTestSync = testWorkspaceMutated || (testBefore !== undefined && changedPaths.length > 0);
  const needsCanonicalSource = hasDirectPathHint && sourceAfter?.gitRepository === true && changedPaths.length > 0;
  const sourceOutputPaths = (self.state.criticalProofSourceOutputs ?? []).map((output) => output.sourcePath);
  const [afterTestSnapshot, nextFingerprint, canonicalSourceAfter] = await Promise.all([
    needsTestSync ? captureTestWorkspaceSnapshot(cwd) : Promise.resolve(undefined),
    targets.some((session) => session.hadFingerprint)
      ? captureWorkspaceFingerprint(cwd, sessionFile ? [sessionFile] : [])
      : Promise.resolve(undefined),
    needsCanonicalSource
      ? captureSourceWorkspaceSnapshot(cwd, sourceOutputPaths, runtimeWorkspaceExclusions(self))
      : Promise.resolve(sourceAfter),
  ]);
  const changedTests = testBefore && afterTestSnapshot ? changedTestPaths(testBefore, afterTestSnapshot) : changedPaths;
  for (const session of targets) {
    if (session.hadFingerprint) session.fingerprint = nextFingerprint;
    syncSnapshotPaths(session.sourceSnapshot, canonicalSourceAfter, changedPaths);
    syncSnapshotPaths(session.testSnapshot, afterTestSnapshot, changedTests);
  }
}

function syncSnapshotPaths(
  target: Map<string, string> | undefined,
  source: Map<string, string> | undefined,
  changedPaths: readonly string[],
): void {
  if (!target || !source) return;
  for (const filePath of changedPaths) {
    const nextState = source.get(filePath);
    if (nextState !== undefined) target.set(filePath, nextState);
    else target.delete(filePath);
  }
}

function lastTextContent(content: AfterToolCallContext["result"]["content"]): string {
  for (let index = content.length - 1; index >= 0; index--) {
    const part = content[index];
    if (part?.type === "text") return part.text;
  }
  return "";
}

export function isProcessTestLikeMutation(
  prepared: { kind: string; tracked?: { isTestInvocation: boolean } } | undefined,
  effectKind: string,
  capturedSourceSnapshot: boolean,
): boolean {
  return prepared?.kind === "tracked_process"
    ? prepared.tracked!.isTestInvocation
    : effectKind === "read" && capturedSourceSnapshot;
}

export function processMutationSourceContext(
  context: AfterToolCallContext,
  prepared: { kind: string; tracked?: { toolName: string; bashArgs: unknown } } | undefined,
): AfterToolCallContext {
  if (prepared?.kind !== "tracked_process") return context;
  return {
    ...context,
    toolCall: { ...context.toolCall, name: prepared.tracked!.toolName },
    args: prepared.tracked!.bashArgs,
  };
}

export function resolveProcessEvidenceSource(
  self: TaskVerificationController,
  context: AfterToolCallContext,
  descriptor: string,
  processEvidence: { toolName: string; descriptor: string; bashArgs: unknown; mutationRevision: number } | undefined,
): { toolName: string; descriptor: string; mutationRevision: number; runtimeAssertionContext: AfterToolCallContext } {
  if (!processEvidence) {
    return {
      toolName: context.toolCall.name,
      descriptor,
      mutationRevision: self.state.mutationRevision,
      runtimeAssertionContext: context,
    };
  }
  return {
    toolName: processEvidence.toolName,
    descriptor: processEvidence.descriptor,
    mutationRevision: processEvidence.mutationRevision,
    runtimeAssertionContext: {
      ...context,
      toolCall: { ...context.toolCall, name: processEvidence.toolName },
      args: processEvidence.bashArgs,
    },
  };
}
