/** SDK hooks ↔ 하네스 훅 지점 (spec 5절). 입력은 하네스 타입으로 바꾸고, 결과는 SDK 출력으로 바꾼다. */
import type {
  HookCallback,
  HookCallbackMatcher,
  HookEvent,
  HookInput as SdkHookInput,
  SyncHookJSONOutput,
} from "@anthropic-ai/claude-agent-sdk";
import { isRecord } from "../../harness/guards.js";
import type { HookInput, HookOutcome, HookPoint } from "../../harness/hooks.js";
import type { RunnerCallbacks } from "../../harness/runner.js";
import { displayToolName } from "./tools.js";

export const HOOK_POINTS: readonly HookPoint[] = [
  "SessionStart",
  "SessionEnd",
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "PostToolUseFailure",
  "Stop",
  "PreCompact",
  "SubagentStop",
];

export interface SdkHooksDeps {
  /** 하네스 세션 id. SDK 세션 id 대신 훅 입력에 넣는다 */
  sessionId: string;
  callbacks: RunnerCallbacks;
  /** UserPromptSubmit의 글이 사람 입력인지 하네스가 넣은 입력인지. sdkSource는 SDK 입력의 `source`(없을 수 있음) */
  promptSource: (prompt: string, sdkSource: string | undefined) => "human" | "injected";
}

const MS_PER_SECOND = 1000;

function toolInputOf(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

function toolResultText(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

/** SDK 훅 입력 → 하네스 훅 입력. 지점과 맞지 않는 입력이나 사용자 중단으로 끝난 도구 실패면 undefined. */
function toHookInput(point: HookPoint, input: SdkHookInput, deps: SdkHooksDeps): HookInput | undefined {
  if (input.hook_event_name !== point) return undefined;
  const common = { sessionId: deps.sessionId, cwd: input.cwd };
  switch (input.hook_event_name) {
    case "SessionStart":
      // fork는 새 세션으로 본다.
      return { point: "SessionStart", ...common, source: input.source === "fork" ? "startup" : input.source };
    case "SessionEnd":
      return { point: "SessionEnd", ...common, reason: input.reason };
    case "UserPromptSubmit":
      return { point: "UserPromptSubmit", ...common, prompt: input.prompt, source: deps.promptSource(input.prompt, input.source) };
    case "PreToolUse":
    case "PostToolUse":
    case "PostToolUseFailure": {
      const toolCall = {
        toolName: displayToolName(input.tool_name),
        toolInput: toolInputOf(input.tool_input),
        toolUseId: input.tool_use_id,
      };
      if (input.hook_event_name === "PreToolUse") return { point: "PreToolUse", ...common, ...toolCall };
      if (input.hook_event_name === "PostToolUse") {
        return { point: "PostToolUse", ...common, ...toolCall, toolResult: toolResultText(input.tool_response) };
      }
      // 사용자가 중단해 끝난 실패는 도구가 실패한 것이 아니다(인격 실패 연속 등에 넣지 않는다).
      if (input.is_interrupt === true) return undefined;
      return { point: "PostToolUseFailure", ...common, ...toolCall, error: input.error };
    }
    case "Stop":
      return { point: "Stop", ...common };
    case "PreCompact":
      return { point: "PreCompact", ...common, trigger: input.trigger };
    case "SubagentStop":
      return { point: "SubagentStop", ...common, agentId: input.agent_id };
    default:
      return undefined;
  }
}

/** 맥락을 받는 지점의 hookSpecificOutput. PreCompact·SessionEnd는 맥락을 받지 않는다. */
function contextOutput(point: HookPoint, additionalContext: string): SyncHookJSONOutput["hookSpecificOutput"] {
  switch (point) {
    case "SessionStart":
    case "UserPromptSubmit":
    case "PostToolUse":
    case "PostToolUseFailure":
    case "Stop":
    case "SubagentStop":
      return { hookEventName: point, additionalContext };
    default:
      return undefined;
  }
}

/** 하네스 훅 결과 → SDK 출력 */
function toSdkOutput(point: HookPoint, outcome: HookOutcome): SyncHookJSONOutput {
  const output: SyncHookJSONOutput = {};
  if (outcome.block) {
    output.decision = "block";
    output.reason = outcome.block.reason;
  }
  if (point === "PreToolUse") {
    // PreToolUse는 decision보다 permissionDecision이 도구를 막는 정식 경로다.
    if (outcome.block || outcome.additionalContext) {
      output.hookSpecificOutput = {
        hookEventName: "PreToolUse",
        ...(outcome.block ? { permissionDecision: "deny", permissionDecisionReason: outcome.block.reason } : {}),
        ...(outcome.additionalContext ? { additionalContext: outcome.additionalContext } : {}),
      };
    }
    return output;
  }
  if (outcome.additionalContext) {
    const specific = contextOutput(point, outcome.additionalContext);
    if (specific) output.hookSpecificOutput = specific;
  }
  return output;
}

function createCallback(point: HookPoint, deps: SdkHooksDeps): HookCallback {
  return async (input) => {
    const hookInput = toHookInput(point, input, deps);
    if (hookInput === undefined) return {};
    try {
      return toSdkOutput(point, await deps.callbacks.hook(point, hookInput));
    } catch {
      // 분배기가 처리기 예외를 이미 격리한다. 여기서 던지면 SDK 턴이 깨지므로 빈 출력으로 잇는다.
      return {};
    }
  };
}

/** 9개 지점마다 `callbacks.hook`으로 잇는 SDK hooks. 시간 제한은 하네스 처리기의 값(ms)을 초로 올림한다. */
export function createSdkHooks(deps: SdkHooksDeps): Partial<Record<HookEvent, HookCallbackMatcher[]>> {
  const hooks: Partial<Record<HookEvent, HookCallbackMatcher[]>> = {};
  for (const point of HOOK_POINTS) {
    const timeoutMs = deps.callbacks.hookTimeoutMs?.(point);
    const matcher: HookCallbackMatcher = { hooks: [createCallback(point, deps)] };
    if (timeoutMs !== undefined) matcher.timeout = Math.ceil(timeoutMs / MS_PER_SECOND);
    hooks[point] = [matcher];
  }
  return hooks;
}
