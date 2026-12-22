/** 하네스 이벤트 타입 (spec 4절). SDK 타입을 import하지 않는다. */

import type { CarryOver } from "./carryOver.js";
import type { RecordEntry } from "./record/types.js";

/** 하네스의 권한 모드. 문구·순환은 `permissionModes.ts`를 따른다. */
export type PermissionMode = "default" | "acceptEdits" | "plan" | "auto" | "bypass";

export interface TokenUsage {
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
}

/** 모델 하나의 사용량. 웹 검색 요청 수는 토큰과 따로 값이 매겨진다 */
export interface ModelTokenUsage extends TokenUsage {
  webSearchRequests: number;
}

/** 모델 id → 사용량 */
export type UsageByModel = Record<string, ModelTokenUsage>;

export type TodoStatus = "pending" | "in_progress" | "done";

/** 실행기가 내는 이벤트 */
export type RunnerEvent =
  | { type: "text_delta"; text: string; agentId?: string }
  | { type: "thinking_delta"; text: string; agentId?: string }
  | { type: "tool_start"; toolUseId: string; name: string; summary: string; input: Record<string, unknown>; agentId?: string }
  /** summary: 화면용 한 줄. resultText: 기록용 결과 글(앞 `TOOL_RESULT_MAX_CHARS`자). 없으면 summary를 기록한다 */
  | { type: "tool_end"; toolUseId: string; isError: boolean; summary: string; resultText?: string; agentId?: string }
  /** parentAgentId: 서브에이전트가 부른 서브에이전트면 부른 쪽의 agentId */
  | { type: "agent_start"; agentId: string; description: string; agentType: string; parentAgentId?: string }
  | { type: "agent_end"; agentId: string; isError: boolean }
  | ({ type: "token_usage" } & TokenUsage)
  | { type: "compact_start" }
  | { type: "compact_done"; trigger: "manual" | "auto"; preTokens: number; postTokens?: number }
  | { type: "compact_failed"; message: string }
  | { type: "error"; message: string }
  /** 화면 안내 한 줄(오류가 아닌 경고). 실행기(MCP 연결 실패 등)와 훅 처리기(systemMessage)가 낸다 */
  | { type: "notice"; text: string }
  /**
   * usage: 본 대화(메인 루프)의 토큰. 화면 표시용이다.
   * usageByModel: 이번 턴의 모델별 사용량(서브에이전트·압축 등 포함). 있으면 하네스는 비용을 이것으로 낸다.
   * disconnected: 연결이 끊겨 실행기가 턴을 닫았을 때만 true. 하네스는 보관한 입력을 버린다
   */
  | {
      type: "turn_end";
      usage: TokenUsage;
      model: string;
      isError: boolean;
      errorMessage?: string;
      usageByModel?: UsageByModel;
      disconnected?: true;
    }
  /** 실행기 상태(이어가기용)가 바뀌었음을 알린다 */
  | { type: "runner_state" }
  /** 실제로 쓰는 모델(SDK init 등)이 바뀌었음을 알린다. 하네스는 상태 줄·`/model`에 보인다 */
  | { type: "model_reported"; model: string };

/** 화면이 받는 이벤트 */
export type HarnessEvent =
  | { type: "session_start"; sessionId: string; runner: string; model: string }
  /** images: 함께 보낸 그림의 저장 경로 */
  | { type: "input"; entryId: string; text: string; source: "human" | "injected"; images?: string[] }
  | Exclude<RunnerEvent, { type: "turn_end" | "runner_state" | "model_reported" }>
  | { type: "todo_update"; items: { text: string; status: TodoStatus }[] }
  | {
      type: "turn_result";
      usage: TokenUsage;
      model: string;
      costUsd: number;
      totalCostUsd: number;
      isError: boolean;
      errorMessage?: string;
      /** 실행기 turn_end의 모델별 사용량(서브에이전트·압축 포함). 없으면 본 대화 토큰으로만 추정한 것이다 */
      usageByModel?: UsageByModel;
    }
  | { type: "permission_mode"; mode: PermissionMode }
  | { type: "history"; entries: RecordEntry[] }
  /** 이 세션이 이어받은 글. 연결할 때(`history` 다음) 한 번 낸다 */
  | { type: "carry_over"; carryOver: CarryOver }
  /** resumable: 기록 파일이 만들어져 `--resume`으로 이어갈 수 있는 세션인지 */
  | { type: "session_closed"; sessionId: string; totalCostUsd: number; resumable: boolean };
