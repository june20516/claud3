import type {
  CanUseTool,
  HookCallbackMatcher,
  ModelInfo,
  Options,
  PermissionMode as SdkPermissionMode,
  SDKMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, it, vi, type Mock } from "vitest";
import type { PermissionMode, RunnerEvent } from "../src/harness/events.js";
import type { InputImage, RunnerCallbacks, RunnerConfig, RunnerOpenParams, RunnerState } from "../src/harness/runner.js";
import type { HarnessTool } from "../src/harness/tools.js";
import {
  IMAGE_READ_FAILED_PREFIX,
  createClaudeSdkRunner,
  toUserMessage,
  type ClaudeSdkRunnerDeps,
  type QueryFn,
} from "../src/runner/claudeSdk/runner.js";

interface FakeCall {
  options: Options;
  prompts: string[];
  contents: SDKUserMessage["message"]["content"][];
  interrupt: Mock<() => Promise<void>>;
  setModel: Mock<(model?: string) => Promise<void>>;
  supportedModels: Mock<() => Promise<ModelInfo[]>>;
  setPermissionMode: Mock<(mode: SdkPermissionMode) => Promise<void>>;
}

const MODEL_LIST = [{ value: "opus", displayName: "Opus", description: "d" }] as ModelInfo[];

function sdkMessage(partial: Record<string, unknown>): SDKMessage {
  return { uuid: "u", session_id: "s1", parent_tool_use_id: null, ...partial } as unknown as SDKMessage;
}

function initMessage(sessionId: string, model: string): SDKMessage {
  return sdkMessage({ type: "system", subtype: "init", session_id: sessionId, model, apiKeySource: "ANTHROPIC_API_KEY" });
}

function resultMessage(): SDKMessage {
  return sdkMessage({ type: "result", subtype: "success", is_error: false, result: "ok", total_cost_usd: 0.01 });
}

function usageOf(input: number, output: number) {
  return { input, output, cacheRead: 0, cacheWrite: 0, webSearchRequests: 0 };
}

/** query 안 누적 modelUsage를 실은 result */
function modelUsageResult(input: number, output: number): SDKMessage {
  return sdkMessage({
    type: "result",
    subtype: "success",
    is_error: false,
    result: "ok",
    total_cost_usd: 0,
    modelUsage: {
      opus: {
        inputTokens: input,
        outputTokens: output,
        cacheReadInputTokens: 0,
        cacheCreationInputTokens: 0,
        webSearchRequests: 0,
        costUSD: 0,
        contextWindow: 1,
        maxOutputTokens: 1,
      },
    },
  });
}

/** 입력 하나마다 init, (추가 메시지), result를 돌려주는 가짜 SDK. */
class FakeSdk {
  readonly calls: FakeCall[] = [];
  sessionId = "s1";
  extraMessages: SDKMessage[] = [];
  /** 다음 턴 한 번만 기본 result 대신 낼 메시지 */
  nextResult: SDKMessage | undefined;
  private holdResult: Promise<void> | undefined;
  private releaseResult: (() => void) | undefined;
  private throwOnNextInput: Error | undefined;
  private endOnNextInput = false;

  hold(): void {
    this.holdResult = new Promise((resolve) => {
      this.releaseResult = resolve;
    });
  }

  release(): void {
    this.releaseResult?.();
    this.holdResult = undefined;
  }

  failOnNextInput(error: Error): void {
    this.throwOnNextInput = error;
  }

  endOnNext(): void {
    this.endOnNextInput = true;
  }

  get last(): FakeCall {
    const call = this.calls.at(-1);
    if (!call) throw new Error("query가 열리지 않았습니다");
    return call;
  }

  readonly queryFn: QueryFn = ({ prompt, options }) => {
    // init이 보고하는 모델. 실제 SDK처럼 setModel 뒤에는 바뀐 모델을 보고한다.
    let model = options.model ?? "m";
    const call: FakeCall = {
      options,
      prompts: [],
      contents: [],
      interrupt: vi.fn(async () => {}),
      setModel: vi.fn(async (next?: string) => {
        model = next ?? "m";
      }),
      supportedModels: vi.fn(async () => MODEL_LIST),
      setPermissionMode: vi.fn(async () => {}),
    };
    this.calls.push(call);
    const sdk = this;
    async function* run(): AsyncGenerator<SDKMessage, void> {
      for await (const message of prompt) {
        call.prompts.push(String(message.message.content));
        call.contents.push(message.message.content);
        if (sdk.throwOnNextInput) {
          const error = sdk.throwOnNextInput;
          sdk.throwOnNextInput = undefined;
          throw error;
        }
        if (sdk.endOnNextInput) {
          sdk.endOnNextInput = false;
          return;
        }
        yield initMessage(options.resume ?? sdk.sessionId, model);
        yield* sdk.extraMessages;
        if (sdk.holdResult) await sdk.holdResult;
        const result = sdk.nextResult ?? resultMessage();
        sdk.nextResult = undefined;
        yield result;
      }
    }
    return Object.assign(run(), {
      interrupt: call.interrupt,
      setModel: call.setModel,
      supportedModels: call.supportedModels,
      setPermissionMode: call.setPermissionMode,
    });
  };
}

const ASK_TOOL: HarnessTool = {
  name: "ask_user",
  description: "묻는다",
  inputSchema: { type: "object", properties: {} },
  handler: async () => ({ text: "답" }),
};

function baseConfig(overrides: Partial<RunnerConfig> = {}): RunnerConfig {
  return {
    systemAppend: "# 인격",
    tools: [ASK_TOOL],
    mcpServers: {},
    disabledBuiltinTools: ["WebSearch"],
    ...overrides,
  };
}

interface SetupOptions {
  config?: Partial<RunnerConfig>;
  baseOptions?: Options;
  mode?: PermissionMode;
  resume?: RunnerState;
  model?: string;
  callbacks?: Partial<RunnerCallbacks>;
  readFile?: ClaudeSdkRunnerDeps["readFile"];
  env?: ClaudeSdkRunnerDeps["env"];
}

function setup(options: SetupOptions = {}) {
  const sdk = new FakeSdk();
  let mode: PermissionMode = options.mode ?? "default";
  const canUseTool = vi.fn<RunnerCallbacks["canUseTool"]>(async () => ({ behavior: "allow" }));
  const hook = vi.fn<RunnerCallbacks["hook"]>(async () => ({}));
  const runner = createClaudeSdkRunner({
    queryFn: sdk.queryFn,
    ...(options.readFile === undefined ? {} : { readFile: options.readFile }),
    ...(options.env === undefined ? {} : { env: options.env }),
    baseOptions: options.baseOptions ?? {
      cwd: "/base",
      settingSources: ["user", "project", "local"],
      includePartialMessages: true,
      env: { KEY: "v" },
    },
  });
  const params: RunnerOpenParams = {
    sessionId: "h-1",
    cwd: "/work",
    ...(options.model === undefined ? {} : { model: options.model }),
    config: baseConfig(options.config),
    permissionMode: () => mode,
    ...(options.resume === undefined ? {} : { resume: options.resume }),
    callbacks: { canUseTool, hook, ...options.callbacks },
  };
  const session = runner.open(params);
  const events: RunnerEvent[] = [];
  let ended = false;
  void (async () => {
    for await (const event of session.events) events.push(event);
    ended = true;
  })();
  return {
    runner,
    sdk,
    session,
    events,
    canUseTool,
    hook,
    setMode: (next: PermissionMode) => {
      mode = next;
    },
    isEnded: () => ended,
  };
}

function ofType<T extends RunnerEvent["type"]>(events: RunnerEvent[], type: T): Extract<RunnerEvent, { type: T }>[] {
  return events.filter((event): event is Extract<RunnerEvent, { type: T }> => event.type === type);
}

function sdkCanUseTool(call: FakeCall): CanUseTool {
  const handler = call.options.canUseTool;
  if (!handler) throw new Error("canUseTool이 없습니다");
  return handler;
}

function firstHook(call: FakeCall, event: "UserPromptSubmit" | "PreCompact" | "Stop"): HookCallbackMatcher {
  const matcher = call.options.hooks?.[event]?.[0];
  if (!matcher) throw new Error(`${event} 훅이 없습니다`);
  return matcher;
}

describe("createClaudeSdkRunner", () => {
  it("id는 claude-sdk, limits는 빈 목록", () => {
    const { runner } = setup();
    expect(runner.id).toBe("claude-sdk");
    expect(runner.limits).toEqual([]);
  });

  describe("구성 옮기기", () => {
    it("open이 query를 하나 열고 하네스 구성을 SDK 옵션으로 옮긴다", () => {
      const { sdk } = setup({ model: "opus" });
      expect(sdk.calls).toHaveLength(1);
      const options = sdk.last.options;
      expect(options).toMatchObject({
        cwd: "/work",
        model: "opus",
        env: { KEY: "v" },
        includePartialMessages: true,
        settingSources: [],
        permissionMode: "default",
        systemPrompt: { type: "preset", preset: "claude_code", append: "# 인격" },
        allowedTools: ["mcp__harness__ask_user"],
      });
      expect(options.disallowedTools).toEqual(["AskUserQuestion", "ExitPlanMode", "TodoWrite", "WebSearch"]);
      expect(options.mcpServers?.harness).toMatchObject({ type: "sdk", name: "harness" });
      expect(options).not.toHaveProperty("resume");
      expect(options).not.toHaveProperty("tools");
    });

    it("하네스 모드가 bypass면 SDK는 default로 연다", () => {
      const { sdk } = setup({ mode: "bypass" });
      expect(sdk.last.options.permissionMode).toBe("default");
    });

    it("하네스 모드가 auto면 SDK도 auto", () => {
      const { sdk } = setup({ mode: "auto" });
      expect(sdk.last.options.permissionMode).toBe("auto");
    });

    it("plan·acceptEdits도 SDK에는 default로 넘긴다(판단은 canUseTool)", () => {
      expect(setup({ mode: "plan" }).sdk.last.options.permissionMode).toBe("default");
      expect(setup({ mode: "acceptEdits" }).sdk.last.options.permissionMode).toBe("default");
    });

    it("baseOptions에 settingSources가 있어도 SDK에는 항상 빈 목록을 넘긴다(Claude Code 설정을 읽지 않는다)", () => {
      const { sdk } = setup({ baseOptions: { settingSources: ["user", "project", "local"] } });
      expect(sdk.last.options.settingSources).toEqual([]);
    });

    it("구성에 thinkingSummary가 없으면 thinking 옵션을 넣지 않는다(터미널은 이 브랜치 전과 같은 옵션)", () => {
      expect(setup().sdk.last.options).not.toHaveProperty("thinking");
      expect(setup({ config: { thinkingSummary: false } }).sdk.last.options).not.toHaveProperty("thinking");
    });

    it("구성의 thinkingSummary가 참이면 생각 요약을 받도록 thinking 옵션을 넣는다", () => {
      expect(setup({ config: { thinkingSummary: true } }).sdk.last.options.thinking).toEqual({
        type: "adaptive",
        display: "summarized",
      });
    });

    it("구성 MCP와 harness 서버를 함께 넘기고, Skill을 끄면 disallowedTools에 들어간다", () => {
      const srv = { type: "stdio" as const, command: "srv" };
      const { sdk } = setup({ config: { mcpServers: { srv }, disabledBuiltinTools: ["Skill"] } });
      expect(sdk.last.options.mcpServers?.srv).toEqual(srv);
      expect(sdk.last.options.mcpServers?.harness).toMatchObject({ type: "sdk", name: "harness" });
      expect(sdk.last.options.disallowedTools).toContain("Skill");
    });

    it("구성 MCP 서버 이름이 harness면 하네스 도구 서버가 쓰고 안내 한 줄을 낸다", async () => {
      const { sdk, events } = setup({ config: { mcpServers: { harness: { command: "x" } } } });
      expect(sdk.last.options.mcpServers?.harness).toMatchObject({ type: "sdk", name: "harness" });
      await vi.waitFor(() => expect(ofType(events, "notice")).toHaveLength(1));
      expect(ofType(events, "notice").map((event) => event.text)).toEqual([
        "MCP 서버 harness는 하네스 도구 서버와 이름이 겹쳐 쓰지 않습니다",
      ]);
    });

    it("builtinTools가 있으면 SDK tools로 넘긴다", () => {
      const { sdk } = setup({ config: { builtinTools: ["WebSearch", "WebFetch"] } });
      expect(sdk.last.options.tools).toEqual(["WebSearch", "WebFetch"]);
    });

    it("systemAppend가 비면 append 없이 preset만", () => {
      const { sdk } = setup({ config: { systemAppend: "" } });
      expect(sdk.last.options.systemPrompt).toEqual({ type: "preset", preset: "claude_code" });
    });

    it("하네스 도구가 없으면 harness 서버와 허용 목록을 넣지 않는다", () => {
      const { sdk } = setup({ config: { tools: [] } });
      expect(sdk.last.options.mcpServers ?? {}).not.toHaveProperty("harness");
      expect(sdk.last.options).not.toHaveProperty("allowedTools");
    });

    it("config.mcpServers와 baseOptions의 허용·금지 목록을 함께 넘긴다", () => {
      const persona = { type: "stdio" as const, command: "x" };
      const { sdk } = setup({
        config: { mcpServers: { persona } },
        baseOptions: { allowedTools: ["mcp__persona__a"], disallowedTools: ["Bash"] },
      });
      expect(sdk.last.options.mcpServers).toMatchObject({ persona });
      expect(sdk.last.options.allowedTools).toEqual(["mcp__persona__a", "mcp__harness__ask_user"]);
      expect(sdk.last.options.disallowedTools).toEqual(["Bash", "AskUserQuestion", "ExitPlanMode", "TodoWrite", "WebSearch"]);
    });

    it("baseOptions의 hooks는 하네스 훅과 함께 둔다", () => {
      const baseStop = { hooks: [async () => ({})] };
      const { sdk } = setup({ baseOptions: { hooks: { Stop: [baseStop] } } });
      expect(sdk.last.options.hooks?.Stop).toHaveLength(2);
      expect(sdk.last.options.hooks?.Stop?.[0]).toBe(baseStop);
    });
  });

  describe("입력과 이벤트", () => {
    it("send한 글을 SDK 사용자 메시지로 보내고 SDK 메시지를 RunnerEvent로 낸다", async () => {
      const { sdk, session, events } = setup();
      sdk.extraMessages = [
        sdkMessage({
          type: "assistant",
          message: { content: [{ type: "tool_use", id: "t1", name: "mcp__harness__ask_user", input: { questions: [] } }] },
        }),
      ];
      session.send({ text: "안녕", source: "human" });
      await vi.waitFor(() => expect(ofType(events, "turn_end")).toHaveLength(1));
      expect(sdk.last.prompts).toEqual(["안녕"]);
      expect(ofType(events, "tool_start")[0]).toMatchObject({ toolUseId: "t1", name: "ask_user" });
    });

    it("compact(지시)는 /compact 지시를, compact()는 /compact를 보낸다", async () => {
      const { sdk, session, events } = setup();
      await session.compact("짧게");
      await vi.waitFor(() => expect(ofType(events, "turn_end")).toHaveLength(1));
      await session.compact();
      await vi.waitFor(() => expect(sdk.last.prompts).toEqual(["/compact 짧게", "/compact"]));
    });
  });

  describe("메시지 읽기 실패", () => {
    it("매퍼가 던지는 메시지는 error만 내고 같은 연결로 다음 메시지를 처리한다", async () => {
      const { sdk, session, events } = setup();
      sdk.extraMessages = [sdkMessage({ type: "assistant" })];
      session.send({ text: "a", source: "human" });
      await vi.waitFor(() => expect(ofType(events, "turn_end")).toHaveLength(1));
      expect(ofType(events, "error")[0]?.message).toContain("SDK 메시지를 읽지 못했습니다");
      expect(sdk.calls).toHaveLength(1);
    });
  });

  describe("턴 끝 메시지 읽기 실패", () => {
    it("result를 못 읽으면 error 뒤 isError turn_end로 턴을 닫고 다음 send는 정상 전달한다", async () => {
      const { sdk, session, events } = setup();
      // errors가 빠진 오류 result: 매퍼가 errors를 읽다 던진다.
      sdk.nextResult = sdkMessage({ type: "result", subtype: "error_during_execution", is_error: true, total_cost_usd: 0 });
      session.send({ text: "a", source: "human" });
      await vi.waitFor(() => expect(ofType(events, "turn_end")).toHaveLength(1));
      expect(events.map((event) => event.type).filter((type) => type !== "model_reported")).toEqual(["runner_state", "error", "turn_end"]);
      expect(ofType(events, "error")[0]?.message).toContain("SDK 메시지를 읽지 못했습니다");
      expect(ofType(events, "turn_end")[0]).toMatchObject({ isError: true, usage: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 } });
      expect(ofType(events, "turn_end")[0]).not.toHaveProperty("disconnected");

      session.send({ text: "b", source: "human" });
      await vi.waitFor(() => expect(ofType(events, "turn_end")).toHaveLength(2));
      expect(sdk.last.prompts).toEqual(["a", "b"]);
      expect(ofType(events, "turn_end")[1]).toMatchObject({ isError: false });
    });
  });

  describe("보고된 모델", () => {
    it("init의 모델을 model_reported로 알리고, 같은 모델이면 다시 내지 않는다", async () => {
      const { session, events } = setup();
      session.send({ text: "a", source: "human" });
      await vi.waitFor(() => expect(ofType(events, "turn_end")).toHaveLength(1));
      session.send({ text: "b", source: "human" });
      await vi.waitFor(() => expect(ofType(events, "turn_end")).toHaveLength(2));
      expect(ofType(events, "model_reported")).toEqual([{ type: "model_reported", model: "m" }]);

      await session.setModel("sonnet");
      session.send({ text: "c", source: "human" });
      await vi.waitFor(() => expect(ofType(events, "turn_end")).toHaveLength(3));
      expect(ofType(events, "model_reported").map((event) => event.model)).toEqual(["m", "sonnet"]);
    });
  });

  describe("이어가기 상태", () => {
    it("init 전에는 undefined, init의 session_id가 state가 되고 바뀔 때만 runner_state를 낸다", async () => {
      const { sdk, session, events } = setup();
      expect(session.state()).toBeUndefined();
      session.send({ text: "a", source: "human" });
      await vi.waitFor(() => expect(ofType(events, "turn_end")).toHaveLength(1));
      session.send({ text: "b", source: "human" });
      await vi.waitFor(() => expect(ofType(events, "turn_end")).toHaveLength(2));
      expect(session.state()).toEqual({ runnerId: "claude-sdk", value: { sdkSessionId: "s1" } });
      expect(ofType(events, "runner_state")).toHaveLength(1);
      expect(events.findIndex((event) => event.type === "runner_state")).toBe(1);
      expect(events[0]).toEqual({ type: "model_reported", model: "m" });
      expect(sdk.calls).toHaveLength(1);
    });

    it("resume 상태의 sdkSessionId로 SDK resume을 연다", () => {
      const { sdk, session } = setup({ resume: { runnerId: "claude-sdk", value: { sdkSessionId: "s9" } } });
      expect(sdk.last.options.resume).toBe("s9");
      expect(session.state()).toEqual({ runnerId: "claude-sdk", value: { sdkSessionId: "s9" } });
    });

    it("result의 modelUsage 누적값을 state에 담고(바뀔 때 runner_state), 다음 턴은 차이만 낸다", async () => {
      const { sdk, session, events } = setup();
      sdk.nextResult = modelUsageResult(100, 10);
      session.send({ text: "a", source: "human" });
      await vi.waitFor(() => expect(ofType(events, "turn_end")).toHaveLength(1));
      expect(ofType(events, "turn_end")[0]?.usageByModel).toEqual({ opus: usageOf(100, 10) });
      expect(session.state()).toEqual({
        runnerId: "claude-sdk",
        value: { sdkSessionId: "s1", modelUsage: { opus: usageOf(100, 10) } },
      });
      expect(ofType(events, "runner_state")).toHaveLength(2);

      sdk.nextResult = modelUsageResult(130, 15);
      session.send({ text: "b", source: "human" });
      await vi.waitFor(() => expect(ofType(events, "turn_end")).toHaveLength(2));
      expect(ofType(events, "turn_end")[1]?.usageByModel).toEqual({ opus: usageOf(30, 5) });
    });

    it("resume 상태의 modelUsage를 기준으로 첫 턴부터 차이를 낸다", async () => {
      const { sdk, session, events } = setup({
        resume: { runnerId: "claude-sdk", value: { sdkSessionId: "s1", modelUsage: { opus: usageOf(1000, 100) } } },
      });
      sdk.nextResult = modelUsageResult(1004, 101);
      session.send({ text: "a", source: "human" });
      await vi.waitFor(() => expect(ofType(events, "turn_end")).toHaveLength(1));
      expect(ofType(events, "turn_end")[0]?.usageByModel).toEqual({ opus: usageOf(4, 1) });
    });

    it("resume 상태에 modelUsage가 없으면 첫 턴은 usageByModel 없이 usage로 대체한다", async () => {
      const { sdk, session, events } = setup({ resume: { runnerId: "claude-sdk", value: { sdkSessionId: "s1" } } });
      sdk.nextResult = modelUsageResult(1000, 100);
      session.send({ text: "a", source: "human" });
      await vi.waitFor(() => expect(ofType(events, "turn_end")).toHaveLength(1));
      expect(ofType(events, "turn_end")[0]).not.toHaveProperty("usageByModel");
      expect(session.state()?.value).toEqual({ sdkSessionId: "s1", modelUsage: { opus: usageOf(1000, 100) } });
    });

    it("다른 실행기의 상태나 모양이 다른 값이면 resume 없이 연다", () => {
      expect(setup({ resume: { runnerId: "other", value: { sdkSessionId: "s9" } } }).sdk.last.options).not.toHaveProperty("resume");
      expect(setup({ resume: { runnerId: "claude-sdk", value: "s9" } }).sdk.last.options).not.toHaveProperty("resume");
    });
  });

  describe("권한", () => {
    const toolOptions = (extra: Record<string, unknown> = {}) =>
      ({ signal: new AbortController().signal, toolUseID: "t1", ...extra }) as Parameters<CanUseTool>[2];

    it("canUseTool → callbacks.canUseTool(접두어 뗀 이름, 요약, signal), allow는 updatedInput과 함께", async () => {
      const { sdk, canUseTool } = setup();
      const options = toolOptions();
      const result = await sdkCanUseTool(sdk.last)("Bash", { command: "rm -rf x" }, options);
      expect(canUseTool).toHaveBeenCalledWith({
        toolName: "Bash",
        toolUseId: "t1",
        input: { command: "rm -rf x" },
        summary: "rm -rf x",
        signal: options.signal,
      });
      expect(result).toEqual({ behavior: "allow", updatedInput: { command: "rm -rf x" } });
    });

    it("allow 결정에 updatedInput이 있으면 그 입력으로 실행하게 넘긴다 (R95)", async () => {
      const { sdk, canUseTool } = setup();
      canUseTool.mockResolvedValueOnce({ behavior: "allow", updatedInput: { command: "ls -a" } });
      const result = await sdkCanUseTool(sdk.last)("Bash", { command: "ls" }, toolOptions());
      expect(result).toEqual({ behavior: "allow", updatedInput: { command: "ls -a" } });
    });

    it("deny → SDK deny와 message", async () => {
      const { sdk, canUseTool } = setup();
      canUseTool.mockResolvedValueOnce({ behavior: "deny", message: "안 돼요" });
      const result = await sdkCanUseTool(sdk.last)("mcp__harness__ask_user", {}, toolOptions());
      expect(canUseTool.mock.calls[0]?.[0]).toMatchObject({ toolName: "ask_user" });
      expect(result).toEqual({ behavior: "deny", message: "안 돼요" });
    });

    it("서브에이전트가 부른 도구면 agentId(부른 Agent 도구의 id)를 붙인다", async () => {
      const { sdk, session, events, canUseTool } = setup();
      sdk.extraMessages = [
        sdkMessage({
          type: "assistant",
          message: { content: [{ type: "tool_use", id: "a1", name: "Agent", input: { description: "d", subagent_type: "x" } }] },
        }),
        sdkMessage({
          type: "assistant",
          parent_tool_use_id: "a1",
          message: { content: [{ type: "tool_use", id: "t1", name: "Write", input: { file_path: "/f" } }] },
        }),
      ];
      session.send({ text: "a", source: "human" });
      await vi.waitFor(() => expect(ofType(events, "turn_end")).toHaveLength(1));
      await sdkCanUseTool(sdk.last)("Write", { file_path: "/f" }, toolOptions());
      expect(canUseTool.mock.calls[0]?.[0]).toMatchObject({ toolUseId: "t1", agentId: "a1" });
    });

    it("하네스 모드가 auto로 바뀌면 다음 send 전에 SDK 모드를 auto로, 벗어나면 default로 바꾼다", async () => {
      const { sdk, session, events, setMode } = setup();
      session.send({ text: "a", source: "human" });
      await vi.waitFor(() => expect(ofType(events, "turn_end")).toHaveLength(1));
      expect(sdk.last.setPermissionMode).not.toHaveBeenCalled();

      // 모드를 바꿀 때 이미 SDK에 들어간 입력 수를 적어, 변경이 다음 입력보다 먼저인지 본다.
      const promptsAtModeChange: number[] = [];
      sdk.last.setPermissionMode.mockImplementation(async () => {
        promptsAtModeChange.push(sdk.last.prompts.length);
      });
      setMode("auto");
      session.send({ text: "b", source: "human" });
      await vi.waitFor(() => expect(ofType(events, "turn_end")).toHaveLength(2));
      expect(sdk.last.setPermissionMode).toHaveBeenCalledWith("auto");
      expect(promptsAtModeChange).toEqual([1]);

      setMode("plan");
      session.send({ text: "c", source: "human" });
      await vi.waitFor(() => expect(ofType(events, "turn_end")).toHaveLength(3));
      expect(sdk.last.setPermissionMode.mock.calls).toEqual([["auto"], ["default"]]);
      expect(sdk.last.prompts).toEqual(["a", "b", "c"]);
    });

    it("auto에서 벗어나는 변경이 실패하면 입력을 보내지 않고 error와 isError turn_end로 턴을 닫는다", async () => {
      const { sdk, session, events, setMode } = setup({ mode: "auto" });
      sdk.last.setPermissionMode.mockRejectedValueOnce(new Error("stuck"));
      setMode("plan");
      session.send({ text: "a", source: "human" });
      await vi.waitFor(() => expect(ofType(events, "turn_end")).toHaveLength(1));
      expect(sdk.last.prompts).toEqual([]);
      expect(events.map((event) => event.type)).toEqual(["error", "turn_end"]);
      expect(ofType(events, "error")[0]?.message).toContain("stuck");
      expect(ofType(events, "turn_end")[0]).toMatchObject({ isError: true });
      expect(ofType(events, "turn_end")[0]).not.toHaveProperty("disconnected");

      // 다음 입력 때 다시 시도하고, 성공하면 보낸다.
      session.send({ text: "b", source: "human" });
      await vi.waitFor(() => expect(sdk.last.prompts).toEqual(["b"]));
      expect(sdk.last.setPermissionMode.mock.calls).toEqual([["default"], ["default"]]);
    });

    it("모드 변경을 기다리는 입력 뒤에 온 입력이 먼저 들어가지 않는다", async () => {
      const { sdk, session, setMode } = setup();
      let release: () => void = () => {};
      sdk.last.setPermissionMode.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            release = resolve;
          }),
      );
      setMode("auto");
      session.send({ text: "a", source: "human" });
      session.send({ text: "b", source: "human" });
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(sdk.last.prompts).toEqual([]);
      release();
      await vi.waitFor(() => expect(sdk.last.prompts).toEqual(["a", "b"]));
    });

    describe("permissionModeChanged", () => {
      it("턴 중 auto → plan이면 바로 setPermissionMode(default)", async () => {
        const { sdk, session, setMode } = setup({ mode: "auto" });
        sdk.hold();
        session.send({ text: "a", source: "human" });
        await vi.waitFor(() => expect(sdk.last.prompts).toEqual(["a"]));
        setMode("plan");
        session.permissionModeChanged();
        await vi.waitFor(() => expect(sdk.last.setPermissionMode).toHaveBeenCalledWith("default"));
        expect(sdk.last.interrupt).not.toHaveBeenCalled();
        sdk.release();
      });

      it("턴 중 auto 이탈이 실패하면 진행 중 턴을 interrupt하고 error를 낸다", async () => {
        const { sdk, session, events, setMode } = setup({ mode: "auto" });
        sdk.hold();
        session.send({ text: "a", source: "human" });
        await vi.waitFor(() => expect(sdk.last.prompts).toEqual(["a"]));
        sdk.last.setPermissionMode.mockRejectedValueOnce(new Error("stuck"));
        setMode("plan");
        session.permissionModeChanged();
        await vi.waitFor(() => expect(sdk.last.interrupt).toHaveBeenCalled());
        expect(ofType(events, "error")[0]?.message).toContain("stuck");
        sdk.release();
      });

      it("모드 변경 대기 중 close하면 해제 뒤 SDK 호출과 입력이 나가지 않는다", async () => {
        const { sdk, session, setMode } = setup();
        let release: () => void = () => {};
        sdk.last.setPermissionMode.mockImplementationOnce(
          () =>
            new Promise<void>((resolve) => {
              release = resolve;
            }),
        );
        setMode("auto");
        session.send({ text: "a", source: "human" });
        await vi.waitFor(() => expect(sdk.last.setPermissionMode).toHaveBeenCalledTimes(1));
        setMode("plan");
        session.permissionModeChanged();
        await session.close();
        release();
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(sdk.last.setPermissionMode.mock.calls).toEqual([["auto"]]);
        expect(sdk.last.prompts).toEqual([]);
      });

      it("입력을 아직 보내기 전이면 auto 이탈 실패에도 interrupt하지 않고, 이어지는 전달이 실패 turn_end로 닫는다", async () => {
        const { sdk, session, events, setMode } = setup({ mode: "auto" });
        let reject: (error: Error) => void = () => {};
        sdk.last.setPermissionMode
          .mockImplementationOnce(
            () =>
              new Promise<void>((_resolve, rejectPromise) => {
                reject = rejectPromise;
              }),
          )
          .mockRejectedValueOnce(new Error("still stuck"));
        setMode("plan");
        session.permissionModeChanged();
        await vi.waitFor(() => expect(sdk.last.setPermissionMode).toHaveBeenCalledTimes(1));
        session.send({ text: "a", source: "human" });
        reject(new Error("stuck"));
        await vi.waitFor(() => expect(ofType(events, "turn_end")).toHaveLength(1));
        expect(sdk.last.interrupt).not.toHaveBeenCalled();
        expect(sdk.last.prompts).toEqual([]);
        expect(ofType(events, "turn_end")[0]).toMatchObject({ isError: true });
      });

      it("SDK 모드가 그대로면(default → plan) 부르지 않는다", async () => {
        const { sdk, session, setMode } = setup();
        setMode("plan");
        session.permissionModeChanged();
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(sdk.last.setPermissionMode).not.toHaveBeenCalled();
      });

      it("default → auto면 바로 setPermissionMode(auto)", async () => {
        const { sdk, session, setMode } = setup();
        setMode("auto");
        session.permissionModeChanged();
        await vi.waitFor(() => expect(sdk.last.setPermissionMode).toHaveBeenCalledWith("auto"));
      });
    });

    it("SDK 모드 변경이 실패하면 error 이벤트를 내고 입력은 그대로 보낸다", async () => {
      const { sdk, session, events, setMode } = setup();
      sdk.last.setPermissionMode.mockRejectedValueOnce(new Error("no auto"));
      setMode("auto");
      session.send({ text: "a", source: "human" });
      await vi.waitFor(() => expect(ofType(events, "turn_end")).toHaveLength(1));
      expect(ofType(events, "error")[0]?.message).toContain("no auto");
      expect(sdk.last.prompts).toEqual(["a"]);
    });
  });

  describe("훅", () => {
    it("UserPromptSubmit은 하네스 세션 id와 보낸 입력의 source로 callbacks.hook을 부른다", async () => {
      const { sdk, session, hook } = setup();
      session.send({ text: "보고", source: "injected" });
      const callback = firstHook(sdk.last, "UserPromptSubmit").hooks[0]!;
      const input = { session_id: "s1", transcript_path: "/t", cwd: "/work", hook_event_name: "UserPromptSubmit", prompt: "보고" };
      await callback(input as Parameters<typeof callback>[0], undefined, { signal: new AbortController().signal });
      expect(hook).toHaveBeenCalledWith("UserPromptSubmit", {
        point: "UserPromptSubmit",
        sessionId: "h-1",
        cwd: "/work",
        permissionMode: "default",
        transcriptPath: "/t",
        prompt: "보고",
        source: "injected",
      });
    });

    it("transcriptPath()는 SDK 훅 입력에서 본 마지막 transcript_path, 보기 전에는 undefined", async () => {
      const { sdk, session } = setup();
      expect(session.transcriptPath()).toBeUndefined();
      const callback = firstHook(sdk.last, "Stop").hooks[0]!;
      const input = { session_id: "s1", transcript_path: "/p/s1.jsonl", cwd: "/work", hook_event_name: "Stop", stop_hook_active: false };
      await callback(input as Parameters<typeof callback>[0], undefined, { signal: new AbortController().signal });
      expect(session.transcriptPath()).toBe("/p/s1.jsonl");
    });

    it("보내지 않은 글(SDK가 넣은 입력)은 injected", async () => {
      const { sdk, session, hook } = setup();
      session.send({ text: "사람", source: "human" });
      const callback = firstHook(sdk.last, "UserPromptSubmit").hooks[0]!;
      const input = { session_id: "s1", transcript_path: "/t", cwd: "/work", hook_event_name: "UserPromptSubmit", prompt: "작업 알림" };
      await callback(input as Parameters<typeof callback>[0], undefined, { signal: new AbortController().signal });
      expect(hook.mock.calls[0]?.[1]).toMatchObject({ source: "injected" });
    });

    it("SDK가 기계 입력(source system)이라고 하면 보낸 글과 같아도 injected", async () => {
      const { sdk, session, hook } = setup();
      session.send({ text: "알림", source: "human" });
      const callback = firstHook(sdk.last, "UserPromptSubmit").hooks[0]!;
      const input = {
        session_id: "s1",
        transcript_path: "/t",
        cwd: "/work",
        hook_event_name: "UserPromptSubmit",
        prompt: "알림",
        source: "system",
      };
      await callback(input as Parameters<typeof callback>[0], undefined, { signal: new AbortController().signal });
      expect(hook.mock.calls[0]?.[1]).toMatchObject({ source: "injected" });
    });

    it("PreCompact 훅의 SDK timeout은 callbacks.hookTimeoutMs 값", () => {
      const { sdk } = setup({ callbacks: { hookTimeoutMs: (point) => (point === "PreCompact" ? 25_000 : undefined) } });
      expect(firstHook(sdk.last, "PreCompact").timeout).toBe(25);
    });
  });

  describe("모델·중단", () => {
    it("setModel은 query에 넘기고 재연결 때 그 모델로 연다", async () => {
      const { sdk, session, events } = setup();
      await session.setModel("haiku");
      expect(sdk.last.setModel).toHaveBeenCalledWith("haiku");
      session.send({ text: "a", source: "human" });
      await vi.waitFor(() => expect(ofType(events, "turn_end")).toHaveLength(1));
      sdk.failOnNextInput(new Error("died"));
      session.send({ text: "b", source: "human" });
      await vi.waitFor(() => expect(sdk.calls).toHaveLength(2));
      expect(sdk.last.options.model).toBe("haiku");
    });

    it("listModels는 SDK 모델 목록을 ModelOption으로", async () => {
      const { session } = setup();
      await expect(session.listModels()).resolves.toEqual([{ id: "opus", label: "Opus", description: "d" }]);
    });

    it("interrupt: 턴 중이면 query.interrupt, 실패는 error 이벤트", async () => {
      const { sdk, session, events } = setup();
      sdk.hold();
      session.send({ text: "a", source: "human" });
      await vi.waitFor(() => expect(sdk.last.prompts).toEqual(["a"]));
      sdk.last.interrupt.mockRejectedValueOnce(new Error("transport closed"));
      await expect(session.interrupt()).resolves.toBeUndefined();
      expect(sdk.last.interrupt).toHaveBeenCalled();
      expect(ofType(events, "error")[0]?.message).toContain("transport closed");
      sdk.release();
    });

    it("interrupt: 턴이 없으면 query.interrupt를 부르지 않는다", async () => {
      const { sdk, session } = setup();
      await session.interrupt();
      expect(sdk.last.interrupt).not.toHaveBeenCalled();
    });
  });

  describe("재연결", () => {
    it("다시 연결할 때는 init이 보고한 모델이 아니라 요청한 모델을 넘긴다", async () => {
      const { sdk, session, events } = setup();
      session.send({ text: "a", source: "human" });
      await vi.waitFor(() => expect(ofType(events, "turn_end")).toHaveLength(1));
      sdk.failOnNextInput(new Error("process died"));
      session.send({ text: "b", source: "human" });
      await vi.waitFor(() => expect(sdk.calls).toHaveLength(2));
      expect(sdk.calls[1]?.options).not.toHaveProperty("model");
    });

    it("반복이 던지면 error를 내고 SDK 세션 id로 한 번 다시 연다(새 harness 서버 인스턴스)", async () => {
      const { sdk, session, events } = setup();
      session.send({ text: "a", source: "human" });
      await vi.waitFor(() => expect(ofType(events, "turn_end")).toHaveLength(1));
      sdk.failOnNextInput(new Error("process died"));
      session.send({ text: "b", source: "human" });
      await vi.waitFor(() => expect(sdk.calls).toHaveLength(2));

      expect(ofType(events, "error")[0]?.message).toContain("process died");
      expect(sdk.calls[1]?.options.resume).toBe("s1");
      expect(sdk.calls[1]?.options.mcpServers?.harness).not.toBe(sdk.calls[0]?.options.mcpServers?.harness);

      session.send({ text: "c", source: "human" });
      await vi.waitFor(() => expect(ofType(events, "turn_end")).toHaveLength(3));
      expect(sdk.calls[1]?.prompts).toEqual(["c"]);
    });

    it("턴 중에 끊기면 error 뒤에 isError turn_end로 턴을 닫는다", async () => {
      const { sdk, session, events } = setup({ resume: { runnerId: "claude-sdk", value: { sdkSessionId: "s1" } } });
      sdk.failOnNextInput(new Error("died"));
      session.send({ text: "a", source: "human" });
      await vi.waitFor(() => expect(sdk.calls).toHaveLength(2));
      expect(events.map((event) => event.type)).toEqual(["error", "turn_end"]);
      expect(ofType(events, "turn_end")[0]).toMatchObject({ isError: true, disconnected: true });
    });

    it("반복이 그냥 끝나도 연결이 끊긴 것으로 본다", async () => {
      const { sdk, session, events } = setup({ resume: { runnerId: "claude-sdk", value: { sdkSessionId: "s1" } } });
      sdk.endOnNext();
      session.send({ text: "a", source: "human" });
      await vi.waitFor(() => expect(sdk.calls).toHaveLength(2));
      expect(ofType(events, "error")[0]?.message).toBe("SDK 연결이 종료되었습니다");
    });

    it("다시 연 뒤 또 던지면 error를 내고 이벤트를 끝낸다(재시도 없음)", async () => {
      const { sdk, session, events, isEnded } = setup({ resume: { runnerId: "claude-sdk", value: { sdkSessionId: "s1" } } });
      sdk.failOnNextInput(new Error("first"));
      session.send({ text: "a", source: "human" });
      await vi.waitFor(() => expect(sdk.calls).toHaveLength(2));
      sdk.failOnNextInput(new Error("second"));
      session.send({ text: "b", source: "human" });
      await vi.waitFor(() => expect(isEnded()).toBe(true));
      expect(sdk.calls).toHaveLength(2);
      expect(ofType(events, "error").map((event) => event.message)).toEqual(["first", "second"]);
    });

    it("reconnectConfig가 있으면 다시 열기 전에 불러 그 구성으로 연다", async () => {
      const reconnectConfig = vi.fn(async () => baseConfig({ systemAppend: "다시 읽은 룰북" }));
      const { sdk, session, events } = setup({ callbacks: { reconnectConfig } });
      session.send({ text: "a", source: "human" });
      await vi.waitFor(() => expect(ofType(events, "turn_end")).toHaveLength(1));
      sdk.failOnNextInput(new Error("died"));
      session.send({ text: "b", source: "human" });
      await vi.waitFor(() => expect(sdk.calls).toHaveLength(2));
      expect(reconnectConfig).toHaveBeenCalledTimes(1);
      expect(sdk.last.options.systemPrompt).toEqual({ type: "preset", preset: "claude_code", append: "다시 읽은 룰북" });
      expect(sdk.last.options.resume).toBe("s1");
    });

    it("구성을 기다리는 동안 보낸 입력은 새 연결로 간다", async () => {
      let release: () => void = () => {};
      const reconnectConfig = vi.fn(
        () =>
          new Promise<RunnerConfig>((resolve) => {
            release = () => resolve(baseConfig());
          }),
      );
      const { sdk, session, events } = setup({ callbacks: { reconnectConfig } });
      session.send({ text: "a", source: "human" });
      await vi.waitFor(() => expect(ofType(events, "turn_end")).toHaveLength(1));
      sdk.failOnNextInput(new Error("died"));
      session.send({ text: "b", source: "human" });
      await vi.waitFor(() => expect(reconnectConfig).toHaveBeenCalled());
      session.send({ text: "c", source: "human" });
      release();
      await vi.waitFor(() => expect(ofType(events, "turn_end")).toHaveLength(3));
      expect(sdk.calls[1]?.prompts).toEqual(["c"]);
    });

    it("reconnectConfig가 던지면 error를 내고 앞 구성으로 다시 연다", async () => {
      const reconnectConfig = vi.fn(async (): Promise<RunnerConfig> => {
        throw new Error("구성 실패");
      });
      const { sdk, session, events } = setup({ callbacks: { reconnectConfig } });
      session.send({ text: "a", source: "human" });
      await vi.waitFor(() => expect(ofType(events, "turn_end")).toHaveLength(1));
      sdk.failOnNextInput(new Error("died"));
      session.send({ text: "b", source: "human" });
      await vi.waitFor(() => expect(sdk.calls).toHaveLength(2));
      expect(ofType(events, "error").map((event) => event.message)).toContain("다시 연결할 구성을 읽지 못했습니다: 구성 실패");
      expect(sdk.last.options.systemPrompt).toEqual({ type: "preset", preset: "claude_code", append: "# 인격" });
    });

    it("env가 있으면 연결할 때 불러 options.env로 쓰고, 재연결 때 다시 불러 새 키를 쓴다", async () => {
      let key = "k1";
      const env = vi.fn(async () => ({ ANTHROPIC_API_KEY: key }));
      const { sdk, session, events } = setup({ env });
      await vi.waitFor(() => expect(sdk.calls).toHaveLength(1));
      expect(sdk.calls[0]?.options.env).toEqual({ ANTHROPIC_API_KEY: "k1" });
      session.send({ text: "a", source: "human" });
      await vi.waitFor(() => expect(ofType(events, "turn_end")).toHaveLength(1));
      key = "k2";
      sdk.failOnNextInput(new Error("died"));
      session.send({ text: "b", source: "human" });
      await vi.waitFor(() => expect(sdk.calls).toHaveLength(2));
      expect(sdk.calls.map((call) => call.options.env?.ANTHROPIC_API_KEY)).toEqual(["k1", "k2"]);
      expect(env).toHaveBeenCalledTimes(2);
      session.send({ text: "c", source: "human" });
      await vi.waitFor(() => expect(ofType(events, "turn_end")).toHaveLength(3));
      expect(sdk.calls[1]?.prompts).toEqual(["c"]);
    });

    it("env를 기다리는 동안 보낸 입력과 모델 바꾸기는 열린 연결로 간다", async () => {
      let release: () => void = () => {};
      const env = vi.fn(
        () =>
          new Promise<Record<string, string | undefined>>((resolve) => {
            release = () => resolve({ ANTHROPIC_API_KEY: "k" });
          }),
      );
      const { sdk, session, events } = setup({ env });
      session.send({ text: "a", source: "human" });
      const setModel = session.setModel("m2");
      expect(sdk.calls).toHaveLength(0);
      release();
      await setModel;
      await vi.waitFor(() => expect(ofType(events, "turn_end")).toHaveLength(1));
      expect(sdk.calls).toHaveLength(1);
      expect(sdk.last.prompts).toEqual(["a"]);
      expect(sdk.last.setModel).toHaveBeenCalledWith("m2");
    });

    it("env가 던지면 error를 내고(SDK 세션 id가 없으면) 이벤트를 끝낸다", async () => {
      const env = vi.fn(async (): Promise<Record<string, string | undefined>> => {
        throw new Error("키를 읽지 못함");
      });
      const { sdk, events, isEnded } = setup({ env });
      await vi.waitFor(() => expect(isEnded()).toBe(true));
      expect(sdk.calls).toHaveLength(0);
      expect(ofType(events, "error").map((event) => event.message)).toEqual(["키를 읽지 못함"]);
    });

    it("env가 던질 때 기다리던 모드 바꾸기는 오류를 따로 내지 않는다(연결 실패 한 줄만)", async () => {
      let fail: () => void = () => {};
      let calls = 0;
      const env = () => {
        calls += 1;
        // 처음 열기만 실패하고, 이어 열 SDK 세션 id가 있어 다시 열면 성공한다
        if (calls > 1) return Promise.resolve({ ANTHROPIC_API_KEY: "k" });
        return new Promise<Record<string, string | undefined>>((_resolve, reject) => {
          fail = () => reject(new Error("키를 읽지 못함"));
        });
      };
      const { sdk, session, events, setMode } = setup({ env, resume: { runnerId: "claude-sdk", value: { sdkSessionId: "s1" } } });
      setMode("auto");
      session.permissionModeChanged();
      fail();
      await vi.waitFor(() => expect(sdk.calls).toHaveLength(1));
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(ofType(events, "error").map((event) => event.message)).toEqual(["키를 읽지 못함"]);
    });

    it("env를 기다리는 동안 닫으면 연결을 열지 않는다", async () => {
      let release: () => void = () => {};
      const env = () =>
        new Promise<Record<string, string | undefined>>((resolve) => {
          release = () => resolve({ ANTHROPIC_API_KEY: "k" });
        });
      const { sdk, session, events } = setup({ env });
      await session.close();
      release();
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(sdk.calls).toHaveLength(0);
      expect(ofType(events, "error")).toEqual([]);
    });

    it("SDK 세션 id를 모르면 다시 열지 않고 이벤트를 끝낸다", async () => {
      const { sdk, session, isEnded } = setup();
      sdk.failOnNextInput(new Error("boom"));
      session.send({ text: "a", source: "human" });
      await vi.waitFor(() => expect(isEnded()).toBe(true));
      expect(sdk.calls).toHaveLength(1);
    });
  });

  it("이름이 harness인 구성 MCP 안내는 같은 실행기에서 한 번만 낸다", async () => {
    const sdk = new FakeSdk();
    const runner = createClaudeSdkRunner({ queryFn: sdk.queryFn, baseOptions: {} });
    const notices: string[] = [];
    for (let index = 0; index < 2; index += 1) {
      const session = runner.open({
        sessionId: `h-${index}`,
        cwd: "/work",
        config: baseConfig({ mcpServers: { harness: { command: "x" } } }),
        permissionMode: () => "default",
        callbacks: { canUseTool: async () => ({ behavior: "allow" }), hook: async () => ({}) },
      });
      void (async () => {
        for await (const event of session.events) if (event.type === "notice") notices.push(event.text);
      })();
      await session.close();
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(notices).toEqual(["MCP 서버 harness는 하네스 도구 서버와 이름이 겹쳐 쓰지 않습니다"]);
  });

  describe("MCP 연결 실패", () => {
    function initWithServers(servers: { name: string; status: string }[]): SDKMessage {
      return sdkMessage({ type: "system", subtype: "init", session_id: "s1", model: "m", mcp_servers: servers });
    }

    it("init의 mcp_servers 중 failed마다 안내 한 줄을 연결마다 한 번 낸다(error가 아님)", async () => {
      const { sdk, session, events } = setup();
      sdk.extraMessages = [
        initWithServers([
          { name: "a", status: "failed" },
          { name: "b", status: "connected" },
        ]),
      ];
      session.send({ text: "x", source: "human" });
      await vi.waitFor(() => expect(ofType(events, "turn_end")).toHaveLength(1));
      session.send({ text: "y", source: "human" });
      await vi.waitFor(() => expect(ofType(events, "turn_end")).toHaveLength(2));

      expect(ofType(events, "notice").map((event) => event.text)).toEqual(["MCP 서버 a에 연결하지 못했습니다"]);
      expect(ofType(events, "error")).toEqual([]);
    });

    it("다시 연결하면 다시 알린다", async () => {
      const { sdk, session, events } = setup();
      sdk.extraMessages = [initWithServers([{ name: "a", status: "failed" }])];
      session.send({ text: "x", source: "human" });
      await vi.waitFor(() => expect(ofType(events, "turn_end")).toHaveLength(1));
      sdk.failOnNextInput(new Error("died"));
      session.send({ text: "y", source: "human" });
      await vi.waitFor(() => expect(sdk.calls).toHaveLength(2));
      session.send({ text: "z", source: "human" });
      await vi.waitFor(() => expect(ofType(events, "turn_end")).toHaveLength(3));
      expect(ofType(events, "notice")).toHaveLength(2);
    });
  });

  describe("close", () => {
    it("이벤트 반복을 끝내고 이후 send는 무시한다", async () => {
      const { sdk, session, isEnded } = setup();
      await session.close();
      await vi.waitFor(() => expect(isEnded()).toBe(true));
      session.send({ text: "a", source: "human" });
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(sdk.last.prompts).toEqual([]);
      expect(sdk.calls).toHaveLength(1);
    });
  });
});

const PNG: InputImage = { path: "/att/a.png", mediaType: "image/png" };
const JPEG: InputImage = { path: "/att/b.jpg", mediaType: "image/jpeg" };

/** 경로를 그대로 파일 내용으로 돌려준다 */
const readPath = async (path: string): Promise<Buffer> => Buffer.from(path);

function imageBlock(image: InputImage) {
  const data = Buffer.from(image.path).toString("base64");
  return { type: "image", source: { type: "base64", media_type: image.mediaType, data } };
}

describe("그림 입력", () => {
  it("그림 블록을 순서대로 넣고 글 블록을 마지막에 둔다", async () => {
    const message = await toUserMessage({ text: "이거 봐", source: "human", images: [PNG, JPEG] }, readPath);
    expect(message.message.content).toEqual([imageBlock(PNG), imageBlock(JPEG), { type: "text", text: "이거 봐" }]);
  });

  it.each(["", "  \n "])("글이 비거나 공백뿐이면(%j) 글 블록을 넣지 않는다", async (text) => {
    const message = await toUserMessage({ text, source: "human", images: [PNG] }, readPath);
    expect(message.message.content).toEqual([imageBlock(PNG)]);
  });

  it.each([undefined, []])("그림이 없으면(%j) content는 글 그대로", async (images) => {
    const message = await toUserMessage({ text: "안녕", source: "human", images }, readPath);
    expect(message.message.content).toBe("안녕");
  });

  it("그림을 읽는 동안 뒤에 온 입력이 앞지르지 않는다", async () => {
    let finishRead = (): void => {};
    const readFile = () =>
      new Promise<Buffer>((resolve) => {
        finishRead = () => resolve(Buffer.from("x"));
      });
    const { sdk, session } = setup({ readFile });
    session.send({ text: "먼저", source: "human", images: [PNG] });
    session.send({ text: "나중", source: "human" });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(sdk.last.contents).toEqual([]);
    finishRead();
    await vi.waitFor(() => expect(sdk.last.contents).toHaveLength(2));
    expect(sdk.last.contents[1]).toBe("나중");
  });

  it("그림을 읽지 못하면 보내지 않고 첫 실패를 알린 뒤 턴을 실패로 닫는다. 다음 입력은 간다", async () => {
    const readFile = async (path: string): Promise<Buffer> => {
      throw new Error(`ENOENT ${path}`);
    };
    const { sdk, session, events } = setup({ readFile });
    session.send({ text: "이거", source: "human", images: [PNG, JPEG] });
    await vi.waitFor(() => expect(ofType(events, "turn_end")).toHaveLength(1));
    expect(ofType(events, "error").map((event) => event.message)).toEqual([`${IMAGE_READ_FAILED_PREFIX}a.png`]);
    expect(ofType(events, "turn_end")[0]).toMatchObject({ isError: true });
    expect(ofType(events, "turn_end")[0]).not.toHaveProperty("disconnected");
    expect(sdk.last.contents).toEqual([]);

    session.send({ text: "다시", source: "human" });
    await vi.waitFor(() => expect(ofType(events, "turn_end")).toHaveLength(2));
    expect(sdk.last.contents).toEqual(["다시"]);
  });

  it("그림을 읽지 못한 오류는 원래 오류를 cause로 남긴다", async () => {
    const original = new Error("EACCES");
    const readFile = async (): Promise<Buffer> => {
      throw original;
    };
    await expect(toUserMessage({ text: "", source: "human", images: [PNG] }, readFile)).rejects.toMatchObject({
      message: `${IMAGE_READ_FAILED_PREFIX}a.png`,
      cause: original,
    });
  });

  it("그림을 읽는 중 interrupt하면 그 입력을 보내지 않고 턴을 실패로 닫는다. 다음 입력은 간다", async () => {
    let finishRead = (): void => {};
    const readFile = () =>
      new Promise<Buffer>((resolve) => {
        finishRead = () => resolve(Buffer.from("x"));
      });
    const { sdk, session, events } = setup({ readFile });
    session.send({ text: "이거", source: "human", images: [PNG] });
    await new Promise((resolve) => setTimeout(resolve, 0));
    await session.interrupt();
    finishRead();
    await vi.waitFor(() => expect(ofType(events, "turn_end")).toHaveLength(1));
    expect(ofType(events, "turn_end")[0]).toMatchObject({ isError: true });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(sdk.last.contents).toEqual([]);
    expect(sdk.last.interrupt).not.toHaveBeenCalled();

    session.send({ text: "다시", source: "human" });
    await vi.waitFor(() => expect(ofType(events, "turn_end")).toHaveLength(2));
    expect(sdk.last.contents).toEqual(["다시"]);
  });

  it("그림을 읽는 도중 연결이 끊기고 읽기도 실패하면 이미 닫힌 턴을 다시 닫지 않는다", async () => {
    let failRead = (): void => {};
    const readFile = () =>
      new Promise<Buffer>((_resolve, reject) => {
        failRead = () => reject(new Error("ENOENT"));
      });
    const { sdk, session, events } = setup({
      readFile,
      resume: { runnerId: "claude-sdk", value: { sdkSessionId: "s1" } },
    });
    sdk.failOnNextInput(new Error("died"));
    session.send({ text: "앞", source: "human" });
    session.send({ text: "그림", source: "human", images: [PNG] });
    await vi.waitFor(() => expect(sdk.calls).toHaveLength(2));
    failRead();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(events.map((event) => event.type)).toEqual(["error", "turn_end"]);
    expect(ofType(events, "error").map((event) => event.message)).toEqual(["died"]);
    expect(sdk.last.contents).toEqual([]);
  });

  it.each([
    { text: "이거 봐", prompt: "이거 봐" },
    { text: "", prompt: "" },
    { text: "  ", prompt: "" },
  ])("UserPromptSubmit은 글(%j)로 비교해 그림 입력의 source를 쓴다", async ({ text, prompt }) => {
    const { sdk, session, hook } = setup({ readFile: readPath });
    session.send({ text, source: "human", images: [PNG] });
    const callback = firstHook(sdk.last, "UserPromptSubmit").hooks[0]!;
    const input = { session_id: "s1", transcript_path: "/t", cwd: "/work", hook_event_name: "UserPromptSubmit", prompt };
    await callback(input as Parameters<typeof callback>[0], undefined, { signal: new AbortController().signal });
    expect(hook.mock.calls[0]?.[1]).toMatchObject({ source: "human" });
  });
});
