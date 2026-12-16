/** 훅 지점 타입과 분배기 (spec 5절). */

export type HookPoint =
  | "SessionStart"
  | "SessionEnd"
  | "UserPromptSubmit"
  | "PreToolUse"
  | "PostToolUse"
  | "PostToolUseFailure"
  | "Stop"
  | "PreCompact"
  | "SubagentStop";

interface HookCommon {
  sessionId: string;
  cwd: string;
}

interface ToolCall {
  toolName: string;
  toolInput: Record<string, unknown>;
  toolUseId: string;
}

export type HookInput = HookCommon &
  (
    | { point: "SessionStart"; source: "startup" | "resume" | "clear" | "compact" }
    | { point: "SessionEnd"; reason: string }
    | { point: "UserPromptSubmit"; prompt: string; source: "human" | "injected" }
    | ({ point: "PreToolUse" } & ToolCall)
    | ({ point: "PostToolUse"; toolResult: string } & ToolCall)
    | ({ point: "PostToolUseFailure"; error: string } & ToolCall)
    | { point: "Stop" }
    | { point: "PreCompact"; trigger: "manual" | "auto" }
    /** agentId는 실행기 내부 id다. 이벤트의 agentId(Agent 도구의 toolUseId)와 다르다 */
    | { point: "SubagentStop"; agentId: string }
  );

export interface HookOutcome {
  block?: { reason: string };
  additionalContext?: string;
  /** PreToolUse의 권한 결정(spec 5절 판단 순서 2단계). 분배기 합치기는 아직 하지 않는다 */
  permissionDecision?: "allow" | "ask" | "deny";
}

export interface HookHandler {
  run(input: HookInput, signal: AbortSignal): Promise<HookOutcome>;
  timeoutMs?: number;
}

export type HookHandlers = Partial<Record<HookPoint, HookHandler>>;

export interface HookDispatcher {
  add(handlers: HookHandlers): void;
  run(input: HookInput, signal: AbortSignal): Promise<HookOutcome>;
  timeoutMs(point: HookPoint): number | undefined;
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
      const contexts: string[] = [];
      let block: HookOutcome["block"];
      for (const handler of handlersByPoint.get(input.point) ?? []) {
        try {
          const outcome = await handler.run(input, signal);
          block ??= outcome.block;
          if (outcome.additionalContext) contexts.push(outcome.additionalContext);
        } catch (error) {
          warnOnce(input.point, error);
        }
      }
      const result: HookOutcome = {};
      if (block) result.block = block;
      if (contexts.length > 0) result.additionalContext = contexts.join("\n\n");
      return result;
    },

    timeoutMs(point) {
      const values = (handlersByPoint.get(point) ?? [])
        .map((handler) => handler.timeoutMs)
        .filter((value): value is number => value !== undefined);
      return values.length > 0 ? Math.max(...values) : undefined;
    },
  };
}
