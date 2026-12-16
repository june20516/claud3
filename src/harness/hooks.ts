/** 훅 지점 타입과 분배기 (spec 5절). */

import type { PermissionMode } from "./events.js";

export type HookPoint =
  | "SessionStart"
  | "SessionEnd"
  | "UserPromptSubmit"
  | "PreToolUse"
  | "PostToolUse"
  | "PostToolUseFailure"
  | "Stop"
  | "PreCompact"
  | "SubagentStop"
  /** 아래 세 지점은 실행기가 아니라 하네스 세션이 부른다 */
  | "Notification"
  | "PermissionRequest"
  | "StopFailure";

/** 모든 지점의 공통 입력 */
export interface HookCommon {
  sessionId: string;
  cwd: string;
  permissionMode: PermissionMode;
  /** 실행기가 자기 기록 파일을 가질 때만(SDK 실행기는 SDK 세션 JSONL) */
  transcriptPath?: string;
  /** 하네스 세션 기록 파일 */
  harnessTranscriptPath?: string;
  /** 서브에이전트 안이면 실행기 내부 서브에이전트 id(SDK `agent_id`). 이벤트의 agentId와 다르다 */
  agentId?: string;
  /** 서브에이전트 안이면 그 종류(SDK `agent_type`) */
  agentType?: string;
}

interface ToolCall {
  toolName: string;
  toolInput: Record<string, unknown>;
  toolUseId: string;
}

interface StopFields {
  /** Stop 막기로 이어 가는 중이면 true */
  stopHookActive: boolean;
  lastAssistantMessage?: string;
}

export type HookInput = HookCommon &
  (
    | { point: "SessionStart"; source: "startup" | "resume" | "clear" | "compact"; model?: string }
    | { point: "SessionEnd"; reason: string }
    | { point: "UserPromptSubmit"; prompt: string; source: "human" | "injected" }
    | ({ point: "PreToolUse" } & ToolCall)
    | ({ point: "PostToolUse"; toolResult: string } & ToolCall)
    | ({ point: "PostToolUseFailure"; error: string } & ToolCall)
    | ({ point: "Stop" } & StopFields)
    | { point: "PreCompact"; trigger: "manual" | "auto"; customInstructions: string | null }
    /** agentId는 실행기 내부 id다. 이벤트의 agentId(Agent 도구의 toolUseId)와 다르다 */
    | ({ point: "SubagentStop"; agentId: string; agentType?: string } & StopFields)
    | { point: "Notification"; message: string; notificationType: "permission_prompt" | "idle_prompt" }
    | { point: "PermissionRequest"; toolName: string; toolInput: Record<string, unknown> }
    | { point: "StopFailure"; error: string; errorDetails?: string }
  );

export interface HookOutcome {
  block?: { reason: string };
  additionalContext?: string;
  /** PreToolUse의 권한 결정(spec 5절 판단 순서 2단계) */
  permissionDecision?: "allow" | "ask" | "deny";
  /** PreToolUse에서 도구 입력을 바꾼다 */
  updatedInput?: Record<string, unknown>;
  /** 턴을 멈춘다 */
  stop?: { reason: string };
  /** 화면 안내 줄 */
  systemMessage?: string;
  /** PermissionRequest 지점의 결정 */
  permissionRequest?: { behavior: "allow" | "deny"; updatedInput?: Record<string, unknown>; message?: string };
  /** PreCompact 지점의 압축 지시 */
  compactInstructions?: string;
}

export interface HookHandler {
  run(input: HookInput, signal: AbortSignal): Promise<HookOutcome>;
  /** getter여도 된다. 분배기는 `timeoutMs(point)`를 부를 때마다 읽는다 */
  readonly timeoutMs?: number;
}

export type HookHandlers = Partial<Record<HookPoint, HookHandler>>;

export interface HookDispatcher {
  add(handlers: HookHandlers): void;
  run(input: HookInput, signal: AbortSignal): Promise<HookOutcome>;
  timeoutMs(point: HookPoint): number | undefined;
}

/** 빈 글을 뺀 나머지를 separator로 잇는다. 하나도 없으면 undefined */
function joinTexts(values: (string | undefined)[], separator: string): string | undefined {
  const texts = values.filter((value): value is string => value !== undefined && value !== "");
  return texts.length > 0 ? texts.join(separator) : undefined;
}

/** PreToolUse에서는 block·deny가 하나라도 있으면 deny, 그다음 ask, 그다음 allow */
function mergePermissionDecision(point: HookPoint, outcomes: HookOutcome[]): HookOutcome["permissionDecision"] {
  const decisions = outcomes.map((outcome) => outcome.permissionDecision);
  const blocked = point === "PreToolUse" && outcomes.some((outcome) => outcome.block !== undefined);
  if (blocked || decisions.includes("deny")) return "deny";
  if (decisions.includes("ask")) return "ask";
  if (decisions.includes("allow")) return "allow";
  return undefined;
}

/**
 * 처리기 결과들을 하나로 합친다. block·stop은 첫 것, updatedInput·permissionRequest는 마지막 것,
 * additionalContext는 빈 줄로, systemMessage·compactInstructions는 줄바꿈으로 잇는다.
 */
export function mergeOutcomes(point: HookPoint, outcomes: HookOutcome[]): HookOutcome {
  const result: HookOutcome = {};
  const block = outcomes.find((outcome) => outcome.block !== undefined)?.block;
  if (block) result.block = block;
  const additionalContext = joinTexts(outcomes.map((outcome) => outcome.additionalContext), "\n\n");
  if (additionalContext !== undefined) result.additionalContext = additionalContext;
  const permissionDecision = mergePermissionDecision(point, outcomes);
  if (permissionDecision !== undefined) result.permissionDecision = permissionDecision;
  const updatedInput = outcomes.findLast((outcome) => outcome.updatedInput !== undefined)?.updatedInput;
  if (updatedInput !== undefined) result.updatedInput = updatedInput;
  const stop = outcomes.find((outcome) => outcome.stop !== undefined)?.stop;
  if (stop !== undefined) result.stop = stop;
  const systemMessage = joinTexts(outcomes.map((outcome) => outcome.systemMessage), "\n");
  if (systemMessage !== undefined) result.systemMessage = systemMessage;
  const permissionRequest = outcomes.findLast((outcome) => outcome.permissionRequest !== undefined)?.permissionRequest;
  if (permissionRequest !== undefined) result.permissionRequest = permissionRequest;
  const compactInstructions = joinTexts(outcomes.map((outcome) => outcome.compactInstructions), "\n");
  if (compactInstructions !== undefined) result.compactInstructions = compactInstructions;
  return result;
}

/**
 * 지점마다 등록 순서대로 처리기를 직렬로 부르고 결과를 합친다.
 * 처리기 하나가 던져도 나머지는 계속 부르며, 경고는 지점별로 한 번만 낸다.
 */
export function createHookDispatcher(onWarning: (message: string) => void): HookDispatcher {
  const handlersByPoint = new Map<HookPoint, HookHandler[]>();
  const warnedPoints = new Set<HookPoint>();

  function warnOnce(point: HookPoint, error: unknown): void {
    if (warnedPoints.has(point)) return;
    warnedPoints.add(point);
    const message = error instanceof Error ? error.message : String(error);
    onWarning(`훅 처리기 실패(${point}): ${message}`);
  }

  return {
    add(handlers) {
      for (const point of Object.keys(handlers) as HookPoint[]) {
        const handler = handlers[point];
        if (!handler) continue;
        handlersByPoint.set(point, [...(handlersByPoint.get(point) ?? []), handler]);
      }
    },

    async run(input, signal) {
      const outcomes: HookOutcome[] = [];
      for (const handler of handlersByPoint.get(input.point) ?? []) {
        try {
          outcomes.push(await handler.run(input, signal));
        } catch (error) {
          warnOnce(input.point, error);
        }
      }
      return mergeOutcomes(input.point, outcomes);
    },

    timeoutMs(point) {
      const values = (handlersByPoint.get(point) ?? [])
        .map((handler) => handler.timeoutMs)
        .filter((value): value is number => value !== undefined);
      return values.length > 0 ? Math.max(...values) : undefined;
    },
  };
}
