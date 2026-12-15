/** 하네스 이벤트 타입 (spec 4절). SDK 타입을 import하지 않는다. */

import type { RecordEntry } from "./record/types.js";

/** 하네스의 권한 모드. 문구·순환은 `permissionModes.ts`를 따른다. */
export type PermissionMode = "default" | "acceptEdits" | "plan" | "auto";

export interface TokenUsage {
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
}

export type TodoStatus = "pending" | "in_progress" | "done";

/** 실행기가 내는 이벤트 */
export type RunnerEvent =
  | { type: "text_delta"; text: string; agentId?: string }
  | { type: "thinking_delta"; text: string; agentId?: string }
  | { type: "tool_start"; toolUseId: string; name: string; summary: string; input: Record<string, unknown>; agentId?: string }
  | { type: "tool_end"; toolUseId: string; isError: boolean; summary: string; agentId?: string }
  /** parentAgentId: 서브에이전트가 부른 서브에이전트면 부른 쪽의 agentId */
  | { type: "agent_start"; agentId: string; description: string; agentType: string; parentAgentId?: string }
  | { type: "agent_end"; agentId: string; isError: boolean }
  | ({ type: "token_usage" } & TokenUsage)
  | { type: "compact_start" }
  | { type: "compact_done"; trigger: "manual" | "auto"; preTokens: number; postTokens?: number }
  | { type: "compact_failed"; message: string }
  | { type: "error"; message: string }
  /** disconnected: 연결이 끊겨 실행기가 턴을 닫았을 때만 true. 하네스는 보관한 입력을 버린다 */
  | { type: "turn_end"; usage: TokenUsage; model: string; isError: boolean; errorMessage?: string; disconnected?: true }
  /** 실행기 상태(이어가기용)가 바뀌었음을 알린다 */
  | { type: "runner_state" };

/** 화면이 받는 이벤트 */
export type HarnessEvent =
  | { type: "session_start"; sessionId: string; runner: string; model: string }
  | { type: "input"; entryId: string; text: string; source: "human" | "injected" }
  | Exclude<RunnerEvent, { type: "turn_end" | "runner_state" }>
  | { type: "todo_update"; items: { text: string; status: TodoStatus }[] }
  | {
      type: "turn_result";
      usage: TokenUsage;
      model: string;
      costUsd: number;
      totalCostUsd: number;
      isError: boolean;
      errorMessage?: string;
    }
  | { type: "permission_mode"; mode: PermissionMode }
  | { type: "history"; entries: RecordEntry[] }
  | { type: "session_closed"; sessionId: string; totalCostUsd: number };
