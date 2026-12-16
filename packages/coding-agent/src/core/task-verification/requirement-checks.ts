import type { SessionManager } from "../session-manager.ts";
import {
  ACCEPTANCE_SIGNAL_PATTERN,
  BUG_PATTERN,
  TEST_OPT_OUT_PATTERN,
  TEST_REQUEST_PATTERN,
  TYPECHECK_OPT_OUT_PATTERN,
  TYPECHECK_REQUEST_PATTERN,
} from "./constants.ts";
import { DEFAULT_TASK_VERIFICATION_MODE, type TaskVerificationMode } from "./mode.ts";
import { TaskVerificationController } from "./taskverificationcontroller.ts";
import type { TaskKind } from "./types.ts";

const TEST_REQUIRED_PATTERN =
  /\b(?:never|do\s+not|don't|dont|must\s+not|mustn't|should\s+not|shouldn't|cannot|can't)\s+(?:skip|avoid)\s+(?:(?:run(?:ning)?|add(?:ing)?|writ(?:e|ing)|execut(?:e|ing))\s+)?(?:the\s+)?tests?\b|\b(?:never|do\s+not|don't|dont|must\s+not|mustn't|should\s+not|shouldn't|cannot|can't)\s+(?:finish|complete|ship|publish|merge|commit|push|release|deploy|close|submit)\b[^\n.;!?]{0,80}\bwithout\b[^\n.;!?]{0,30}\btests?\b|(?:никогда\s+не|нельзя|не\s+(?:заверша|заканчива|мерж|коммить|пуш|релиз|депло|отправля|пропуска))\p{L}*[^\n.;!?]{0,60}(?:без\p{L}*[^\n.;!?]{0,20}|(?<![\p{L}\p{N}_]))тест/iu;
const TEST_VERIFICATION_REQUEST_PATTERN =
  /\b(?:run|execute|rerun|pass)\b[^\n.;]{0,40}\btests?\b|(?:запуст|прогон)\p{L}*[^\n.;]{0,30}(?<![\p{L}\p{N}_])тест/iu;
const SCOPED_TEST_QUALIFIER_PATTERN =
  /\b(?:do\s+not|don't|dont|avoid|skip|without)\s+(?:(?:run(?:ning)?|execut(?:e|ing))\s+)?(?:the\s+)?tests?\s+(?:in|under|on|for(?!\s+now\b))\b/iu;

function promptTestVerificationDirective(prompt: string): "required" | "opt_out" | "request" | undefined {
  let directive: "required" | "opt_out" | "request" | undefined;
  for (const clause of prompt.split(/(?:[\n;!?]+|\.(?=\s|$))/u)) {
    if (TEST_REQUIRED_PATTERN.test(clause)) {
      directive = "required";
      continue;
    }
    for (const segment of clause.split(/,|\b(?:and|but)\b/iu)) {
      if (TEST_OPT_OUT_PATTERN.test(segment)) {
        if (directive === "request" && SCOPED_TEST_QUALIFIER_PATTERN.test(segment)) continue;
        directive = "opt_out";
      } else if (TEST_VERIFICATION_REQUEST_PATTERN.test(segment)) {
        directive = "request";
      }
    }
  }
  return directive;
}

export function testVerificationOptedOutInTexts(texts: readonly string[]): boolean {
  for (let textIndex = texts.length - 1; textIndex >= 0; textIndex--) {
    const directive = promptTestVerificationDirective(texts[textIndex]!);
    if (directive !== undefined) return directive === "opt_out";
  }
  return false;
}

export function testsRequestedInTexts(texts: readonly string[]): boolean {
  return texts.some((text) => TEST_REQUEST_PATTERN.test(text)) && !testVerificationOptedOutInTexts(texts);
}

export function baselineRequired(kind: TaskKind, taskText: string): boolean {
  return kind === "bug_fix" || kind === "behavior_change" || kind === "refactor" || BUG_PATTERN.test(taskText);
}

export function behavioralFinalRequired(kind: TaskKind, taskText: string): boolean {
  return kind !== "docs" && kind !== "investigation" && (kind !== "feature" || BUG_PATTERN.test(taskText));
}

export function isCodeTask(kind: TaskKind | undefined): boolean {
  return kind !== undefined && kind !== "docs" && kind !== "investigation";
}

export function requiredAcceptanceCheckCount(taskText: string): number {
  const signals = taskText.match(ACCEPTANCE_SIGNAL_PATTERN) ?? [];
  const uniqueSignals = new Set(signals.map((signal) => signal.toLowerCase()));
  return Math.max(1, Math.min(4, uniqueSignals.size));
}

export function testsRequested(taskText: string): boolean {
  return testsRequestedInTexts([taskText]);
}

export function typecheckRequested(taskText: string): boolean {
  return TYPECHECK_REQUEST_PATTERN.test(taskText) && !TYPECHECK_OPT_OUT_PATTERN.test(taskText);
}

export function createTaskVerificationController(
  sessionManager: SessionManager,
  mode: TaskVerificationMode = DEFAULT_TASK_VERIFICATION_MODE,
): TaskVerificationController {
  return new TaskVerificationController(sessionManager, mode);
}
