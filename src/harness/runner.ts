/** `Runner` 계약 (spec 3절). 하네스와 실행기 사이의 경계. */
import type { PermissionMode, RunnerEvent } from "./events.js";
import type { HookInput, HookOutcome, HookPoint } from "./hooks.js";
import type { HarnessTool } from "./tools.js";

/** 이 실행기가 못 지키는 계약 항목 (제한 실행기용) */
export type RunnerLimit = { item: string; note: string };

/** 실행기가 정한 이어가기 상태. 하네스는 내용을 해석하지 않는다. */
export type RunnerState = { runnerId: string; value: unknown };

/** 앱이 넣은 입력의 종류. `source`가 injected일 때만 붙인다 */
export type InjectedTag = "carrySummary" | "handoff" | "greeting";

/** 입력에 싣는 그림 파일. 준비할 때 png나 jpeg로 저장한다 */
export type InputImage = { path: string; mediaType: "image/png" | "image/jpeg" };

export type UserInput = {
  text: string;
  source: "human" | "injected";
  /** GUI만 넘긴다. 터미널은 넘기지 않는다 */
  images?: InputImage[];
  tag?: InjectedTag;
};

export type ModelOption = { id: string; label: string; description?: string };

export type ToolPermissionRequest = {
  toolName: string;
  toolUseId: string;
  input: Record<string, unknown>;
  summary: string;
  agentId?: string;
  signal?: AbortSignal;
};

/** allow의 `updatedInput`이 있으면 실행기는 그 입력으로 도구를 실행한다(PermissionRequest 훅이 바꾼 입력) */
export type ToolPermissionDecision =
  | { behavior: "allow"; updatedInput?: Record<string, unknown> }
  | { behavior: "deny"; message: string };

/** 실행기가 붙일 외부 MCP 서버. 하네스 도구는 여기가 아니라 `tools`로 넘긴다. 자세한 모양은 spec 2에서 정한다 */
export type McpServerSpec =
  | { type?: "stdio"; command: string; args?: string[]; env?: Record<string, string> }
  | { type: "sse"; url: string; headers?: Record<string, string> }
  | { type: "http"; url: string; headers?: Record<string, string> };

export interface RunnerConfig {
  systemAppend: string;
  tools: HarnessTool[];
  mcpServers: Record<string, McpServerSpec>;
  disabledBuiltinTools: string[];
  /** 있으면 이 내장 도구만 쓴다 */
  builtinTools?: string[];
  /** 참이면 실행기가 생각 요약을 받아 thinking_delta로 낸다(GUI 혼잣말). 없으면 실행기 기본 동작 */
  thinkingSummary?: boolean;
}

export interface RunnerCallbacks {
  canUseTool(request: ToolPermissionRequest): Promise<ToolPermissionDecision>;
  hook(point: HookPoint, input: HookInput): Promise<HookOutcome>;
  /** 그 지점 처리기들의 시간 제한(ms). 실행기가 자기 훅 시간 제한에 넣는다. 분배기 `timeoutMs`를 잇는다 */
  hookTimeoutMs?(point: HookPoint): number | undefined;
  /**
   * 실행기가 끊긴 연결을 스스로 다시 열기 전에 부른다. 돌려준 구성으로 다시 연다(spec 2 3절: 재연결 때도 구성을 다시 읽는다).
   * 없으면 open 때의 구성을 그대로 쓴다
   */
  reconnectConfig?(): Promise<RunnerConfig>;
}

export interface RunnerOpenParams {
  /** 하네스 세션 id. 훅 입력에 넣는다 */
  sessionId: string;
  cwd: string;
  model?: string;
  config: RunnerConfig;
  /** 하네스 모드. SDK 실행기가 `auto`를 넘기기 위해 읽는다 */
  permissionMode: () => PermissionMode;
  resume?: RunnerState;
  callbacks: RunnerCallbacks;
}

export interface RunnerSession {
  readonly events: AsyncIterable<RunnerEvent>;
  /** 한 번에 한 턴. 턴 중 입력 보관은 하네스 세션이 한다 */
  send(input: UserInput): void;
  interrupt(): Promise<void>;
  /** 하네스가 권한 모드를 바꾼 뒤 부른다. 실행기는 `permissionMode()`를 다시 읽어 바로 반영한다 */
  permissionModeChanged(): void;
  compact(instruction?: string): Promise<void>;
  setModel(model: string): Promise<void>;
  listModels(): Promise<ModelOption[]>;
  state(): RunnerState | undefined;
  /** 실행기 자신의 기록 파일 경로(훅 입력 `transcriptPath`). 없거나 아직 모르면 undefined */
  transcriptPath(): string | undefined;
  close(): Promise<void>;
}

export interface Runner {
  readonly id: string;
  readonly limits: RunnerLimit[];
  open(params: RunnerOpenParams): RunnerSession;
}
