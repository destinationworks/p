import type { AfterToolCallContext, BeforeToolCallResult } from "@dst0/p-agent-core";
import { isProcessObservationArgs } from "../../tools/tool-effects.ts";
import { captureWorkspaceFingerprint } from "../../workspace-fingerprint.ts";
import type { TaskVerificationResolvedToolEffect } from "../external-effect-state.ts";
import type { TaskVerificationController } from "../taskverificationcontroller.ts";
import { argsRecord, isShellTool } from "../tool-classification.ts";
import type { VerificationResult } from "../types.ts";
import {
  isTrackedProcessStillRunning,
  isUnknownProcessSessionError,
  processSessionId,
  syncTrackedProcessSnapshots,
  yieldedShellInfo,
} from "./process-session-snapshots.ts";
import type { SourceWorkspaceSnapshot } from "./source-workspace-snapshot.ts";
import { focusedTestInvocation } from "./test-command-invocation.ts";
import { captureTestWorkspaceSnapshot, type TestWorkspaceSnapshot } from "./test-workspace-snapshot.ts";

interface TestVerificationStart {
  mutationAttemptRevision: number;
  mutationRevision: number;
  unverifiedTestPaths: string[];
}

export interface YieldedProcessSession {
  sessionId: string;
  bashToolCallId: string;
  toolName: string;
  command: string;
  bashArgs: unknown;
  isTestInvocation: boolean;
  hadMutation: boolean;
  startedMutationRevision: number;
  started?: TestVerificationStart;
  hadFingerprint: boolean;
  fingerprint?: string;
  hadTestSnapshot: boolean;
  testSnapshot?: TestWorkspaceSnapshot;
  hadSourceSnapshot: boolean;
  sourceSnapshot?: SourceWorkspaceSnapshot;
  testMutationReservation?: string[];
}

export type PreparedProcessContext =
  | { kind: "yielded_shell"; capture: YieldedProcessSession }
  | {
      kind: "tracked_process";
      tracked: YieldedProcessSession;
      stillRunning: boolean;
      isObservation: boolean;
      unknownSession: boolean;
    };

export interface SettledProcessEvidenceTarget {
  toolName: string;
  descriptor: string;
  bashArgs: unknown;
  mutationRevision: number;
  started?: TestVerificationStart;
}

interface ProcessSettlementInput {
  workspaceMutation: boolean;
  detectedMutation: boolean;
  testWorkspaceMutated: boolean;
  sourceBefore?: SourceWorkspaceSnapshot;
  sourceAfter?: SourceWorkspaceSnapshot;
  testBefore?: TestWorkspaceSnapshot;
  afterFingerprint?: string;
  hasDirectPathHint: boolean;
  toolCallId: string;
}

export const MAX_TRACKED_YIELDED_PROCESSES = 64;

const yieldedProcessSessions = new WeakMap<TaskVerificationController, Map<string, YieldedProcessSession>>();

function sessionMap(self: TaskVerificationController): Map<string, YieldedProcessSession> {
  let sessions = yieldedProcessSessions.get(self);
  if (!sessions) {
    sessions = new Map();
    yieldedProcessSessions.set(self, sessions);
  }
  return sessions;
}

function activeSessionIds(self: TaskVerificationController): string[] {
  const sessions = yieldedProcessSessions.get(self);
  return sessions ? [...sessions.keys()] : [];
}

export function activeYieldedProcessesRejection(self: TaskVerificationController): VerificationResult | undefined {
  const active = activeSessionIds(self);
  if (active.length === 0) return undefined;
  return self.rejected(
    `ready_to_finish is blocked while yielded background bash process(es) remain unsettled: ${active.join(", ")}. Wait for or kill them with the process tool first.`,
  );
}

export function activeYieldedProcessesGate(
  self: TaskVerificationController,
  action: string,
): BeforeToolCallResult | undefined {
  const active = activeSessionIds(self);
  if (active.length === 0) return undefined;
  return self.blocked(
    `Cannot ${action}: yielded background bash process(es) remain unsettled: ${active.join(", ")}. Wait for or kill them with the process tool first.`,
  );
}

export function clearTrackedYieldedProcesses(self: TaskVerificationController): void {
  yieldedProcessSessions.delete(self);
}

export function isTrackedProcessKill(
  self: TaskVerificationController,
  context: { toolCall: { name: string }; args: unknown },
  effect: TaskVerificationResolvedToolEffect,
): boolean {
  if (effect.source !== "builtin" || context.toolCall.name !== "process") return false;
  if (argsRecord(context.args).action !== "kill") return false;
  const sessionId = processSessionId(context.args);
  return Boolean(sessionId && yieldedProcessSessions.get(self)?.has(sessionId));
}

export function yieldedProcessLimitGate(self: TaskVerificationController): BeforeToolCallResult | undefined {
  const count = yieldedProcessSessions.get(self)?.size ?? 0;
  if (count < MAX_TRACKED_YIELDED_PROCESSES) return undefined;
  return self.blocked(
    `Cannot run shell command: too many unsettled yielded background bash processes (${count}). Wait for or kill existing sessions with the process tool first.`,
  );
}

export function prepareProcessAfterToolCall(
  self: TaskVerificationController,
  context: AfterToolCallContext,
  effect: TaskVerificationResolvedToolEffect,
  nativeIsError: boolean,
): PreparedProcessContext | undefined {
  if (effect.source !== "builtin") return undefined;
  if (isShellTool(context.toolCall.name) && !nativeIsError) {
    const yielded = yieldedShellInfo(context);
    if (!yielded) return undefined;
    const started = self.testVerificationStarts.get(context.toolCall.id);
    return {
      kind: "yielded_shell",
      capture: {
        sessionId: yielded.sessionId,
        bashToolCallId: context.toolCall.id,
        toolName: context.toolCall.name,
        command: yielded.command,
        bashArgs: context.args,
        isTestInvocation: focusedTestInvocation(yielded.command) !== undefined,
        hadMutation: false,
        startedMutationRevision: started?.mutationRevision ?? self.state.mutationRevision,
        started,
        hadFingerprint: self.bashFingerprints.has(context.toolCall.id),
        fingerprint: self.bashFingerprints.get(context.toolCall.id),
        hadTestSnapshot: self.workspaceTestSnapshots.has(context.toolCall.id),
        testSnapshot: self.workspaceTestSnapshots.get(context.toolCall.id),
        hadSourceSnapshot: self.workspaceSourceSnapshots.has(context.toolCall.id),
        sourceSnapshot: self.workspaceSourceSnapshots.get(context.toolCall.id),
        testMutationReservation: self.testMutationReservations.get(context.toolCall.id),
      },
    };
  }
  if (context.toolCall.name !== "process") return undefined;
  const sessionId = processSessionId(context.args);
  const tracked = sessionId ? yieldedProcessSessions.get(self)?.get(sessionId) : undefined;
  if (!tracked) return undefined;
  if (tracked.hadSourceSnapshot) self.workspaceSourceSnapshots.set(context.toolCall.id, tracked.sourceSnapshot);
  if (tracked.hadTestSnapshot) self.workspaceTestSnapshots.set(context.toolCall.id, tracked.testSnapshot);
  if (tracked.testMutationReservation) {
    self.testMutationReservations.set(context.toolCall.id, tracked.testMutationReservation);
  }
  return {
    kind: "tracked_process",
    tracked,
    stillRunning: isTrackedProcessStillRunning(context, tracked.sessionId, nativeIsError),
    isObservation: isProcessObservationArgs(context.args),
    unknownSession: isUnknownProcessSessionError(context, tracked.sessionId, nativeIsError),
  };
}

export async function detectTrackedProcessFingerprintMutation(
  self: TaskVerificationController,
  prepared: PreparedProcessContext | undefined,
): Promise<{ mutated: boolean; afterFingerprint?: string }> {
  if (prepared?.kind !== "tracked_process") return { mutated: false };
  const { tracked } = prepared;
  if (!tracked.hadFingerprint || tracked.fingerprint === undefined) return { mutated: false };
  const sessionFile = self.sessionManager.getSessionFile();
  const afterFingerprint = await captureWorkspaceFingerprint(
    self.sessionManager.getCwd(),
    sessionFile ? [sessionFile] : [],
  );
  if (afterFingerprint === undefined) return { mutated: false };
  return { mutated: tracked.fingerprint !== afterFingerprint, afterFingerprint };
}

export async function settlePreparedProcessAfterMutation(
  self: TaskVerificationController,
  prepared: PreparedProcessContext | undefined,
  settlement: ProcessSettlementInput,
): Promise<{ suppressEvidence: boolean; evidenceTarget?: SettledProcessEvidenceTarget }> {
  const currentSessionId =
    prepared?.kind === "yielded_shell"
      ? prepared.capture.sessionId
      : prepared?.kind === "tracked_process"
        ? prepared.tracked.sessionId
        : undefined;
  const activeSessions = yieldedProcessSessions.get(self);
  if (settlement.workspaceMutation && activeSessions && activeSessions.size > 0) {
    await syncTrackedProcessSnapshots(self, {
      sessions: [...activeSessions.values()],
      sourceBefore: settlement.sourceBefore,
      sourceAfter: settlement.sourceAfter,
      testBefore: settlement.testBefore,
      testWorkspaceMutated: settlement.testWorkspaceMutated,
      hasDirectPathHint: settlement.hasDirectPathHint,
      excludeSessionId: currentSessionId,
    });
  }
  if (!prepared) return { suppressEvidence: false };
  if (prepared.kind === "yielded_shell") {
    const capture = prepared.capture;
    const sessions = sessionMap(self);
    if (!sessions.has(capture.sessionId)) {
      for (const oldestId of sessions.keys()) {
        if (sessions.size < MAX_TRACKED_YIELDED_PROCESSES) break;
        sessions.delete(oldestId);
      }
      const sessionFile = self.sessionManager.getSessionFile();
      const [nextTestSnapshot, nextFingerprint] = await Promise.all([
        settlement.testWorkspaceMutated
          ? captureTestWorkspaceSnapshot(self.sessionManager.getCwd())
          : Promise.resolve(capture.testSnapshot),
        settlement.workspaceMutation && capture.hadFingerprint
          ? captureWorkspaceFingerprint(self.sessionManager.getCwd(), sessionFile ? [sessionFile] : [])
          : Promise.resolve(capture.fingerprint),
      ]);
      sessions.set(capture.sessionId, {
        ...capture,
        hadMutation: settlement.detectedMutation,
        sourceSnapshot: settlement.sourceAfter ?? capture.sourceSnapshot,
        testSnapshot: nextTestSnapshot,
        fingerprint: nextFingerprint,
        testMutationReservation: settlement.workspaceMutation ? undefined : capture.testMutationReservation,
      });
    }
    if (!settlement.detectedMutation) {
      self.testVerificationStarts.delete(settlement.toolCallId);
      return { suppressEvidence: true };
    }
    return { suppressEvidence: false };
  }
  const { tracked, stillRunning, isObservation, unknownSession } = prepared;
  if (stillRunning) {
    if (settlement.detectedMutation) tracked.hadMutation = true;
    tracked.sourceSnapshot = settlement.sourceAfter ?? tracked.sourceSnapshot;
    if (settlement.testWorkspaceMutated) {
      tracked.testSnapshot = await captureTestWorkspaceSnapshot(self.sessionManager.getCwd());
    }
    if (tracked.hadFingerprint) {
      const sessionFile = self.sessionManager.getSessionFile();
      tracked.fingerprint =
        settlement.afterFingerprint ??
        (settlement.workspaceMutation
          ? await captureWorkspaceFingerprint(self.sessionManager.getCwd(), sessionFile ? [sessionFile] : [])
          : tracked.fingerprint);
    }
    if (settlement.workspaceMutation) tracked.testMutationReservation = undefined;
    return { suppressEvidence: !settlement.detectedMutation };
  }
  activeSessions?.delete(tracked.sessionId);
  if (activeSessions?.size === 0) yieldedProcessSessions.delete(self);
  if (unknownSession) return { suppressEvidence: true };
  if (settlement.detectedMutation || tracked.hadMutation || !isObservation) return { suppressEvidence: false };
  return {
    suppressEvidence: false,
    evidenceTarget: {
      toolName: tracked.toolName,
      descriptor: tracked.command,
      bashArgs: tracked.bashArgs,
      mutationRevision: tracked.startedMutationRevision,
      started: tracked.started,
    },
  };
}

export {
  isProcessTestLikeMutation,
  processMutationSourceContext,
  resolveProcessEvidenceSource,
} from "./process-session-snapshots.ts";
