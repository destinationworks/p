import type { AfterToolCallResult } from "@dst0/p-agent-core";
import { resetRequirementAuditAfterMutation } from "../requirement-audit-reset.ts";
import { emptyReadiness } from "../state-factories.ts";
import type { TaskVerificationController } from "../taskverificationcontroller.ts";
import { isShellTool } from "../tool-classification.ts";
import type { TaskVerificationEvidence } from "../types.ts";
import { isVerificationCommand } from "./failed-verification-resolution.ts";

export function appendEvidenceText(
  redactedContent: NonNullable<AfterToolCallResult["content"]>,
  evidenceText: string,
): NonNullable<AfterToolCallResult["content"]> {
  const newContent = [...redactedContent];
  let insertedBeforeFooter = false;
  for (let i = newContent.length - 1; i >= 0; i--) {
    const item = newContent[i]!;
    if (item.type !== "text") continue;
    const footerMatch = (item.text ?? "").match(/\n\n\[Showing lines [^\]]+\]$/);
    if (footerMatch?.index !== undefined) {
      newContent[i] = {
        type: "text",
        text: `${item.text.slice(0, footerMatch.index)}\n${evidenceText}${item.text.slice(footerMatch.index)}`,
      };
      insertedBeforeFooter = true;
    }
    break;
  }
  if (!insertedBeforeFooter) newContent.push({ type: "text", text: evidenceText });
  return newContent;
}

export function invalidateAfterFailedVerification(
  self: TaskVerificationController,
  evidence: TaskVerificationEvidence,
): string | undefined {
  if (
    !evidence.isError ||
    evidence.verificationFailureKind === "missing_test_script" ||
    !isShellTool(evidence.toolName) ||
    !isVerificationCommand(evidence.descriptor)
  ) {
    return undefined;
  }
  self.state = {
    ...self.state,
    readiness: emptyReadiness(),
    requirementAudit:
      self.mode === "audit"
        ? resetRequirementAuditAfterMutation(self.state.requirementAudit)
        : self.state.requirementAudit,
    updatedAt: new Date().toISOString(),
  };
  self.persistState();
  return "This failed verification invalidated completion readiness and all requirement verdicts. Repair it, rerun the exact command successfully, then restart ready_to_finish.";
}
