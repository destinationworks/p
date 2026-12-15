import type { AfterToolCallContext } from "@dst0/p-agent-core";
import { captureWorkspaceFingerprint } from "../../workspace-fingerprint.ts";
import type { TaskVerificationController } from "../taskverificationcontroller.ts";
import { argsRecord, shellCommand } from "../tool-classification.ts";
import { changedSourcePaths, type SourceWorkspaceSnapshot } from "./source-workspace-snapshot.ts";
import {
  captureTestWorkspaceSnapshot,
  changedTestPaths,
  type TestWorkspaceSnapshot,
} from "./test-workspace-snapshot.ts";

const BASH_YIELD_STATUS_PATTERN =
  /(?:^|\n)Command is still running \(session ([^)\s]+)\)\. Use process action=wait to wake on output\/completion, poll to inspect, or kill to interrupt\.$/u;

export interface TrackedProcessSnapshotHolder {
  sessionId: string;
  hadFingerprint: boolean;
  fingerprint?: string;
  sourceSnapshot?: SourceWorkspaceSnapshot;
  testSnapshot?: TestWorkspaceSnapshot;
}

export function processSessionId(args: unknown): string | undefined {
  const argSessionId = argsRecord(args).session_id;
  return typeof argSessionId === "string" && argSessionId.length > 0 ? argSessionId : undefined;
}

export function yieldedShellInfo(context: AfterToolCallContext): { sessionId: string; command: string } | undefined {
  const match = BASH_YIELD_STATUS_PATTERN.exec(lastTextContent(context.result.content).trimEnd());
  if (!match?.[1]) return undefined;
  const command = shellCommand(context.args);
  return command ? { sessionId: match[1], command } : undefined;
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

export async function syncTrackedProcessSnapshots(
  cwd: string,
  sessionFile: string | undefined,
  sessions: readonly TrackedProcessSnapshotHolder[],
  sourceBefore: SourceWorkspaceSnapshot | undefined,
  sourceAfter: SourceWorkspaceSnapshot | undefined,
  testBefore: TestWorkspaceSnapshot | undefined,
  testWorkspaceMutated: boolean,
  excludeSessionId?: string,
): Promise<void> {
  const targets = sessions.filter((session) => session.sessionId !== excludeSessionId);
  if (targets.length === 0) return;
  const changedPaths = sourceBefore && sourceAfter ? changedSourcePaths(sourceBefore, sourceAfter) : [];
  const needsTestSync = testWorkspaceMutated || (testBefore !== undefined && changedPaths.length > 0);
  const [afterTestSnapshot, nextFingerprint] = await Promise.all([
    needsTestSync ? captureTestWorkspaceSnapshot(cwd) : Promise.resolve(undefined),
    targets.some((session) => session.hadFingerprint)
      ? captureWorkspaceFingerprint(cwd, sessionFile ? [sessionFile] : [])
      : Promise.resolve(undefined),
  ]);
  const changedTests = testBefore && afterTestSnapshot ? changedTestPaths(testBefore, afterTestSnapshot) : changedPaths;
  for (const session of targets) {
    if (session.hadFingerprint) session.fingerprint = nextFingerprint;
    syncSnapshotPaths(session.sourceSnapshot, sourceAfter, changedPaths);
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
