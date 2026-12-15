import type { PermissionMode } from "@anthropic-ai/claude-agent-sdk";

export type UiEvent =
  | { type: "session_start"; sessionId: string; model: string; apiKeySource: string }
  /** resume한 세션의 이전 대화. 화면에 그릴 줄들(응답은 마크다운 스타일 적용). */
  | { type: "history"; lines: string[] }
  | { type: "text_delta"; text: string }
  /** 이번 턴에 보낸(입력, 캐시 포함)·받은(출력, 받는 중이면 추정) 토큰 누계. */
  | { type: "token_usage"; inputTokens: number; outputTokens: number }
  | { type: "tool_start"; toolUseId: string; name: string; summary: string; input: Record<string, unknown> }
  | { type: "tool_end"; toolUseId: string; isError: boolean; summary: string }
  | { type: "turn_result"; costUsd: number; totalCostUsd: number; isError: boolean; errorMessage?: string }
  | { type: "permission_mode"; mode: PermissionMode }
  /** 대화 압축 시작(/compact 또는 자동). */
  | { type: "compact_start" }
  /** 대화 압축 완료. postTokens는 SDK가 알려줄 때만 있다. */
  | { type: "compact_done"; trigger: "manual" | "auto"; preTokens: number; postTokens?: number }
  | { type: "compact_failed"; message: string }
  | { type: "error"; message: string }
  | { type: "session_closed"; sessionId?: string; totalCostUsd: number };

export type {
  PermissionDecision,
  PermissionPrompter,
  PermissionRequest,
  UserQuestion,
  UserQuestionAnswers,
  UserQuestionPrompter,
  UserQuestionRequest,
} from "./harness/prompts.js";
