/** Claude Agent SDK 실행기 (spec 3절). 하네스의 `Runner` 계약을 SDK `query()`로 지킨다. */
import { readFile as readFileFromDisk } from "node:fs/promises";
import { basename } from "node:path";
import type {
  CanUseTool,
  HookCallbackMatcher,
  HookEvent,
  McpServerConfig,
  ModelInfo,
  Options,
  PermissionMode as SdkPermissionMode,
  PermissionResult,
  SDKMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import type { ContentBlockParam } from "@anthropic-ai/sdk/resources";
import { AsyncQueue } from "../../asyncQueue.js";
import type { PermissionMode, RunnerEvent, UsageByModel } from "../../harness/events.js";
import { isRecord } from "../../harness/guards.js";
import type {
  ModelOption,
  Runner,
  RunnerConfig,
  RunnerOpenParams,
  RunnerSession,
  RunnerState,
  InputImage,
  UserInput,
} from "../../harness/runner.js";
import { summarizeToolInput } from "../../harness/toolSummary.js";
import { createEventMapper, readUsageByModel, type EventMapper } from "./events.js";
import { createSdkHooks } from "./hooks.js";
import { HARNESS_SERVER_NAME, createHarnessMcpServer, displayToolName, sdkToolName } from "./tools.js";

/** 실행기가 쓰는 query 기능만 추린 타입. SDK의 Query도 이 타입을 만족한다. */
export type SdkQuery = AsyncIterable<SDKMessage> & {
  interrupt(): Promise<unknown>;
  setModel(model?: string): Promise<void>;
  supportedModels(): Promise<ModelInfo[]>;
  setPermissionMode(mode: SdkPermissionMode): Promise<void>;
};

export type QueryFn = (params: { prompt: AsyncIterable<SDKUserMessage>; options: Options }) => SdkQuery;

export interface ClaudeSdkRunnerDeps {
  queryFn: QueryFn;
  /** API 키(env)·includePartialMessages 등 연결마다 같은 옵션. settingSources는 실행기가 항상 빈 목록으로 덮는다 */
  baseOptions: Options;
  /** 입력의 그림 파일 읽기. 기본은 디스크에서 읽는다 */
  readFile?: ReadFile;
  /**
   * 연결(처음·재연결)마다 불러 SDK `options.env`로 쓴다(baseOptions의 env를 대체한다). API 키를 바꾸면 다음 연결부터
   * 새 키를 쓰게 하기 위해서다. 없으면 baseOptions의 env를 그대로 쓴다
   */
  env?: () => Promise<Record<string, string | undefined>>;
}

type ReadFile = (path: string) => Promise<Buffer | Uint8Array>;

export const CLAUDE_SDK_RUNNER_ID = "claude-sdk";
export const IMAGE_READ_FAILED_PREFIX = "그림을 읽지 못해 보내지 않았어요: ";

/** 하네스 도구(ask_user·submit_plan·update_todos)가 대신하는 SDK 내장 도구 */
const ALWAYS_DISABLED_TOOLS: readonly string[] = ["AskUserQuestion", "ExitPlanMode", "TodoWrite"];
const CONNECTION_ENDED_MESSAGE = "SDK 연결이 종료되었습니다";
const CLOSED_MESSAGE = "세션이 이미 종료되었습니다";
/** SDK가 사람 입력으로 표시하는 UserPromptSubmit `source`. 없으면(필드 도입 전) 사람 입력으로 본다 */
const HUMAN_SDK_SOURCES: readonly (string | undefined)[] = [undefined, "user", "sdk"];
/** SDK init의 MCP 서버 상태 중 연결 실패 */
const MCP_FAILED_STATUS = "failed";

export function mcpFailedMessage(name: string): string {
  return `MCP 서버 ${name}에 연결하지 못했습니다`;
}

export const MCP_NAME_TAKEN_MESSAGE = `MCP 서버 ${HARNESS_SERVER_NAME}는 하네스 도구 서버와 이름이 겹쳐 쓰지 않습니다`;

type SdkHooks = Partial<Record<HookEvent, HookCallbackMatcher[]>>;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function hasImages(images: InputImage[] | undefined): images is InputImage[] {
  return images !== undefined && images.length > 0;
}

/** SDK에 보내는 글. 그림이 있는데 글이 비었으면 text 블록을 넣지 않으므로(API가 빈 블록을 거절한다) 빈 글이다 */
function sentTextOf({ text, images }: UserInput): string {
  return hasImages(images) && text.trim() === "" ? "" : text;
}

async function toImageBlock(image: InputImage, readFile: ReadFile) {
  let bytes: Buffer | Uint8Array;
  try {
    bytes = await readFile(image.path);
  } catch (error) {
    throw new Error(`${IMAGE_READ_FAILED_PREFIX}${basename(image.path)}`, { cause: error });
  }
  const data = Buffer.from(bytes).toString("base64");
  return { type: "image" as const, source: { type: "base64" as const, media_type: image.mediaType, data } };
}

async function toContentBlocks(images: InputImage[], text: string, readFile: ReadFile): Promise<ContentBlockParam[]> {
  const blocks: ContentBlockParam[] = [];
  // 차례로 읽어 실패하면 첫 그림 하나만 알린다.
  for (const image of images) blocks.push(await toImageBlock(image, readFile));
  if (text !== "") blocks.push({ type: "text", text });
  return blocks;
}

/** 그림이 있으면 그림 블록 뒤에 글 블록을 둔 배열, 없으면 글 하나. 그림을 읽지 못하면 던진다 */
export async function toUserMessage(input: UserInput, readFile: ReadFile): Promise<SDKUserMessage> {
  const text = sentTextOf(input);
  const content = hasImages(input.images) ? await toContentBlocks(input.images, text, readFile) : text;
  return { type: "user", message: { role: "user", content }, parent_tool_use_id: null };
}

/** 하네스 모드 중 SDK에 넘기는 것은 auto뿐이다. 나머지(bypass 포함) 판단은 canUseTool이 한다. */
function sdkModeOf(mode: PermissionMode): SdkPermissionMode {
  return mode === "auto" ? "auto" : "default";
}

/** 이 실행기가 앞서 돌려준 상태에서 SDK 세션 id를 꺼낸다. 다른 실행기의 상태면 undefined. */
function resumeIdOf(state: RunnerState | undefined): string | undefined {
  if (state?.runnerId !== CLAUDE_SDK_RUNNER_ID || !isRecord(state.value)) return undefined;
  const { sdkSessionId } = state.value;
  return typeof sdkSessionId === "string" ? sdkSessionId : undefined;
}

/**
 * 이어가기 상태에 저장한 modelUsage 누적값(비용 차이의 기준). 새 대화는 0부터라 빈 객체,
 * 이어가기인데 저장한 값이 없으면 undefined(첫 result는 저장된 누적값을 싣고 와 기준을 모른다).
 */
function modelUsageBaselineOf(state: RunnerState | undefined): UsageByModel | undefined {
  if (resumeIdOf(state) === undefined) return {};
  return isRecord(state?.value) ? readUsageByModel(state.value.modelUsage) : undefined;
}

/** 연결을 열지 못해(env 읽기 실패 등) 그 연결에 보낸 조작이 실패했다. 연결이 끊긴 처리가 오류를 알린다 */
class ConnectionOpenError extends Error {
  constructor(cause: unknown) {
    super(errorText(cause), { cause });
    this.name = "ConnectionOpenError";
  }
}

/**
 * 아직 열리지 않은 query를 기다렸다가 넘기는 query. env를 읽는 동안에도 세션이 query를 쥐고 있게 한다.
 * 열기가 실패하면 반복이 그 오류로 던져 연결이 끊긴 것으로 처리되고, 기다리던 조작은 `ConnectionOpenError`로 던진다
 */
function deferredQuery(ready: Promise<SdkQuery>): SdkQuery {
  const control = ready.catch((error: unknown) => {
    throw new ConnectionOpenError(error);
  });
  // 조작을 하나도 보내지 않았을 때 처리되지 않은 거절이 되지 않게 한다
  control.catch(() => undefined);
  return {
    async *[Symbol.asyncIterator]() {
      yield* await ready;
    },
    interrupt: async () => (await control).interrupt(),
    setModel: async (model) => (await control).setModel(model),
    supportedModels: async () => (await control).supportedModels(),
    setPermissionMode: async (mode) => (await control).setPermissionMode(mode),
  };
}

const CLOSED_BEFORE_CONNECT_MESSAGE = "연결하기 전에 세션이 닫혔습니다";

/** 같은 지점은 baseOptions 훅을 먼저 두고 하네스 훅을 뒤에 붙인다. */
function mergeHooks(base: SdkHooks | undefined, harness: SdkHooks): SdkHooks {
  const merged: SdkHooks = { ...base };
  for (const point of Object.keys(harness) as HookEvent[]) {
    merged[point] = [...(base?.[point] ?? []), ...(harness[point] ?? [])];
  }
  return merged;
}

/** 한 실행기에서 연 세션들이 함께 쓰는 상태 */
interface RunnerShared {
  /** 이미 낸 한 번만 안내 */
  notified: Set<string>;
}

/**
 * 하나의 `query()`를 streaming input mode로 유지한다. 입력은 한 번에 한 턴이고, 턴 중 입력 보관은 하네스 몫이다.
 * 연결이 끊기면 SDK 세션 id로 한 번 다시 연결하고, 다시 끊기거나 id를 모르면 이벤트를 끝낸다.
 */
class ClaudeSdkSession implements RunnerSession {
  private readonly eventQueue = new AsyncQueue<RunnerEvent>();
  readonly events: AsyncIterable<RunnerEvent> = this.eventQueue;

  private input = new AsyncQueue<SDKUserMessage>();
  private query: SdkQuery;
  private mapper: EventMapper = createEventMapper();
  private busy = false;
  /** 입력을 SDK에 실제로 넣은 뒤 turn_end 전까지. busy는 넣기 전(모드 변경 대기)도 포함한다 */
  private turnInFlight = false;
  private closed = false;
  private sdkSessionId: string | undefined;
  /** 마지막 result의 modelUsage 누적값. 다시 연결할 때와 이어가기 상태에 쓴다 */
  private modelUsageBaseline: UsageByModel | undefined;
  /** 요청한 모델. 연결(재연결 포함)마다 SDK 옵션에 넣는다 */
  private model: string | undefined;
  /** SDK init이 보고한 실제 모델 */
  private reportedModel: string | undefined;
  /** 지금 연결의 SDK 권한 모드 */
  private sdkMode: SdkPermissionMode = "default";
  /** 마지막으로 보낸 입력. UserPromptSubmit 훅이 사람 입력인지 가린다 */
  private lastSent: UserInput | undefined;
  /** SDK 훅 입력에서 본 마지막 SDK 세션 JSONL 경로 */
  private lastTranscriptPath: string | undefined;
  /** 모드 변경과 입력 전달을 순서대로 처리하는 대기 사슬. 앞 입력이 모드 변경을 기다리면 뒤 입력도 기다린다 */
  private pending: Promise<void> = Promise.resolve();
  /** 지금 연결의 하네스 구성. 다시 연결할 때 `reconnectConfig`로 바꾼다 */
  private config: RunnerConfig;
  /** 그림 읽기·모드 변경을 기다리며 아직 SDK에 넣지 않은 입력. interrupt하면 취소 표시를 한다 */
  private waitingDelivery: { cancelled: boolean } | undefined;
  /** 이 연결에서 이미 알린 연결 실패 MCP 서버 */
  private warnedMcpServers = new Set<string>();

  constructor(
    private readonly deps: ClaudeSdkRunnerDeps,
    private readonly params: RunnerOpenParams,
    private readonly shared: RunnerShared,
  ) {
    this.sdkSessionId = resumeIdOf(params.resume);
    this.modelUsageBaseline = modelUsageBaselineOf(params.resume);
    this.model = params.model;
    this.config = params.config;
    this.query = this.connect(this.sdkSessionId, false);
  }

  send(input: UserInput): void {
    if (this.closed) return;
    this.lastSent = input;
    this.deliver(input);
  }

  async interrupt(): Promise<void> {
    if (!this.busy || this.closed) return;
    // 아직 SDK에 넣지 않았으면 넣지 않고 끝낸다(멈출 SDK 턴이 없다)
    if (!this.turnInFlight && this.waitingDelivery !== undefined) {
      this.waitingDelivery.cancelled = true;
      return;
    }
    try {
      await this.query.interrupt();
    } catch (error) {
      // 연결이 막 끊긴 순간에는 interrupt가 실패할 수 있다. 던지지 않고 알리기만 한다.
      this.emit({ type: "error", message: `중단 요청 실패: ${errorText(error)}` });
    }
  }

  permissionModeChanged(): void {
    if (this.closed) return;
    this.enqueue(async () => {
      const ok = await this.applyPermissionMode();
      // auto에서 못 벗어나면 SDK가 canUseTool 없이 도구를 쓸 수 있다. 진행 중 턴을 멈춘다.
      if (!ok && this.turnInFlight) await this.interrupt();
    });
  }

  async compact(instruction?: string): Promise<void> {
    if (this.closed) return;
    const trimmed = instruction?.trim() ?? "";
    this.deliver({ text: trimmed === "" ? "/compact" : `/compact ${trimmed}`, source: "injected" });
  }

  async setModel(model: string): Promise<void> {
    if (this.closed) throw new Error(CLOSED_MESSAGE);
    await this.query.setModel(model);
    this.model = model;
  }

  async listModels(): Promise<ModelOption[]> {
    if (this.closed) throw new Error(CLOSED_MESSAGE);
    const models = await this.query.supportedModels();
    return models.map((model) => ({ id: model.value, label: model.displayName, description: model.description }));
  }

  state(): RunnerState | undefined {
    if (this.sdkSessionId === undefined) return undefined;
    const baseline = this.modelUsageBaseline;
    const hasBaseline = baseline !== undefined && Object.keys(baseline).length > 0;
    return {
      runnerId: CLAUDE_SDK_RUNNER_ID,
      value: { sdkSessionId: this.sdkSessionId, ...(hasBaseline ? { modelUsage: baseline } : {}) },
    };
  }

  transcriptPath(): string | undefined {
    return this.lastTranscriptPath;
  }

  async close(): Promise<void> {
    this.finish();
  }

  private finish(): void {
    if (this.closed) return;
    this.closed = true;
    this.input.close();
    this.eventQueue.close();
  }

  private emit(event: RunnerEvent): void {
    this.eventQueue.push(event);
  }

  /** 작업 하나가 던져도 사슬이 끊기지 않게 error로 알리고 다음 작업으로 넘어간다. close 뒤 작업은 건너뛴다. */
  private enqueue(task: () => Promise<void>): void {
    this.pending = this.pending
      .then(async () => {
        if (!this.closed) await task();
      })
      .catch((error: unknown) => {
        this.emit({ type: "error", message: errorText(error) });
      });
  }

  /** 그림을 읽고, 하네스 모드가 auto에 들어가거나 나왔으면 SDK 모드를 먼저 바꾼 뒤 입력을 보낸다. */
  private deliver(input: UserInput): void {
    this.busy = true;
    const queue = this.input;
    const delivery = { cancelled: false };
    this.waitingDelivery = delivery;
    this.enqueue(async () => {
      try {
        await this.deliverNow(input, queue, delivery);
      } finally {
        if (this.waitingDelivery === delivery) this.waitingDelivery = undefined;
      }
    });
  }

  private async deliverNow(input: UserInput, queue: AsyncQueue<SDKUserMessage>, delivery: { cancelled: boolean }): Promise<void> {
    let message: SDKUserMessage;
    try {
      message = await toUserMessage(input, this.deps.readFile ?? readFileFromDisk);
    } catch (error) {
      // 그사이 연결이 끊겼으면 턴은 이미 닫혔다.
      if (this.closed || queue !== this.input) return;
      this.busy = false;
      this.emit({ type: "error", message: errorText(error) });
      this.emitFailedTurnEnd();
      return;
    }
    const ok = await this.applyPermissionMode();
    if (this.closed || queue !== this.input) return;
    if (delivery.cancelled) {
      // 넣기 전에 중단했다. 턴을 닫아 하네스가 다음 입력을 받게 한다
      this.busy = false;
      this.emitFailedTurnEnd();
      return;
    }
    if (ok) {
      this.turnInFlight = true;
      queue.push(message);
      return;
    }
    // auto에서 못 벗어났으면 보내지 않는다. 다음 입력 때 다시 시도한다.
    this.busy = false;
    this.emitFailedTurnEnd();
  }

  /**
   * SDK 모드를 하네스 모드에 맞춘다. 실패하면 error를 내고 SDK 모드는 그대로 둔다.
   * 돌려주는 값은 계속 진행해도 안전한지: auto로 들어가다 실패하면 SDK가 default에 남아 안전하고,
   * auto에서 나오다 실패하면 SDK가 canUseTool 없이 도구를 쓸 수 있어 안전하지 않다.
   */
  private async applyPermissionMode(): Promise<boolean> {
    const wanted = sdkModeOf(this.params.permissionMode());
    if (wanted === this.sdkMode) return true;
    const query = this.query;
    try {
      await query.setPermissionMode(wanted);
      if (query === this.query) this.sdkMode = wanted;
      return true;
    } catch (error) {
      // 연결을 열지 못했으면 끊긴 처리가 그 오류를 한 줄로 알린다. 열리지 않은 연결은 도구를 쓸 수 없어 안전하다
      if (error instanceof ConnectionOpenError) return true;
      this.emit({ type: "error", message: `권한 모드를 바꾸지 못했습니다: ${errorText(error)}` });
      return wanted === "auto";
    }
  }

  /**
   * 턴을 실패로 닫아 하네스가 다음 입력을 받게 한다. 오류 문구는 앞의 error 이벤트가 알린다.
   * 연결이 끊겨 닫을 때만 disconnected를 붙인다(하네스가 보관한 입력을 버린다).
   */
  private emitFailedTurnEnd(disconnected = false): void {
    this.emit({
      type: "turn_end",
      usage: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 },
      model: this.reportedModel ?? this.model ?? "",
      isError: true,
      ...(disconnected ? { disconnected: true as const } : {}),
    });
  }

  /** 입력 대기열(`this.input`)은 부르는 쪽이 새로 만들어 둔다. 재연결 구성을 기다리는 동안 온 입력이 새 연결로 가게 하기 위해서다 */
  private connect(resume: string | undefined, hasReconnected: boolean): SdkQuery {
    this.warnedMcpServers = new Set();
    this.mapper = createEventMapper({ modelUsageBaseline: this.modelUsageBaseline });
    this.sdkMode = sdkModeOf(this.params.permissionMode());
    const prompt = this.input;
    const options = this.buildOptions(resume);
    const { env } = this.deps;
    const query =
      env === undefined
        ? this.deps.queryFn({ prompt, options })
        : deferredQuery(
            env().then((values) => {
              // 닫힌 세션은 SDK 하위 프로세스를 띄우지 않는다. 이 오류는 consume이 닫힌 세션이라 무시한다
              if (this.closed) throw new Error(CLOSED_BEFORE_CONNECT_MESSAGE);
              return this.deps.queryFn({ prompt, options: { ...options, env: values } });
            }),
          );
    this.query = query;
    void this.consume(query, hasReconnected);
    return query;
  }

  private buildOptions(resume: string | undefined): Options {
    const base = this.deps.baseOptions;
    const { config } = this;
    const allowedTools = [...(base.allowedTools ?? []), ...config.tools.map((tool) => sdkToolName(tool.name))];
    const mcpServers: Record<string, McpServerConfig> = { ...base.mcpServers, ...config.mcpServers };
    if (config.tools.length > 0) {
      if (HARNESS_SERVER_NAME in config.mcpServers) this.noticeOnce(MCP_NAME_TAKEN_MESSAGE);
      // 연결마다 새 인스턴스: SDK가 서버 인스턴스를 그 연결의 transport에 묶는다.
      mcpServers[HARNESS_SERVER_NAME] = createHarnessMcpServer(config.tools);
    }
    const hooks = createSdkHooks({
      sessionId: this.params.sessionId,
      callbacks: this.params.callbacks,
      promptSource: (prompt, sdkSource) => this.promptSource(prompt, sdkSource),
      permissionMode: this.params.permissionMode,
      onTranscriptPath: (path) => {
        this.lastTranscriptPath = path;
      },
    });
    return {
      ...base,
      cwd: this.params.cwd,
      ...(this.model === undefined ? {} : { model: this.model }),
      permissionMode: this.sdkMode,
      systemPrompt:
        config.systemAppend === ""
          ? { type: "preset", preset: "claude_code" }
          : { type: "preset", preset: "claude_code", append: config.systemAppend },
      disallowedTools: [...(base.disallowedTools ?? []), ...ALWAYS_DISABLED_TOOLS, ...config.disabledBuiltinTools],
      ...(allowedTools.length === 0 ? {} : { allowedTools }),
      ...(Object.keys(mcpServers).length === 0 ? {} : { mcpServers }),
      hooks: mergeHooks(base.hooks, hooks),
      // Claude Code 설정(~/.claude·프로젝트 .claude)은 SDK가 읽지 않는다. 하네스가 구성으로 넘긴다(spec 2 7절).
      settingSources: [],
      // 구성이 원할 때만(GUI) 생각 요약을 받는다. 터미널은 넘기지 않아 SDK 기본 동작을 쓴다.
      ...(config.thinkingSummary === true ? { thinking: { type: "adaptive", display: "summarized" } } : {}),
      ...(config.builtinTools === undefined ? {} : { tools: config.builtinTools }),
      ...(resume === undefined ? {} : { resume }),
      canUseTool: this.canUseTool,
    };
  }

  /**
   * SDK `source`가 system·wakeup 등 기계 입력이면 injected.
   * 그다음 이 실행기가 보낸 글(`sentTextOf`)과 같으면 그 입력의 source를 쓴다. 글을 그대로 보내고 SDK d.ts의
   * `prompt`에 변형 설명이 없어, 이 prompt를 사용자가 쓴 글 그대로 다룬다.
   * 같지 않은 글(subagent 보고·작업 알림, 실행기가 만든 `/compact` 등)은 injected다.
   */
  private promptSource(prompt: string, sdkSource: string | undefined): UserInput["source"] {
    if (!HUMAN_SDK_SOURCES.includes(sdkSource)) return "injected";
    const sent = this.lastSent;
    if (sent === undefined || sentTextOf(sent) !== prompt) return "injected";
    this.lastSent = undefined;
    return sent.source;
  }

  private async consume(query: SdkQuery, hasReconnected: boolean): Promise<void> {
    try {
      for await (const message of query) {
        if (this.query !== query) return;
        this.handleMessage(message);
      }
      if (!this.closed && this.query === query) this.handleConnectionLost(new Error(CONNECTION_ENDED_MESSAGE), hasReconnected);
    } catch (error) {
      if (!this.closed && this.query === query) this.handleConnectionLost(error, hasReconnected);
    }
  }

  private handleMessage(message: SDKMessage): void {
    if (message.type === "system" && message.subtype === "init") {
      if (message.model !== this.reportedModel) {
        this.reportedModel = message.model;
        this.emit({ type: "model_reported", model: message.model });
      }
      if (message.session_id !== this.sdkSessionId) {
        this.sdkSessionId = message.session_id;
        this.emit({ type: "runner_state" });
      }
      this.warnFailedMcpServers(message.mcp_servers ?? []);
    }
    let events: RunnerEvent[];
    try {
      events = this.mapper.map(message);
    } catch (error) {
      // 메시지 하나를 못 읽은 것은 연결이 끊긴 것이 아니다. 알리고 다음 메시지를 받는다.
      this.emit({ type: "error", message: `SDK 메시지를 읽지 못했습니다: ${errorText(error)}` });
      // 턴 끝(result)을 못 읽었으면 턴을 실패로 닫아야 하네스가 다음 입력을 받는다.
      if (message.type === "result") {
        this.busy = false;
        this.turnInFlight = false;
        this.emitFailedTurnEnd();
      }
      return;
    }
    for (const event of events) {
      if (event.type === "turn_end") {
        this.busy = false;
        this.turnInFlight = false;
      }
      this.emit(event);
    }
    if (message.type === "result") this.updateModelUsageBaseline();
  }

  /** 실행기(앱 수명) 동안 같은 문구는 한 번만 내는 안내. 연결·세션마다 같은 구성 문제를 되풀이하지 않는다 */
  private noticeOnce(text: string): void {
    if (this.shared.notified.has(text)) return;
    this.shared.notified.add(text);
    this.emit({ type: "notice", text });
  }

  /** 연결에 실패한 MCP 서버마다 안내 한 줄. 나머지 서버로 계속하므로 error가 아니다. 연결마다 서버당 한 번 */
  private warnFailedMcpServers(servers: readonly { name: string; status: string }[]): void {
    for (const server of servers) {
      if (server.status !== MCP_FAILED_STATUS || this.warnedMcpServers.has(server.name)) continue;
      this.warnedMcpServers.add(server.name);
      this.emit({ type: "notice", text: mcpFailedMessage(server.name) });
    }
  }

  /** 누적값이 바뀌었으면 이어가기 상태에 담도록 알린다 */
  private updateModelUsageBaseline(): void {
    const totals = this.mapper.modelUsageTotals();
    if (totals === this.modelUsageBaseline) return;
    this.modelUsageBaseline = totals;
    if (this.sdkSessionId !== undefined) this.emit({ type: "runner_state" });
  }

  /** 턴 중이었으면 isError turn_end로 턴을 닫아 하네스가 다음 입력을 받게 한다. */
  private handleConnectionLost(error: unknown, hasReconnected: boolean): void {
    const wasBusy = this.busy;
    this.busy = false;
    this.turnInFlight = false;
    this.emit({ type: "error", message: errorText(error) });
    if (wasBusy) this.emitFailedTurnEnd(true);
    const sdkSessionId = this.sdkSessionId;
    if (hasReconnected || sdkSessionId === undefined) {
      this.finish();
      return;
    }
    // 새 입력 대기열을 바로 만들어, 구성을 기다리는 동안 온 입력(대기 사슬에서 이 작업 뒤에 놓인다)이 새 연결로 가게 한다.
    this.input = new AsyncQueue<SDKUserMessage>();
    const { reconnectConfig } = this.params.callbacks;
    if (reconnectConfig === undefined) {
      this.connect(sdkSessionId, true);
      return;
    }
    this.enqueue(async () => {
      try {
        this.config = await reconnectConfig();
      } catch (error) {
        this.emit({ type: "error", message: `다시 연결할 구성을 읽지 못했습니다: ${errorText(error)}` });
      }
      if (!this.closed) this.connect(sdkSessionId, true);
    });
  }

  private readonly canUseTool: CanUseTool = async (toolName, input, options): Promise<PermissionResult> => {
    const name = displayToolName(toolName);
    const agentId = this.mapper.agentOf(options.toolUseID);
    const decision = await this.params.callbacks.canUseTool({
      toolName: name,
      toolUseId: options.toolUseID,
      input,
      summary: summarizeToolInput(name, input),
      signal: options.signal,
      ...(agentId === undefined ? {} : { agentId }),
    });
    return decision.behavior === "allow"
      ? { behavior: "allow", updatedInput: decision.updatedInput ?? input }
      : { behavior: "deny", message: decision.message };
  };
}

/** Claude Agent SDK 실행기. 이어가기 상태는 `{ sdkSessionId }`다. */
export function createClaudeSdkRunner(deps: ClaudeSdkRunnerDeps): Runner {
  const shared: RunnerShared = { notified: new Set() };
  return {
    id: CLAUDE_SDK_RUNNER_ID,
    limits: [],
    open: (params) => new ClaudeSdkSession(deps, params, shared),
  };
}
