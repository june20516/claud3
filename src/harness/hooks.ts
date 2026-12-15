/** 훅 지점 타입 (spec 5절). 분배기는 Task 3에서 이 파일에 더한다. */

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
    | { point: "SubagentStop"; agentId: string }
  );

export interface HookOutcome {
  block?: { reason: string };
  additionalContext?: string;
}

export interface HookHandler {
  run(input: HookInput, signal: AbortSignal): Promise<HookOutcome>;
  timeoutMs?: number;
}

export type HookHandlers = Partial<Record<HookPoint, HookHandler>>;
