/** 사용자 훅의 stdin 입력 만들기와 출력 해석(spec 2 6절, Claude Code 규약). I/O 없음 */

import { isRecord } from "../guards.js";
import type { HookInput, HookOutcome, HookPoint } from "../hooks.js";
import type { HookCommandSpec } from "../store/types.js";

/** additionalContext·systemMessage·일반 stdout 상한 */
export const HOOK_TEXT_MAX_CHARS = 10_000;

export interface HookRunResult {
  /** 신호로 끝났거나 실행하지 못했으면 null */
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export interface InterpretedHookResult {
  outcome: HookOutcome;
  /** 실패·시간 초과 경고 한 줄 */
  warning?: string;
  /** 읽지 않은 출력 필드 이름. 경고는 부르는 쪽이 필드마다 한 번 낸다(`unsupportedFieldWarning`) */
  unsupportedFields?: string[];
}

export function unsupportedFieldWarning(field: string): string {
  return `훅 출력의 ${field}는 아직 지원하지 않아 무시했습니다`;
}

/** 하네스 훅 입력 → Claude Code 이름의 stdin JSON */
export function toHookStdin(input: HookInput): Record<string, unknown> {
  const stdin: Record<string, unknown> = { session_id: input.sessionId };
  if (input.transcriptPath !== undefined) stdin.transcript_path = input.transcriptPath;
  if (input.harnessTranscriptPath !== undefined) stdin.harness_transcript_path = input.harnessTranscriptPath;
  stdin.cwd = input.cwd;
  stdin.permission_mode = input.permissionMode === "bypass" ? "bypassPermissions" : input.permissionMode;
  stdin.hook_event_name = input.point;
  if (input.agentId !== undefined) stdin.agent_id = input.agentId;
  if (input.agentType !== undefined) stdin.agent_type = input.agentType;

  switch (input.point) {
    case "PreToolUse":
      return { ...stdin, tool_name: input.toolName, tool_input: input.toolInput, tool_use_id: input.toolUseId };
    case "PostToolUse":
      return {
        ...stdin,
        tool_name: input.toolName,
        tool_input: input.toolInput,
        tool_use_id: input.toolUseId,
        tool_response: input.toolResult,
      };
    case "PostToolUseFailure":
      return {
        ...stdin,
        tool_name: input.toolName,
        tool_input: input.toolInput,
        tool_use_id: input.toolUseId,
        error: input.error,
      };
    case "UserPromptSubmit":
      return { ...stdin, prompt: input.prompt };
    case "Stop":
      return withOptional({ ...stdin, stop_hook_active: input.stopHookActive }, "last_assistant_message", input.lastAssistantMessage);
    case "SubagentStop":
      return withOptional(
        withOptional({ ...stdin, stop_hook_active: input.stopHookActive, agent_id: input.agentId }, "agent_type", input.agentType),
        "last_assistant_message",
        input.lastAssistantMessage,
      );
    case "SessionStart":
      return withOptional({ ...stdin, source: input.source }, "model", input.model);
    case "SessionEnd":
      return { ...stdin, reason: input.reason };
    case "PreCompact":
      return { ...stdin, trigger: input.trigger, custom_instructions: input.customInstructions };
    case "Notification":
      return { ...stdin, message: input.message, notification_type: input.notificationType };
    case "PermissionRequest":
      return { ...stdin, tool_name: input.toolName, tool_input: input.toolInput };
    case "StopFailure":
      return withOptional({ ...stdin, error: input.error }, "error_details", input.errorDetails);
  }
}

function withOptional(target: Record<string, unknown>, key: string, value: string | undefined): Record<string, unknown> {
  return value === undefined ? target : { ...target, [key]: value };
}

function truncate(text: string): string {
  return text.length > HOOK_TEXT_MAX_CHARS ? text.slice(0, HOOK_TEXT_MAX_CHARS) : text;
}

/** 경고에 넣는 명령 글. 너무 길면 자른다 */
function commandLabel(spec: HookCommandSpec): string {
  const text = [spec.command, ...(spec.args ?? [])].join(" ");
  return text.length > 80 ? `${text.slice(0, 80)}…` : text;
}

function defaultBlockReason(spec: HookCommandSpec): string {
  return `훅 명령이 막았습니다: ${commandLabel(spec)}`;
}

/** 종료 코드 2(또는 onFailure block 실패)의 결과. 이유는 stderr */
function exitTwoOutcome(point: HookPoint, stderr: string, spec: HookCommandSpec): HookOutcome {
  const reason = truncate(stderr.trim());
  switch (point) {
    case "PreToolUse":
    case "UserPromptSubmit":
    case "Stop":
    case "SubagentStop":
    case "PreCompact":
    case "PostToolUse":
    case "PostToolUseFailure":
      return { block: { reason: reason || defaultBlockReason(spec) } };
    case "SessionStart":
    case "SessionEnd":
      return reason ? { systemMessage: reason } : {};
    case "Notification":
    case "StopFailure":
    case "PermissionRequest":
      return {};
  }
}

function failureWarning(point: HookPoint, result: HookRunResult, spec: HookCommandSpec): string {
  if (result.timedOut) return `훅 명령이 시간 제한을 넘어 멈췄습니다(${point}): ${commandLabel(spec)}`;
  const detail = result.stderr.trim().split("\n")[0] ?? "";
  const head =
    result.exitCode === null
      ? `훅 명령을 실행하지 못했습니다(${point}): ${commandLabel(spec)}`
      : `훅 명령이 실패했습니다(${point}, 종료 코드 ${result.exitCode}): ${commandLabel(spec)}`;
  return detail ? `${head} — ${detail.slice(0, 200)}` : head;
}

/** 이 지점에서 일반 stdout을 맥락으로 더하는지 */
function plainStdoutIsContext(point: HookPoint): boolean {
  return point === "UserPromptSubmit" || point === "SessionStart";
}

/** 최상위 `decision: "block"`을 읽는 지점. PreToolUse의 예전 최상위 decision은 `readLegacyPreToolUseDecision`이 따로 읽는다 */
const TOP_LEVEL_BLOCK_POINTS: ReadonlySet<HookPoint> = new Set<HookPoint>([
  "UserPromptSubmit",
  "PostToolUse",
  "PostToolUseFailure",
  "Stop",
  "SubagentStop",
  "PreCompact",
]);

/** `hookSpecificOutput.additionalContext`를 읽는 지점 */
const CONTEXT_POINTS: ReadonlySet<HookPoint> = new Set<HookPoint>([
  "PreToolUse",
  "PostToolUse",
  "PostToolUseFailure",
  "UserPromptSubmit",
  "Stop",
  "SubagentStop",
  "SessionStart",
]);

/** 아는 필드. `suppressOutput`은 일반 stdout을 화면에 내지 않는 하네스에서는 할 일이 없어 조용히 넘긴다 */
const KNOWN_TOP_LEVEL = new Set(["continue", "stopReason", "suppressOutput", "systemMessage", "decision", "reason", "hookSpecificOutput"]);
const KNOWN_SPECIFIC = new Set([
  "hookEventName",
  "permissionDecision",
  "permissionDecisionReason",
  "updatedInput",
  "additionalContext",
  "decision",
]);
const KNOWN_PERMISSION_REQUEST_DECISION = new Set(["behavior", "updatedInput", "message"]);

function unknownKeys(value: Record<string, unknown>, known: ReadonlySet<string>): string[] {
  return Object.keys(value).filter((key) => !known.has(key));
}

function stringField(value: Record<string, unknown>, key: string): string | undefined {
  const field = value[key];
  return typeof field === "string" ? field : undefined;
}

/** stdout이 JSON 객체면 그 객체, 아니면 undefined */
function parseJsonObject(stdout: string): Record<string, unknown> | undefined {
  const trimmed = stdout.trim();
  if (!trimmed.startsWith("{")) return undefined;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function permissionRequestDecision(value: unknown, unsupported: string[]): HookOutcome["permissionRequest"] {
  if (!isRecord(value)) return undefined;
  unsupported.push(...unknownKeys(value, KNOWN_PERMISSION_REQUEST_DECISION));
  if (value.behavior !== "allow" && value.behavior !== "deny") return undefined;
  const decision: NonNullable<HookOutcome["permissionRequest"]> = { behavior: value.behavior };
  if (isRecord(value.updatedInput)) decision.updatedInput = value.updatedInput;
  const message = stringField(value, "message");
  if (message !== undefined) decision.message = truncate(message);
  return decision;
}

/** hookSpecificOutput을 결과에 더한다 */
function readSpecificOutput(
  point: HookPoint,
  specific: Record<string, unknown>,
  outcome: HookOutcome,
  unsupported: string[],
  spec: HookCommandSpec,
): void {
  unsupported.push(...unknownKeys(specific, KNOWN_SPECIFIC));

  const additionalContext = stringField(specific, "additionalContext");
  if (CONTEXT_POINTS.has(point) && additionalContext) outcome.additionalContext = truncate(additionalContext);

  if (point === "PreToolUse") {
    const decision = specific.permissionDecision;
    if (decision === "allow" || decision === "ask") outcome.permissionDecision = decision;
    if (decision === "deny") {
      outcome.permissionDecision = "deny";
      // 하네스·SDK 모두 막는 이유는 block으로 전한다
      outcome.block = { reason: truncate(stringField(specific, "permissionDecisionReason") || defaultBlockReason(spec)) };
    }
    if (isRecord(specific.updatedInput)) outcome.updatedInput = specific.updatedInput;
  }

  if (point === "PermissionRequest") {
    const decision = permissionRequestDecision(specific.decision, unsupported);
    if (decision) outcome.permissionRequest = decision;
  }
}

/** hookSpecificOutput에 permissionDecision이 있는지. 있으면 값과 상관없이 예전 최상위 decision보다 우선한다 */
function hasSpecificPermissionDecision(specific: unknown): boolean {
  return isRecord(specific) && specific.permissionDecision !== undefined;
}

/**
 * PreToolUse의 예전(deprecated) 최상위 decision. Claude Code처럼 "block"은 deny, "approve"는 allow로 읽는다.
 * 가져온 보호용 훅이 이 모양을 쓰므로 무시하면 도구가 그대로 실행된다
 */
function readLegacyPreToolUseDecision(output: Record<string, unknown>, outcome: HookOutcome, spec: HookCommandSpec): void {
  if (output.decision === "block") {
    outcome.permissionDecision = "deny";
    outcome.block = { reason: truncate(stringField(output, "reason") || defaultBlockReason(spec)) };
  }
  if (output.decision === "approve") outcome.permissionDecision = "allow";
}

function interpretJson(
  point: HookPoint,
  output: Record<string, unknown>,
  spec: HookCommandSpec,
): Pick<InterpretedHookResult, "outcome" | "unsupportedFields"> {
  const outcome: HookOutcome = {};
  const unsupported = unknownKeys(output, KNOWN_TOP_LEVEL);

  if (output.continue === false) {
    outcome.stop = { reason: truncate(stringField(output, "stopReason") || "훅이 턴을 멈췄습니다") };
  }

  const systemMessage = stringField(output, "systemMessage");
  if (systemMessage) {
    // PreCompact의 systemMessage는 압축 지시로 쓴다(SDK가 최상위 systemMessage만 지시로 읽음)
    if (point === "PreCompact") outcome.compactInstructions = truncate(systemMessage);
    else outcome.systemMessage = truncate(systemMessage);
  }

  if (output.decision === "block" && TOP_LEVEL_BLOCK_POINTS.has(point)) {
    outcome.block = { reason: truncate(stringField(output, "reason") || defaultBlockReason(spec)) };
  }

  if (isRecord(output.hookSpecificOutput)) {
    readSpecificOutput(point, output.hookSpecificOutput, outcome, unsupported, spec);
  }

  if (point === "PreToolUse" && !hasSpecificPermissionDecision(output.hookSpecificOutput)) {
    readLegacyPreToolUseDecision(output, outcome, spec);
  }

  return unsupported.length > 0 ? { outcome, unsupportedFields: unsupported } : { outcome };
}

/** 종료 코드·출력 → 하네스 훅 결과 */
export function interpretHookResult(point: HookPoint, result: HookRunResult, spec: HookCommandSpec): InterpretedHookResult {
  if (result.exitCode === 0 && !result.timedOut) {
    const json = parseJsonObject(result.stdout);
    if (json) return interpretJson(point, json, spec);
    const text = truncate(result.stdout.trim());
    // PreCompact의 일반 stdout은 버린다(압축 지시는 JSON systemMessage로만)
    return plainStdoutIsContext(point) && text ? { outcome: { additionalContext: text } } : { outcome: {} };
  }

  if (result.exitCode === 2) return { outcome: exitTwoOutcome(point, result.stderr, spec) };

  // 그 밖의 종료 코드·실행 실패·시간 초과: 출력은 버리고 경고, onFailure block이면 2처럼
  const outcome = spec.onFailure === "block" ? exitTwoOutcome(point, result.timedOut ? "" : result.stderr, spec) : {};
  return { outcome, warning: failureWarning(point, result, spec) };
}
