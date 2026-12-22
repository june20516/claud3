import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { AsyncQueue } from "../src/asyncQueue.js";
import type { HarnessEvent, RunnerEvent, TokenUsage } from "../src/harness/events.js";
import type { HookHandlers, HookInput, HookPoint } from "../src/harness/hooks.js";
import { HOOK_DENIED_MESSAGE, PLAN_MODE_CONTEXT, PLAN_MODE_DENIED_MESSAGE } from "../src/harness/permissions.js";
import { estimateCostUsd } from "../src/harness/pricing.js";
import type { PermissionPrompter } from "../src/harness/prompts.js";
import type { RecordEntry, RecordHeader } from "../src/harness/record/types.js";
import type { RecordStore, RecordWriter, SessionRecord } from "../src/harness/record/store.js";
import type {
  ModelOption,
  Runner,
  RunnerOpenParams,
  RunnerSession,
  InputImage,
  RunnerState,
  UserInput,
} from "../src/harness/runner.js";
import {
  BUSY_MESSAGE,
  CARRY_WITH_RESUME_MESSAGE,
  CLOSED_MESSAGE,
  createOnceWarning,
  HarnessSession,
  IDLE_PROMPT_MESSAGE,
  INJECTED_TOOLS_BLOCKED_MESSAGE,
  INJECTED_TURN_EMPTY_MESSAGE,
  INJECTED_TURN_FAILED_MESSAGE,
  NOT_CONNECTED_MESSAGE,
  PLAN_PROMPT_MESSAGE,
  QUESTION_PROMPT_MESSAGE,
  permissionPromptMessage,
  type HarnessSessionDeps,
} from "../src/harness/session.js";
import type { HarnessTool } from "../src/harness/tools.js";
import { carryOverSection, type CarryOver } from "../src/harness/carryOver.js";
import { emptyHarnessConfig, type ResolvedHarnessConfig } from "../src/harness/config/resolve.js";
import { skillsSection } from "../src/harness/config/skills.js";
import { ruleDeniedMessage } from "../src/harness/permissionRules/decide.js";
import { collectRules } from "../src/harness/permissionRules/match.js";
import type { RuleLists } from "../src/harness/store/types.js";
import type { UserHookSet } from "../src/harness/userHooks/handlers.js";

const CWD = "/work/app";
const RUNNER_ID = "fake-runner";
const IMAGE: InputImage = { path: "/a.png", mediaType: "image/png" };
const ZERO: TokenUsage = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
const USAGE: TokenUsage = { input: 1000, cacheRead: 2000, cacheWrite: 300, output: 400 };

class FakeRunnerSession implements RunnerSession {
  private readonly queue = new AsyncQueue<RunnerEvent>();
  readonly events: AsyncIterable<RunnerEvent> = this.queue;
  readonly sent: UserInput[] = [];
  readonly interrupt = vi.fn(async () => {});
  readonly permissionModeChanged = vi.fn(() => {});
  readonly compact = vi.fn(async (_instruction?: string) => {});
  readonly setModel = vi.fn(async (_model: string) => {});
  readonly listModels = vi.fn(async (): Promise<ModelOption[]> => [{ id: "opus", label: "Opus" }]);
  readonly close = vi.fn(async () => {
    this.queue.close();
  });
  stateValue: RunnerState | undefined;
  transcriptPathValue: string | undefined = "/sdk/h.jsonl";

  constructor(readonly params: RunnerOpenParams) {}

  transcriptPath(): string | undefined {
    return this.transcriptPathValue;
  }

  send(input: UserInput): void {
    this.sent.push(input);
  }

  state(): RunnerState | undefined {
    return this.stateValue;
  }

  emit(...events: RunnerEvent[]): void {
    for (const event of events) this.queue.push(event);
  }

  /** 실행기가 연결을 포기해 이벤트를 끝낸다 */
  end(): void {
    this.queue.close();
  }
}

class FakeRunner implements Runner {
  readonly id = RUNNER_ID;
  readonly limits = [];
  readonly sessions: FakeRunnerSession[] = [];

  open(params: RunnerOpenParams): RunnerSession {
    const session = new FakeRunnerSession(params);
    this.sessions.push(session);
    return session;
  }

  get last(): FakeRunnerSession {
    const session = this.sessions.at(-1);
    if (!session) throw new Error("실행기가 열리지 않았습니다");
    return session;
  }
}

interface WrittenRecord {
  header: RecordHeader;
  reopened: boolean;
  entries: RecordEntry[];
}

class FakeRecordStore implements RecordStore {
  readonly written: WrittenRecord[] = [];
  readonly saved = new Map<string, SessionRecord>();
  failAppend = false;
  /** writer.flush가 불릴 때. 약속을 돌려주면 flush가 그것을 기다린다 */
  onFlush: () => void | Promise<void> = () => {};

  create(header: RecordHeader): RecordWriter {
    return this.writer(header, false);
  }

  reopen(header: RecordHeader): RecordWriter {
    return this.writer(header, true);
  }

  async writeWhole(): Promise<void> {
    throw new Error("세션은 한 번에 쓰기를 쓰지 않습니다");
  }

  async appendWhole(): Promise<void> {
    throw new Error("세션은 한 번에 쓰기를 쓰지 않습니다");
  }

  async open(sessionId: string): Promise<SessionRecord | undefined> {
    return this.saved.get(sessionId);
  }

  async list() {
    return [];
  }

  async findBySdkSessionId() {
    return { ids: new Set<string>(), cache: {} };
  }

  async has(sessionId: string): Promise<boolean> {
    return this.saved.has(sessionId);
  }

  pathOf(sessionId: string, cwd: string): string {
    return `/records${cwd}/${sessionId}.jsonl`;
  }

  get last(): WrittenRecord {
    const record = this.written.at(-1);
    if (!record) throw new Error("기록이 만들어지지 않았습니다");
    return record;
  }

  private writer(header: RecordHeader, reopened: boolean): RecordWriter {
    const record: WrittenRecord = { header, reopened, entries: [] };
    this.written.push(record);
    return {
      append: (entry) => {
        if (this.failAppend) throw new Error("디스크가 가득 찼어요");
        record.entries.push(entry);
      },
      flush: async () => {
        await this.onFlush();
      },
    };
  }
}

function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function setup(overrides: Partial<HarnessSessionDeps> = {}) {
  const runner = new FakeRunner();
  const records = new FakeRecordStore();
  const events: HarnessEvent[] = [];
  const warnings: string[] = [];
  const prompter = vi.fn<PermissionPrompter>(async () => "allow");
  let nextId = 0;
  const session = new HarnessSession({
    runner,
    cwd: CWD,
    records,
    prompter,
    hookHandlers: [],
    extraTools: () => [],
    personaAppend: "",
    resolveConfig: async () => emptyHarnessConfig(CWD),
    saveAllowRules: async () => undefined,
    initialMode: "default",
    initialTotalUsd: 0,
    newSessionId: () => `h${++nextId}`,
    onWarning: (message) => warnings.push(message),
    ...overrides,
  });
  session.onEvent((event) => events.push(event));
  return { runner, records, events, warnings, prompter, session };
}

function ofType<T extends HarnessEvent["type"]>(events: HarnessEvent[], type: T): Extract<HarnessEvent, { type: T }>[] {
  return events.filter((event): event is Extract<HarnessEvent, { type: T }> => event.type === type);
}

function entriesOf<T extends RecordEntry["type"]>(entries: RecordEntry[], type: T): Extract<RecordEntry, { type: T }>[] {
  return entries.filter((entry): entry is Extract<RecordEntry, { type: T }> => entry.type === type);
}

function turnEnd(model = "claude-opus-5-5", usage: TokenUsage = USAGE): RunnerEvent {
  return { type: "turn_end", usage, model, isError: false };
}

function hookInput(partial: Partial<HookInput> & Pick<HookInput, "point">): HookInput {
  return { sessionId: "h1", cwd: CWD, permissionMode: "default", ...partial } as HookInput;
}

/** 지점의 입력을 모으는 처리기. order에 지점 이름을 남긴다 */
function recordingHandlers(points: HookPoint[], order: string[] = []) {
  const inputs: HookInput[] = [];
  const handlers: HookHandlers = {};
  for (const point of points) {
    handlers[point] = {
      run: async (input) => {
        inputs.push(input);
        order.push(input.point === "Notification" ? `${input.point}:${input.notificationType}` : input.point);
        return {};
      },
    };
  }
  return { inputs, handlers, order };
}

function toolNamed(tools: HarnessTool[], name: string): HarnessTool {
  const tool = tools.find((item) => item.name === name);
  if (!tool) throw new Error(`${name} 도구가 없습니다`);
  return tool;
}

describe("시작", () => {
  it("session_start를 내고 하네스 세션 id·cwd·모드로 실행기를 연다", async () => {
    const { runner, events, session } = setup({ model: "claude-opus-5-5", initialMode: "acceptEdits" });
    await session.start();

    expect(session.sessionId).toBe("h1");
    expect(events[0]).toEqual({ type: "session_start", sessionId: "h1", runner: RUNNER_ID, model: "claude-opus-5-5" });
    const params = runner.last.params;
    expect(params.sessionId).toBe("h1");
    expect(params.cwd).toBe(CWD);
    expect(params.model).toBe("claude-opus-5-5");
    expect(params.permissionMode()).toBe("acceptEdits");
    expect(params.resume).toBeUndefined();
  });

  it("첫 입력 때 기록 머리(실행기 id·인격·cwd)를 만든다. 입력 전에는 파일을 만들지 않는다", async () => {
    const { records, session } = setup({ persona: "유리" });
    await session.start();
    expect(records.written).toHaveLength(0);

    session.send("안녕");
    expect(records.last.header).toMatchObject({
      type: "header",
      version: 1,
      sessionId: "h1",
      cwd: CWD,
      persona: "유리",
      runner: { id: RUNNER_ID },
    });
    expect(records.last.reopened).toBe(false);
  });

  it("구성: 하네스 도구 네 개(use_skill 포함)와 extraTools, 내장 도구 끄기(Skill 포함), 구성의 MCP", async () => {
    const extra: HarnessTool = {
      name: "propose_profile_change",
      description: "d",
      inputSchema: {},
      handler: async () => ({ text: "ok" }),
    };
    const mcp = { type: "stdio" as const, command: "srv" };
    const { runner, session } = setup({
      extraTools: () => [extra],
      resolveConfig: async () => ({ ...emptyHarnessConfig(CWD), mcpServers: { srv: mcp } }),
    });
    await session.start();

    const { config } = runner.last.params;
    expect(config.tools.map((tool) => tool.name)).toEqual([
      "ask_user",
      "submit_plan",
      "update_todos",
      "use_skill",
      "propose_profile_change",
    ]);
    expect(config.disabledBuiltinTools).toEqual(["AskUserQuestion", "ExitPlanMode", "TodoWrite", "Skill"]);
    expect(config.mcpServers).toEqual({ srv: mcp });
    expect(config).not.toHaveProperty("loadExternalSettings");
    expect(config).not.toHaveProperty("thinkingSummary");
  });

  it("thinkingSummary를 주면 실행기 구성에 넘긴다", async () => {
    const { runner, session } = setup({ thinkingSummary: true });
    await session.start();
    expect(runner.last.params.config.thinkingSummary).toBe(true);
  });
});

describe("입력과 턴", () => {
  it("send → user 항목(human)·input 이벤트, 첫 입력이면 title", async () => {
    const { runner, records, events, session } = setup();
    await session.start();
    session.send("첫 질문\n둘째 줄");

    const [user] = entriesOf(records.last.entries, "user");
    expect(user).toMatchObject({ type: "user", text: "첫 질문\n둘째 줄", source: "human" });
    expect(ofType(events, "input")).toEqual([{ type: "input", entryId: user?.id, text: "첫 질문\n둘째 줄", source: "human" }]);
    expect(entriesOf(records.last.entries, "title")).toEqual([{ type: "title", title: "첫 질문 둘째 줄" }]);
    expect(runner.last.sent).toEqual([{ text: "첫 질문\n둘째 줄", source: "human" }]);

    runner.last.emit(turnEnd());
    await tick();
    session.send("두 번째");
    expect(entriesOf(records.last.entries, "title")).toHaveLength(1);
  });

  it("빈 입력은 보내지 않는다", async () => {
    const { runner, session } = setup();
    await session.start();
    session.send("   ");
    expect(runner.last.sent).toEqual([]);
  });

  it("text_delta 여러 개 + turn_end → assistant 항목 하나, turn_end 항목, turn_result 비용과 누적", async () => {
    const { runner, records, events, session } = setup({ initialTotalUsd: 0.5 });
    await session.start();
    session.send("질문");
    runner.last.emit({ type: "text_delta", text: "안녕" }, { type: "text_delta", text: "하세요" }, turnEnd());
    await tick();

    const cost = estimateCostUsd("claude-opus-5-5", USAGE);
    expect(cost).toBeGreaterThan(0);
    expect(entriesOf(records.last.entries, "assistant")).toEqual([
      expect.objectContaining({ type: "assistant", text: "안녕하세요" }),
    ]);
    expect(entriesOf(records.last.entries, "turn_end")).toEqual([
      expect.objectContaining({ model: "claude-opus-5-5", usage: USAGE, costUsd: cost, isError: false }),
    ]);
    expect(ofType(events, "turn_result")).toEqual([
      { type: "turn_result", usage: USAGE, model: "claude-opus-5-5", costUsd: cost, totalCostUsd: 0.5 + cost, isError: false },
    ]);
    expect(ofType(events, "text_delta").map((event) => event.text)).toEqual(["안녕", "하세요"]);

    session.send("또");
    runner.last.emit(turnEnd());
    await tick();
    expect(ofType(events, "turn_result")[1]?.totalCostUsd).toBeCloseTo(0.5 + 2 * cost);
    expect(session.totalCostUsd).toBeCloseTo(0.5 + 2 * cost);
  });

  it("turn_end에 모델별 사용량이 있으면 그것으로 비용을 낸다(서브에이전트 모델·웹 검색 포함)", async () => {
    const { runner, records, events, session } = setup();
    await session.start();
    session.send("질문");
    const usageByModel = {
      "claude-opus-5-5": { ...USAGE, webSearchRequests: 1 },
      "claude-haiku-5-5": { ...USAGE, webSearchRequests: 0 },
    };
    runner.last.emit({ type: "turn_end", usage: USAGE, model: "claude-opus-5-5", isError: false, usageByModel });
    await tick();

    const expected = estimateCostUsd("claude-opus-5-5", USAGE) + estimateCostUsd("claude-haiku-5-5", USAGE) + 0.01;
    expect(ofType(events, "turn_result")[0]?.costUsd).toBeCloseTo(expected);
    expect(entriesOf(records.last.entries, "turn_end")[0]?.costUsd).toBeCloseTo(expected);
    expect(session.totalCostUsd).toBeCloseTo(expected);
  });

  it("turn_result는 실행기의 usageByModel을 싣고, 없으면 싣지 않는다", async () => {
    const { runner, events, session } = setup();
    await session.start();
    session.send("질문");
    const usageByModel = { "claude-opus-5-5": { ...USAGE, webSearchRequests: 2 } };
    runner.last.emit({ type: "turn_end", usage: USAGE, model: "claude-opus-5-5", isError: false, usageByModel });
    await tick();
    runner.last.emit(turnEnd());
    await tick();

    const results = ofType(events, "turn_result");
    expect(results[0]?.usageByModel).toEqual(usageByModel);
    expect(results[1]).not.toHaveProperty("usageByModel");
  });

  it("thinking_delta는 화면에만 내고 기록하지 않는다", async () => {
    const { runner, records, events, session } = setup();
    await session.start();
    session.send("질문");
    runner.last.emit({ type: "thinking_delta", text: "음" }, turnEnd());
    await tick();
    expect(ofType(events, "thinking_delta")).toHaveLength(1);
    expect(records.last.entries.map((entry) => entry.type)).toEqual(["user", "title", "turn_end"]);
  });

  it("agentId 있는 글은 소속별로 따로 모아 agentId를 붙여 기록한다", async () => {
    const { runner, records, session } = setup();
    await session.start();
    session.send("질문");
    runner.last.emit(
      { type: "text_delta", text: "본" },
      { type: "agent_start", agentId: "a1", description: "조사", agentType: "Explore" },
      { type: "text_delta", text: "서브", agentId: "a1" },
      { type: "agent_end", agentId: "a1", isError: false },
      { type: "text_delta", text: "문" },
      turnEnd(),
    );
    await tick();

    const assistants = entriesOf(records.last.entries, "assistant");
    expect(assistants.map((entry) => [entry.text, entry.agentId])).toEqual([
      ["본", undefined],
      ["서브", "a1"],
      ["문", undefined],
    ]);
    expect(assistants[0]).not.toHaveProperty("agentId");
  });

  it("agent_start는 부른 쪽(parentAgentId)의 쌓인 글을 먼저 기록한다", async () => {
    const { runner, records, session } = setup();
    await session.start();
    session.send("질문");
    runner.last.emit(
      { type: "agent_start", agentId: "a1", description: "d", agentType: "t" },
      { type: "text_delta", text: "본" },
      { type: "text_delta", text: "a1 글", agentId: "a1" },
      { type: "agent_start", agentId: "a2", description: "d", agentType: "t", parentAgentId: "a1" },
      { type: "text_delta", text: "a2 글", agentId: "a2" },
      turnEnd(),
    );
    await tick();
    const assistants = entriesOf(records.last.entries, "assistant");
    expect(assistants.map((entry) => [entry.text, entry.agentId])).toEqual([
      ["a1 글", "a1"],
      ["본", undefined],
      ["a2 글", "a2"],
    ]);
  });

  it("tool_start/tool_end → tool_call/tool_result(결과 앞 4,000자), 앞의 글을 먼저 기록", async () => {
    const { runner, records, session } = setup();
    await session.start();
    session.send("질문");
    const longResult = "가".repeat(4500);
    runner.last.emit(
      { type: "text_delta", text: "읽어 볼게요" },
      { type: "tool_start", toolUseId: "t1", name: "Read", summary: "a.ts", input: { file_path: "a.ts" } },
      { type: "tool_end", toolUseId: "t1", isError: false, summary: "가가가…", resultText: longResult },
      { type: "tool_start", toolUseId: "t2", name: "Bash", summary: "ls", input: { command: "ls" }, agentId: "a1" },
      { type: "tool_end", toolUseId: "t2", isError: true, summary: "실패", agentId: "a1" },
      turnEnd(),
    );
    await tick();

    const types = records.last.entries.map((entry) => entry.type);
    expect(types).toEqual(["user", "title", "assistant", "tool_call", "tool_result", "tool_call", "tool_result", "turn_end"]);
    const calls = entriesOf(records.last.entries, "tool_call");
    expect(calls[0]).toMatchObject({ toolUseId: "t1", name: "Read", input: { file_path: "a.ts" } });
    expect(calls[0]).not.toHaveProperty("agentId");
    expect(calls[1]).toMatchObject({ toolUseId: "t2", name: "Bash", agentId: "a1" });
    const results = entriesOf(records.last.entries, "tool_result");
    expect(results[0]).toMatchObject({ toolUseId: "t1", isError: false });
    expect(results[0]?.text).toBe("가".repeat(4000));
    expect(results[1]).toMatchObject({ toolUseId: "t2", isError: true, text: "실패", agentId: "a1" });
  });

  it("tool_result 기록은 resultText를 쓰고 화면에는 요약을 낸다", async () => {
    const { runner, records, events, session } = setup();
    await session.start();
    session.send("질문");
    runner.last.emit(
      { type: "tool_start", toolUseId: "t1", name: "Bash", summary: "ls", input: { command: "ls" } },
      { type: "tool_end", toolUseId: "t1", isError: false, summary: "a.ts", resultText: "a.ts\nb.ts\nc.ts" },
      turnEnd(),
    );
    await tick();
    expect(entriesOf(records.last.entries, "tool_result")[0]?.text).toBe("a.ts\nb.ts\nc.ts");
    expect(ofType(events, "tool_end")[0]?.summary).toBe("a.ts");
  });

  it("글 없이 그림만 보내면 실행기·기록·input 이벤트에 그림을 싣고, title은 첫 글 있는 입력에서 쓴다", async () => {
    const { runner, records, events, session } = setup();
    await session.start();
    session.send("", [IMAGE]);

    expect(runner.last.sent).toEqual([{ text: "", source: "human", images: [IMAGE] }]);
    const [user] = entriesOf(records.last.entries, "user");
    expect(user?.images).toEqual(["/a.png"]);
    expect(ofType(events, "input")).toEqual([
      { type: "input", entryId: user?.id, text: "", source: "human", images: ["/a.png"] },
    ]);
    expect(entriesOf(records.last.entries, "title")).toEqual([]);

    runner.last.emit(turnEnd());
    await tick();
    session.send("이 그림 뭐야");
    expect(entriesOf(records.last.entries, "title")).toEqual([{ type: "title", title: "이 그림 뭐야" }]);
  });

  it("그림 목록이 비면 images 필드를 넣지 않고, 글도 없으면 보내지 않는다", async () => {
    const { runner, records, session } = setup();
    await session.start();
    session.send("  ", []);
    expect(runner.last.sent).toEqual([]);

    session.send("안녕", []);
    expect(runner.last.sent).toEqual([{ text: "안녕", source: "human" }]);
    expect(entriesOf(records.last.entries, "user")[0]).not.toHaveProperty("images");
  });

  it("턴 중 보낸 그림 입력은 보관했다가 그림을 실은 채 보낸다", async () => {
    const { runner, session } = setup();
    await session.start();
    session.send("하나");
    session.send("둘째", [IMAGE]);
    runner.last.emit(turnEnd());
    await tick();

    expect(runner.last.sent[1]).toEqual({ text: "둘째", source: "human", images: [IMAGE] });
  });

  it("턴 중 send는 보관했다가 turn_end 뒤 보낸다", async () => {
    const { runner, events, session } = setup();
    await session.start();
    session.send("하나");
    session.send("둘");
    session.send("셋");
    expect(runner.last.sent.map((input) => input.text)).toEqual(["하나"]);
    expect(session.isBusy).toBe(true);

    runner.last.emit(turnEnd());
    await tick();
    expect(runner.last.sent.map((input) => input.text)).toEqual(["하나", "둘"]);
    expect(ofType(events, "input").map((event) => event.text)).toEqual(["하나", "둘"]);

    runner.last.emit(turnEnd());
    await tick();
    runner.last.emit(turnEnd());
    await tick();
    expect(runner.last.sent.map((input) => input.text)).toEqual(["하나", "둘", "셋"]);
    expect(session.isBusy).toBe(false);
  });

  it("끊김으로 닫힌 턴(disconnected)은 비용 0, 보관한 입력을 버리고 취소를 알린다", async () => {
    const { runner, events, session } = setup({ initialTotalUsd: 0.25 });
    await session.start();
    session.send("하나");
    session.send("둘");
    runner.last.emit(
      { type: "error", message: "SDK 연결이 종료되었습니다" },
      { type: "turn_end", usage: ZERO, model: "", isError: true, disconnected: true },
    );
    await tick();

    expect(ofType(events, "error").map((event) => event.message)).toEqual([
      "SDK 연결이 종료되었습니다",
      "재연결로 대기 중 입력이 취소되었습니다",
    ]);
    expect(ofType(events, "turn_result")).toEqual([
      { type: "turn_result", usage: ZERO, model: "", costUsd: 0, totalCostUsd: 0.25, isError: true },
    ]);
    expect(runner.last.sent.map((input) => input.text)).toEqual(["하나"]);
    expect(session.isBusy).toBe(false);
  });

  it("끊김이어도 보관한 입력이 없으면 취소 알림을 내지 않는다", async () => {
    const { runner, events, session } = setup();
    await session.start();
    session.send("하나");
    runner.last.emit({ type: "turn_end", usage: ZERO, model: "", isError: true, disconnected: true });
    await tick();
    expect(ofType(events, "error")).toEqual([]);
  });

  it("일반 실패 turn_end 뒤에는 보관한 입력을 보낸다", async () => {
    const { runner, session } = setup();
    await session.start();
    session.send("하나");
    session.send("둘");
    runner.last.emit({ type: "error", message: "SDK 메시지를 읽지 못했습니다" }, { type: "turn_end", usage: ZERO, model: "", isError: true });
    await tick();
    expect(runner.last.sent.map((input) => input.text)).toEqual(["하나", "둘"]);
  });

  it("turn_end의 errorMessage를 turn_result에 넘긴다", async () => {
    const { runner, events, session } = setup();
    await session.start();
    session.send("하나");
    runner.last.emit({ type: "turn_end", usage: ZERO, model: "m", isError: true, errorMessage: "한도 초과" });
    await tick();
    expect(ofType(events, "turn_result")[0]).toMatchObject({ isError: true, errorMessage: "한도 초과" });
  });

  it("interrupt는 턴 중일 때만 실행기에 보내고 보관한 입력을 버린다", async () => {
    const { runner, session } = setup();
    await session.start();
    await session.interrupt();
    expect(runner.last.interrupt).not.toHaveBeenCalled();

    session.send("하나");
    session.send("둘");
    await session.interrupt();
    expect(runner.last.interrupt).toHaveBeenCalledTimes(1);
    runner.last.emit(turnEnd());
    await tick();
    expect(runner.last.sent.map((input) => input.text)).toEqual(["하나"]);
  });

  it("기록 쓰기가 던지면 경고를 한 번 내고 턴은 계속한다", async () => {
    const { runner, records, events, warnings, session } = setup();
    await session.start();
    records.failAppend = true;
    session.send("하나");
    runner.last.emit({ type: "text_delta", text: "답" }, turnEnd());
    await tick();

    expect(runner.last.sent.map((input) => input.text)).toEqual(["하나"]);
    expect(ofType(events, "turn_result")).toHaveLength(1);
    expect(warnings).toEqual(["세션 기록을 쓰지 못했어요: 디스크가 가득 찼어요"]);
  });

  it("compact_done → compact 항목", async () => {
    const { runner, records, events, session } = setup();
    await session.start();
    session.send("하나");
    runner.last.emit({ type: "compact_done", trigger: "auto", preTokens: 1000, postTokens: 200 }, turnEnd());
    await tick();
    expect(entriesOf(records.last.entries, "compact")).toEqual([
      expect.objectContaining({ trigger: "auto", preTokens: 1000, postTokens: 200 }),
    ]);
    expect(ofType(events, "compact_done")).toHaveLength(1);
  });

  it("runner_state → runner_state 항목(실행기 상태의 값), 화면에는 내지 않는다", async () => {
    const { runner, records, events, session } = setup();
    await session.start();
    session.send("하나");
    runner.last.stateValue = { runnerId: RUNNER_ID, value: { sdkSessionId: "sdk-1" } };
    runner.last.emit({ type: "runner_state" });
    await tick();
    expect(entriesOf(records.last.entries, "runner_state")).toEqual([{ type: "runner_state", state: { sdkSessionId: "sdk-1" } }]);
    expect(events.some((event) => (event.type as string) === "runner_state")).toBe(false);
  });

  it("리스너가 던져도 경고 한 번 뒤 세션은 계속한다", async () => {
    const { runner, warnings, events, session } = setup();
    session.onEvent(() => {
      throw new Error("화면 고장");
    });
    await session.start();
    session.send("하나");
    runner.last.emit({ type: "text_delta", text: "답" }, turnEnd());
    await tick();
    session.send("둘");

    expect(ofType(events, "turn_result")).toHaveLength(1);
    expect(runner.last.sent.map((input) => input.text)).toEqual(["하나", "둘"]);
    expect(ofType(events, "session_closed")).toEqual([]);
    expect(warnings).toEqual(["화면에 이벤트를 전하지 못했어요: 화면 고장"]);
  });

  it("첫 입력 전에 온 runner_state는 파일을 만들지 않고, 첫 입력 때 머리 다음에 쓴다", async () => {
    const { runner, records, session } = setup();
    await session.start();
    runner.last.stateValue = { runnerId: RUNNER_ID, value: { sdkSessionId: "sdk-0" } };
    runner.last.emit({ type: "runner_state" });
    await tick();
    expect(records.written).toHaveLength(0);

    runner.last.stateValue = { runnerId: RUNNER_ID, value: { sdkSessionId: "sdk-1" } };
    runner.last.emit({ type: "runner_state" });
    await tick();
    session.send("하나");
    expect(records.last.entries.map((entry) => entry.type)).toEqual(["runner_state", "user", "title"]);
    expect(records.last.entries[0]).toEqual({ type: "runner_state", state: { sdkSessionId: "sdk-1" } });
  });

  it("start 전에 보낸 입력은 보관했다가 연결이 열리면 보낸다", async () => {
    const { runner, session } = setup();
    session.send("일찍");
    await session.start();
    expect(runner.last.sent.map((input) => input.text)).toEqual(["일찍"]);
  });

  it("턴 중 interrupt 직후 새 send는 보관했다가 turn_end 뒤 보낸다", async () => {
    const { runner, session } = setup();
    await session.start();
    session.send("하나");
    session.send("버려질 것");
    await session.interrupt();
    session.send("새 입력");
    expect(runner.last.sent.map((input) => input.text)).toEqual(["하나"]);
    runner.last.emit({ type: "turn_end", usage: ZERO, model: "m", isError: true });
    await tick();
    expect(runner.last.sent.map((input) => input.text)).toEqual(["하나", "새 입력"]);
  });

  it("실행기가 이벤트를 끝내면 세션을 닫는다", async () => {
    const { runner, events, session } = setup();
    await session.start();
    runner.last.end();
    await tick();
    expect(ofType(events, "session_closed")).toEqual([
      { type: "session_closed", sessionId: "h1", totalCostUsd: 0, resumable: false },
    ]);
  });
});

describe("권한 모드와 훅", () => {
  it("setPermissionMode → 상태·permission_mode 이벤트, 실행기에 알림", async () => {
    const { runner, events, session } = setup();
    await session.start();
    await session.setPermissionMode("plan");

    expect(session.currentPermissionMode).toBe("plan");
    expect(ofType(events, "permission_mode")).toEqual([{ type: "permission_mode", mode: "plan" }]);
    expect(runner.last.params.permissionMode()).toBe("plan");
    expect(runner.last.permissionModeChanged).toHaveBeenCalledTimes(1);

    await session.setPermissionMode("plan");
    expect(runner.last.permissionModeChanged).toHaveBeenCalledTimes(1);
  });

  it("계획 모드면 UserPromptSubmit 결과에 PLAN_MODE_CONTEXT, 다른 처리기 맥락과 이어진다", async () => {
    const persona: HookHandlers = { UserPromptSubmit: { run: async () => ({ additionalContext: "[유리 상태]" }) } };
    const { runner, session } = setup({ hookHandlers: [persona] });
    await session.start();
    const { callbacks } = runner.last.params;
    const input = hookInput({ point: "UserPromptSubmit", prompt: "x", source: "human" });

    expect(await callbacks.hook("UserPromptSubmit", input)).toEqual({ additionalContext: "[유리 상태]" });
    await session.setPermissionMode("plan");
    expect(await callbacks.hook("UserPromptSubmit", input)).toEqual({
      additionalContext: `${PLAN_MODE_CONTEXT}\n\n[유리 상태]`,
    });
  });

  it("계획 모드면 PreToolUse에서 편집 도구·Bash를 막는다(설정 allow 규칙으로 canUseTool을 건너뛰는 경우)", async () => {
    const { runner, session } = setup();
    await session.start();
    const { callbacks } = runner.last.params;
    const bash = hookInput({ point: "PreToolUse", toolName: "Bash", toolInput: { command: "rm x" }, toolUseId: "t1" });
    const read = hookInput({ point: "PreToolUse", toolName: "Read", toolInput: {}, toolUseId: "t2" });

    expect(await callbacks.hook("PreToolUse", bash)).toEqual({});
    await session.setPermissionMode("plan");
    expect(await callbacks.hook("PreToolUse", bash)).toEqual({
      block: { reason: PLAN_MODE_DENIED_MESSAGE },
      permissionDecision: "deny",
    });
    expect(await callbacks.hook("PreToolUse", read)).toEqual({});
  });

  it("canUseTool은 권한 판단을 따른다: 계획 모드 거절, 기본 모드는 사용자에게 묻기", async () => {
    const { runner, prompter, session } = setup();
    await session.start();
    const { callbacks } = runner.last.params;
    const request = { toolName: "Edit", toolUseId: "t1", input: {}, summary: "a.ts" };

    expect(await callbacks.canUseTool(request)).toEqual({ behavior: "allow" });
    expect(prompter).toHaveBeenCalledTimes(1);
    await session.setPermissionMode("plan");
    expect(await callbacks.canUseTool(request)).toEqual({ behavior: "deny", message: PLAN_MODE_DENIED_MESSAGE });
  });

  it("hookTimeoutMs는 등록한 처리기의 시간 제한을 잇는다", async () => {
    const memory: HookHandlers = { PreCompact: { run: async () => ({}), timeoutMs: 20_000 } };
    const { runner, session } = setup({ hookHandlers: [memory] });
    await session.start();
    const { callbacks } = runner.last.params;
    expect(callbacks.hookTimeoutMs?.("PreCompact")).toBe(20_000);
    expect(callbacks.hookTimeoutMs?.("Stop")).toBeUndefined();
  });

  it("Stop 훅을 부르기 전에 본 대화의 모은 글을 기록하고 쓰기를 마친다(Stop이 turn_end보다 먼저 온다)", async () => {
    let seen: string[] = [];
    let flushedBeforeHook = false;
    let flushed = false;
    const { runner, records, session } = setup({
      hookHandlers: [
        {
          Stop: {
            run: async () => {
              seen = entriesOf(records.last.entries, "assistant").map((entry) => entry.text);
              flushedBeforeHook = flushed;
              return {};
            },
          },
        },
      ],
    });
    await session.start();
    session.send("질문");
    const writer = records.last;
    runner.last.emit({ type: "text_delta", text: "마지막 답" }, { type: "text_delta", text: "이에요" });
    await tick();
    records.onFlush = () => {
      flushed = true;
    };
    await runner.last.params.callbacks.hook("Stop", hookInput({ point: "Stop" }));
    expect(seen).toEqual(["마지막 답이에요"]);
    expect(flushedBeforeHook).toBe(true);

    runner.last.emit(turnEnd());
    await tick();
    expect(entriesOf(writer.entries, "assistant").map((entry) => entry.text)).toEqual(["마지막 답이에요"]);
  });

  it("훅 처리기가 던지면 경고하고 나머지 결과를 돌려준다", async () => {
    const broken: HookHandlers = { Stop: { run: async () => { throw new Error("고장"); } } };
    const { runner, warnings, session } = setup({ hookHandlers: [broken] });
    await session.start();
    expect(await runner.last.params.callbacks.hook("Stop", hookInput({ point: "Stop" }))).toEqual({});
    expect(warnings).toEqual(["훅 처리기 실패(Stop): 고장"]);
  });
});

describe("하네스 도구", () => {
  it("update_todos 처리 → todo_update 이벤트", async () => {
    const { runner, events, session } = setup();
    await session.start();
    const tool = toolNamed(runner.last.params.config.tools, "update_todos");
    const items = [{ text: "테스트 쓰기", status: "in_progress" }];
    await tool.handler({ items }, new AbortController().signal);
    expect(ofType(events, "todo_update")).toEqual([{ type: "todo_update", items }]);
  });

  it("submit_plan 승인 → 모드가 바뀐다", async () => {
    const prompter = vi.fn<PermissionPrompter>(async () => "allowAcceptEdits");
    const { runner, session } = setup({ prompter, initialMode: "plan" });
    await session.start();
    const tool = toolNamed(runner.last.params.config.tools, "submit_plan");
    await tool.handler({ plan: "1. 고친다" }, new AbortController().signal);
    expect(session.currentPermissionMode).toBe("acceptEdits");
  });

  it("ask_user는 askUser로 묻는다", async () => {
    const askUser = vi.fn(async () => ({ "어느 쪽?": "왼쪽" }));
    const { runner, session } = setup({ askUser });
    await session.start();
    const tool = toolNamed(runner.last.params.config.tools, "ask_user");
    const questions = [{ question: "어느 쪽?", header: "방향", options: [{ label: "왼쪽", description: "" }, { label: "오른쪽", description: "" }], multiSelect: false }];
    const result = await tool.handler({ questions }, new AbortController().signal);
    expect(askUser).toHaveBeenCalledTimes(1);
    expect(result.text).toContain("답: 왼쪽");
  });

  it("askUser가 없으면 ask_user는 답할 수 없음으로 돌려준다", async () => {
    const { runner, session } = setup();
    await session.start();
    const tool = toolNamed(runner.last.params.config.tools, "ask_user");
    const questions = [{ question: "어느 쪽?", header: "방향", options: [{ label: "왼쪽", description: "" }, { label: "오른쪽", description: "" }], multiSelect: false }];
    const result = await tool.handler({ questions }, new AbortController().signal);
    expect(result).toEqual({ text: "이 화면에서는 질문에 답할 수 없습니다", isError: true });
  });
});

describe("모델·압축", () => {
  it("setModel은 실행기에 보내고 다음 연결에 쓴다. 턴 중이면 던진다", async () => {
    const { runner, session } = setup();
    await session.start();
    await session.setModel("claude-sonnet-5-5");
    expect(runner.last.setModel).toHaveBeenCalledWith("claude-sonnet-5-5");
    expect(session.currentModel).toBe("claude-sonnet-5-5");

    session.send("하나");
    await expect(session.setModel("x")).rejects.toThrow("턴이 끝난 뒤 다시 입력해 주세요");

    runner.last.emit(turnEnd());
    await tick();
    await session.replace();
    expect(runner.last.params.model).toBe("claude-sonnet-5-5");
  });

  it("실행기가 보고한 모델(model_reported)은 currentModel에 보이고 화면 이벤트로는 내지 않는다. 재연결에는 요청한 모델을 넘긴다", async () => {
    const { runner, events, session } = setup();
    await session.start();
    expect(session.currentModel).toBeUndefined();
    runner.last.emit({ type: "model_reported", model: "claude-opus-5-5" });
    await tick();
    expect(session.currentModel).toBe("claude-opus-5-5");
    expect(events.some((event) => (event.type as string) === "model_reported")).toBe(false);

    await session.replace();
    expect(runner.last.params).not.toHaveProperty("model");
  });

  it("setModel 뒤에는 요청한 모델을 보이다가 실행기가 보고하면 그 모델로 바꾼다", async () => {
    const { runner, session } = setup({ model: "opus" });
    await session.start();
    runner.last.emit({ type: "model_reported", model: "claude-opus-5-5" });
    await tick();
    await session.setModel("sonnet");
    expect(session.currentModel).toBe("sonnet");
    expect(session.requestedModel).toBe("sonnet");
    runner.last.emit({ type: "model_reported", model: "claude-sonnet-5-5" });
    await tick();
    expect(session.currentModel).toBe("claude-sonnet-5-5");
    await session.replace();
    expect(runner.last.params.model).toBe("sonnet");
  });

  it("listModels는 실행기 목록을 돌려준다", async () => {
    const { session } = setup();
    await session.start();
    expect(await session.listModels()).toEqual([{ id: "opus", label: "Opus" }]);
  });

  it("compact() → 실행기 compact, turn_end까지 턴 중", async () => {
    const { runner, session } = setup();
    await session.start();
    await session.compact("요약 위주로");
    expect(runner.last.compact).toHaveBeenCalledWith("요약 위주로");
    expect(session.isBusy).toBe(true);

    session.send("다음");
    expect(runner.last.sent).toEqual([]);
    runner.last.emit(turnEnd());
    await tick();
    expect(runner.last.sent.map((input) => input.text)).toEqual(["다음"]);
  });
});

describe("압축 실패", () => {
  it("compact가 던지면 busy를 되돌리고 다시 던진다", async () => {
    const { runner, session } = setup();
    await session.start();
    runner.last.compact.mockRejectedValueOnce(new Error("압축 불가"));
    await expect(session.compact()).rejects.toThrow("압축 불가");
    expect(session.isBusy).toBe(false);
    session.send("다음");
    expect(runner.last.sent.map((input) => input.text)).toEqual(["다음"]);
  });
});

describe("교체와 닫기", () => {
  function savedRecord(runnerId: string, state: unknown): SessionRecord {
    const entries: RecordEntry[] = [
      { type: "user", id: "e1", at: "t", text: "예전 질문", source: "human" },
      { type: "assistant", id: "e2", at: "t", text: "예전 답" },
    ];
    const record: SessionRecord = {
      header: { type: "header", version: 1, sessionId: "s1", cwd: CWD, createdAt: "c", persona: "유리", runner: { id: runnerId } },
      entries,
      title: "예전 질문",
    };
    if (state !== undefined) record.runnerState = state;
    return record;
  }

  /** records.open을 release할 때까지 붙잡는다 */
  function holdOpen(records: FakeRecordStore): () => void {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const open = records.open.bind(records);
    records.open = async (sessionId: string) => {
      await gate;
      return open(sessionId);
    };
    return release;
  }

  it("replace가 기록을 읽는 동안 보낸 입력은 옛 연결이 아니라 새 연결에 보낸다", async () => {
    const { runner, records, session } = setup();
    records.saved.set("s2", savedRecord(RUNNER_ID, { sdk: "x" }));
    await session.start();
    const first = runner.last;
    const release = holdOpen(records);
    const replacing = session.replace("s2");
    session.send("중간");
    expect(first.sent).toEqual([]);

    release();
    await replacing;
    expect(first.sent).toEqual([]);
    expect(runner.last.sent.map((input) => input.text)).toEqual(["중간"]);
  });

  it("기록을 읽지 못해 지금 세션을 두면 읽는 동안 보낸 입력을 지금 연결에 보낸다", async () => {
    const { runner, records, session } = setup();
    await session.start();
    const release = holdOpen(records);
    const replacing = session.replace("none");
    session.send("중간");
    expect(runner.last.sent).toEqual([]);

    release();
    expect(await replacing).toBe(false);
    expect(runner.sessions).toHaveLength(1);
    expect(runner.last.sent.map((input) => input.text)).toEqual(["중간"]);
  });

  it("기록을 읽는 동안 옛 연결의 turn_end가 와도 보관한 입력을 옛 연결에 보내지 않는다", async () => {
    const { runner, records, session } = setup();
    records.saved.set("s2", savedRecord(RUNNER_ID, { sdk: "x" }));
    await session.start();
    const first = runner.last;
    const release = holdOpen(records);
    const replacing = session.replace("s2");
    session.send("중간");
    first.emit(turnEnd());
    await tick();
    expect(first.sent).toEqual([]);

    release();
    await replacing;
    expect(runner.last.sent.map((input) => input.text)).toEqual(["중간"]);
  });

  it("글 없는 그림 입력만 있는 기록을 이어가면 첫 글 있는 입력에서 title을 쓴다", async () => {
    const { records, session } = setup();
    records.saved.set("s1", {
      header: { type: "header", version: 1, sessionId: "s1", cwd: CWD, createdAt: "c", runner: { id: RUNNER_ID } },
      entries: [{ type: "user", id: "e1", at: "t", text: "", source: "human", images: ["/a.png"] }],
      runnerState: { sdk: "x" },
    });
    await session.start("s1");
    session.send("이제 설명해 줘");
    expect(entriesOf(records.last.entries, "title")).toEqual([{ type: "title", title: "이제 설명해 줘" }]);
  });

  it("recordHandoffOut은 기록 끝에 handoff_out을 쓰고 쓰기가 끝나길 기다린다", async () => {
    const { runner, records, session } = setup();
    await session.start();
    session.send("하나");
    runner.last.emit(turnEnd());
    await tick();
    let releaseFlush: () => void = () => {};
    records.onFlush = () =>
      new Promise<void>((resolve) => {
        releaseFlush = resolve;
      });
    let done = false;

    const recording = session.recordHandoffOut({ toPersona: "yuri", toDisplayName: "유리", toSessionId: "n1" }).then(() => {
      done = true;
    });
    await tick();
    // 쓰기가 끝나기 전에는 끝나지 않는다
    expect(done).toBe(false);
    releaseFlush();
    await recording;

    expect(records.last.entries.at(-1)).toMatchObject({
      type: "handoff_out",
      toPersona: "yuri",
      toDisplayName: "유리",
      toSessionId: "n1",
    });
  });

  it("교체가 기록을 읽는 동안의 recordHandoffOut은 쓰지 않는다(옛 기록 파일을 다시 열지 않음)", async () => {
    const { runner, records, session } = setup();
    records.saved.set("s2", savedRecord(RUNNER_ID, { sdk: "x" }));
    await session.start();
    session.send("하나");
    runner.last.emit(turnEnd());
    await tick();
    const release = holdOpen(records);
    const replacing = session.replace("s2");
    await session.recordHandoffOut({ toPersona: "yuri" });
    release();
    await replacing;
    const handoffs = records.written.flatMap((record) => record.entries).filter((entry) => entry.type === "handoff_out");
    expect(handoffs).toEqual([]);
  });

  it("교체가 기록을 읽는 동안 compact·setModel은 바쁨으로 거절한다", async () => {
    const { runner, records, session } = setup();
    records.saved.set("s2", savedRecord(RUNNER_ID, { sdk: "x" }));
    await session.start();
    const release = holdOpen(records);
    const replacing = session.replace("s2");
    await expect(session.compact()).rejects.toThrow(BUSY_MESSAGE);
    await expect(session.setModel("m2")).rejects.toThrow(BUSY_MESSAGE);
    release();
    await replacing;
    expect(runner.sessions[0]?.compact).not.toHaveBeenCalled();
  });

  it("기록 파일이 없는 세션의 recordHandoffOut은 아무것도 쓰지 않는다", async () => {
    const { records, session } = setup();
    await session.start();
    await session.recordHandoffOut({ toPersona: "yuri" });
    expect(records.written).toEqual([]);
  });

  it("replace() → 새 세션 id, 옛 실행기 세션 닫기, 누적 비용 0부터", async () => {
    const { runner, events, session } = setup({ initialTotalUsd: 1 });
    await session.start();
    const first = runner.last;
    await session.replace();

    expect(first.close).toHaveBeenCalledTimes(1);
    expect(runner.sessions).toHaveLength(2);
    expect(session.sessionId).toBe("h2");
    expect(runner.last.params.sessionId).toBe("h2");
    expect(ofType(events, "session_start").map((event) => event.sessionId)).toEqual(["h1", "h2"]);
    expect(session.totalCostUsd).toBe(0);
    expect(ofType(events, "session_closed")).toEqual([]);
  });

  it("replace(\"s1\") → history 이벤트와 resume 상태로 open, 같은 기록에 이어 쓴다", async () => {
    const { runner, records, events, session } = setup();
    records.saved.set("s1", savedRecord(RUNNER_ID, { sdkSessionId: "sdk-1" }));
    await session.start();
    await session.replace("s1");

    expect(session.sessionId).toBe("s1");
    expect(ofType(events, "history")).toEqual([{ type: "history", entries: savedRecord(RUNNER_ID, undefined).entries }]);
    expect(runner.last.params.resume).toEqual({ runnerId: RUNNER_ID, value: { sdkSessionId: "sdk-1" } });
    expect(runner.last.params.sessionId).toBe("s1");

    session.send("이어서");
    expect(records.last.reopened).toBe(true);
    expect(records.last.header.sessionId).toBe("s1");
    expect(entriesOf(records.last.entries, "title")).toEqual([]);
  });

  it("다른 실행기의 기록이면 error를 내고 지금 세션을 그대로 둔다", async () => {
    const { runner, records, events, session } = setup();
    records.saved.set("s1", savedRecord("other-runner", { x: 1 }));
    await session.start();
    await session.replace("s1");

    expect(ofType(events, "error")).toEqual([{ type: "error", message: "이 대화는 다른 실행기에서 만들어져 이어갈 수 없어요" }]);
    expect(runner.sessions).toHaveLength(1);
    expect(session.sessionId).toBe("h1");
  });

  it("실행기 상태가 없는 기록도 이어갈 수 없다", async () => {
    const { runner, records, events, session } = setup();
    records.saved.set("s1", savedRecord(RUNNER_ID, undefined));
    await session.start();
    await session.replace("s1");
    expect(ofType(events, "error")[0]?.message).toBe("이 대화는 다른 실행기에서 만들어져 이어갈 수 없어요");
    expect(runner.sessions).toHaveLength(1);
  });

  it("없는 기록이면 error", async () => {
    const { runner, events, session } = setup();
    await session.start();
    await session.replace("none");
    expect(ofType(events, "error")[0]?.message).toBe("이전 대화를 찾지 못했어요");
    expect(runner.sessions).toHaveLength(1);
  });

  it("start(resume)는 처음부터 그 기록으로 연다", async () => {
    const { runner, records, session } = setup();
    records.saved.set("s1", savedRecord(RUNNER_ID, { sdkSessionId: "sdk-1" }));
    await session.start("s1");
    expect(runner.sessions).toHaveLength(1);
    expect(runner.last.params.resume).toEqual({ runnerId: RUNNER_ID, value: { sdkSessionId: "sdk-1" } });
  });

  it("start(resume)가 이어갈 수 없으면 error를 내고 새 id로 연다", async () => {
    const { runner, records, events, session } = setup();
    records.saved.set("s1", savedRecord("other-runner", { x: 1 }));
    await session.start("s1");
    expect(ofType(events, "error")[0]?.message).toBe("이 대화는 다른 실행기에서 만들어져 이어갈 수 없어요");
    expect(runner.sessions).toHaveLength(1);
    expect(runner.last.params.resume).toBeUndefined();
    expect(session.sessionId).toBe("h1");
    expect(runner.last.params.sessionId).toBe("h1");
  });

  it("replace가 옛 연결을 닫는 동안 보낸 입력은 새 연결에 보낸다", async () => {
    const { runner, session } = setup();
    await session.start();
    const first = runner.last;
    let releaseClose: () => void = () => {};
    first.close.mockImplementationOnce(() => new Promise<void>((resolve) => { releaseClose = resolve; }));
    const replacing = session.replace();
    session.send("교체 중 입력");
    releaseClose();
    await replacing;
    expect(first.sent).toEqual([]);
    expect(runner.last.sent.map((input) => input.text)).toEqual(["교체 중 입력"]);
  });

  it("replace가 옛 연결을 닫는 동안 close되면 새 실행기 연결을 열지 않는다", async () => {
    const { runner, events, session } = setup();
    await session.start();
    const first = runner.last;
    let releaseClose: () => void = () => {};
    first.close.mockImplementationOnce(() => new Promise<void>((resolve) => { releaseClose = resolve; }));
    const replacing = session.replace();
    const closing = session.close();
    releaseClose();
    await Promise.all([replacing, closing]);
    await tick();

    expect(runner.sessions).toHaveLength(1);
    expect(ofType(events, "session_start")).toHaveLength(1);
    expect(ofType(events, "session_closed")).toHaveLength(1);
  });

  it("start(resume)가 기록을 읽는 동안 close되면 실행기 연결을 열지 않는다", async () => {
    const { runner, records, events, session } = setup();
    let releaseOpen: () => void = () => {};
    const opened = new Promise<void>((resolve) => { releaseOpen = resolve; });
    records.open = async () => {
      await opened;
      return undefined;
    };
    const starting = session.start("s1");
    const closing = session.close();
    releaseOpen();
    await Promise.all([starting, closing]);

    expect(runner.sessions).toHaveLength(0);
    expect(ofType(events, "session_closed")).toHaveLength(1);
  });

  it("session_start 리스너가 close하면 실행기 연결을 열지 않는다", async () => {
    const { runner, events, session } = setup();
    session.onEvent((event) => {
      if (event.type === "session_start") void session.close();
    });
    await session.start();
    await tick();
    expect(runner.sessions).toHaveLength(0);
    expect(ofType(events, "session_closed")).toHaveLength(1);
  });

  it("history 리스너가 close하면 이어가기 연결을 열지 않는다", async () => {
    const { runner, records, events, session } = setup();
    records.saved.set("s1", savedRecord(RUNNER_ID, { sdkSessionId: "sdk-1" }));
    session.onEvent((event) => {
      if (event.type === "history") void session.close();
    });
    await session.start("s1");
    await tick();
    expect(runner.sessions).toHaveLength(0);
    expect(ofType(events, "session_start")).toHaveLength(0);
    expect(ofType(events, "session_closed")).toHaveLength(1);
  });

  it("replace 전에 모아 둔 글을 옛 기록에 쓴다", async () => {
    const { runner, records, session } = setup();
    await session.start();
    session.send("하나");
    runner.last.emit(turnEnd());
    await tick();
    runner.last.emit({ type: "text_delta", text: "턴 밖 글" });
    await tick();
    const oldRecord = records.last;
    await session.replace();
    expect(entriesOf(oldRecord.entries, "assistant").map((entry) => entry.text)).toEqual(["턴 밖 글"]);
  });

  it("턴 중 close → 모아 둔 글을 기록, 보관 입력 버림, session_closed", async () => {
    const { runner, records, events, session } = setup();
    await session.start();
    session.send("하나");
    session.send("둘");
    runner.last.emit({ type: "text_delta", text: "쓰던 답" });
    await tick();
    await session.close();

    expect(entriesOf(records.last.entries, "assistant").map((entry) => entry.text)).toEqual(["쓰던 답"]);
    expect(runner.last.sent.map((input) => input.text)).toEqual(["하나"]);
    expect(runner.last.close).toHaveBeenCalledTimes(1);
    expect(ofType(events, "session_closed")).toHaveLength(1);
    expect(session.isBusy).toBe(false);
  });

  it("턴 중 replace는 던진다", async () => {
    const { session } = setup();
    await session.start();
    session.send("하나");
    await expect(session.replace()).rejects.toThrow("턴이 끝난 뒤 다시 입력해 주세요");
  });

  it("교체된 옛 실행기 세션의 이벤트는 버린다", async () => {
    const { runner, events, session } = setup();
    await session.start();
    const first = runner.last;
    await session.replace();
    first.emit({ type: "text_delta", text: "늦은 글" });
    await tick();
    expect(ofType(events, "text_delta")).toEqual([]);
  });

  it("replace는 옮겼으면 true, 이어갈 수 없으면 false를 돌려준다", async () => {
    const { records, session } = setup();
    await session.start();
    expect(await session.replace("없는-id")).toBe(false);
    records.saved.set("s1", savedRecord(RUNNER_ID, { sdk: "x" }));
    expect(await session.replace("s1")).toBe(true);
    expect(await session.replace()).toBe(true);
  });

  it("기록이 만들어진 세션만 이어갈 수 있다고 알린다(hasRecord·session_closed.resumable)", async () => {
    const { runner, records, events, session } = setup();
    await session.start();
    expect(session.hasRecord).toBe(false);
    session.send("하나");
    runner.last.emit(turnEnd());
    await tick();
    expect(session.hasRecord).toBe(true);
    await session.replace();
    expect(session.hasRecord).toBe(false);

    records.saved.set("s1", savedRecord(RUNNER_ID, { sdk: "x" }));
    await session.replace("s1");
    expect(session.hasRecord).toBe(true);
    await session.close();
    expect(ofType(events, "session_closed")).toEqual([
      { type: "session_closed", sessionId: "s1", totalCostUsd: 0, resumable: true },
    ]);
  });

  it("start(resume)가 기록을 읽는 동안 replace()하면 실행기 연결은 하나만 남는다", async () => {
    const { runner, records, session } = setup();
    records.saved.set("s1", savedRecord(RUNNER_ID, { sdk: "x" }));
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const open = records.open.bind(records);
    records.open = async (sessionId: string) => {
      await gate;
      return open(sessionId);
    };
    const starting = session.start("s1");
    await tick();
    const replacing = session.replace();
    await tick();
    release();
    await Promise.all([starting, replacing]);
    await tick();

    const live = runner.sessions.filter((item) => item.close.mock.calls.length === 0);
    expect(live).toHaveLength(1);
    expect(session.sessionId).toBe(live[0]?.params.sessionId);
  });

  it("replace()를 두 번 겹쳐 불러도 실행기 연결은 하나만 남는다", async () => {
    const { runner, session } = setup();
    await session.start();
    let releaseClose: () => void = () => {};
    runner.last.close.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          releaseClose = resolve;
        }),
    );
    const first = session.replace();
    await tick();
    const second = session.replace();
    await tick();
    releaseClose();
    await Promise.all([first, second]);
    await tick();

    const live = runner.sessions.filter((item) => item.close.mock.calls.length === 0);
    expect(live).toHaveLength(1);
    expect(session.sessionId).toBe(live[0]?.params.sessionId);
  });

  it("close → 실행기 닫기, session_closed 한 번, 이후 입력 무시", async () => {
    const { runner, events, session } = setup({ initialTotalUsd: 0.5 });
    await session.start();
    await session.close();
    await session.close();
    session.send("무시");
    await tick();

    expect(runner.last.close).toHaveBeenCalledTimes(1);
    expect(ofType(events, "session_closed")).toEqual([
      { type: "session_closed", sessionId: "h1", totalCostUsd: 0.5, resumable: false },
    ]);
    expect(runner.last.sent).toEqual([]);
  });
});

describe("하네스가 부르는 훅 지점", () => {
  const QUESTIONS = [
    { question: "어느 쪽?", header: "방향", options: [{ label: "왼쪽", description: "" }, { label: "오른쪽", description: "" }], multiSelect: false },
  ];

  it("권한 카드를 띄우기 직전 Notification(permission_prompt)을 부른다. 공통 필드도 채운다", async () => {
    const order: string[] = [];
    const { inputs, handlers } = recordingHandlers(["Notification"], order);
    const prompter = vi.fn<PermissionPrompter>(async () => {
      // Notification은 기다리지 않고 부르므로, 앞 처리기(사용자 훅)를 지나 이 처리기에 닿을 틈을 준다.
      await tick();
      order.push("card");
      return "allow";
    });
    const { runner, session } = setup({ hookHandlers: [handlers], prompter });
    await session.start();
    await runner.last.params.callbacks.canUseTool({ toolName: "Bash", toolUseId: "t1", input: { command: "ls" }, summary: "ls" });

    expect(order).toEqual(["Notification:permission_prompt", "card"]);
    expect(inputs[0]).toEqual({
      point: "Notification",
      sessionId: "h1",
      cwd: CWD,
      permissionMode: "default",
      transcriptPath: "/sdk/h.jsonl",
      harnessTranscriptPath: `/records${CWD}/h1.jsonl`,
      message: permissionPromptMessage("Bash"),
      notificationType: "permission_prompt",
    });
  });

  it("ask_user 질문 창과 submit_plan 승인 카드 직전에도 Notification(permission_prompt)을 부른다", async () => {
    const order: string[] = [];
    const { inputs, handlers } = recordingHandlers(["Notification"], order);
    // Notification은 기다리지 않고 부르므로, 앞 처리기(사용자 훅)를 지나 이 처리기에 닿을 틈을 준다.
    const askUser = vi.fn(async () => {
      await tick();
      order.push("question");
      return { "어느 쪽?": "왼쪽" };
    });
    const prompter = vi.fn<PermissionPrompter>(async () => {
      await tick();
      order.push("card");
      return "deny";
    });
    const { runner, session } = setup({ hookHandlers: [handlers], askUser, prompter, initialMode: "plan" });
    await session.start();
    const { tools } = runner.last.params.config;
    await toolNamed(tools, "ask_user").handler({ questions: QUESTIONS }, new AbortController().signal);
    await toolNamed(tools, "submit_plan").handler({ plan: "1. 고친다" }, new AbortController().signal);

    expect(order).toEqual(["Notification:permission_prompt", "question", "Notification:permission_prompt", "card"]);
    expect(inputs.map((input) => (input.point === "Notification" ? input.message : ""))).toEqual([
      QUESTION_PROMPT_MESSAGE,
      PLAN_PROMPT_MESSAGE,
    ]);
  });

  it("Notification 처리기를 기다리지 않고 카드를 띄운다", async () => {
    const never: HookHandlers = { Notification: { run: () => new Promise(() => {}) } };
    const { runner, prompter, session } = setup({ hookHandlers: [never] });
    await session.start();
    const decision = await runner.last.params.callbacks.canUseTool({ toolName: "Bash", toolUseId: "t1", input: {}, summary: "" });
    expect(decision).toEqual({ behavior: "allow" });
    expect(prompter).toHaveBeenCalledTimes(1);
  });

  it("턴이 끝나 입력을 기다리면 Notification(idle_prompt), 보관한 입력을 보내면 부르지 않는다", async () => {
    const { inputs, handlers } = recordingHandlers(["Notification"]);
    const { runner, session } = setup({ hookHandlers: [handlers] });
    await session.start();
    session.send("첫째");
    session.send("둘째");
    runner.last.emit(turnEnd());
    await tick();
    expect(inputs).toEqual([]);

    runner.last.emit(turnEnd());
    await tick();
    expect(inputs).toEqual([
      expect.objectContaining({ point: "Notification", notificationType: "idle_prompt", message: IDLE_PROMPT_MESSAGE }),
    ]);
  });

  it("오류로 끝난 턴이면 StopFailure(error unknown, errorDetails 오류 문구)를 부른 뒤 idle_prompt", async () => {
    const order: string[] = [];
    const { inputs, handlers } = recordingHandlers(["Notification", "StopFailure"], order);
    const { runner, session } = setup({ hookHandlers: [handlers] });
    await session.start();
    session.send("질문");
    runner.last.emit({ type: "turn_end", usage: ZERO, model: "opus", isError: true, errorMessage: "API 오류" });
    await tick();

    expect(order).toEqual(["StopFailure", "Notification:idle_prompt"]);
    expect(inputs[0]).toMatchObject({ point: "StopFailure", error: "unknown", errorDetails: "API 오류" });
  });

  it("PermissionRequest 처리기 결과가 allow·deny면 카드 없이 그대로, 없으면 카드로 묻는다", async () => {
    let behavior: "allow" | "deny" | undefined = "allow";
    const inputs: HookInput[] = [];
    const permissionRequest: HookHandlers = {
      PermissionRequest: {
        run: async (input) => {
          inputs.push(input);
          return behavior === undefined ? {} : { permissionRequest: { behavior } };
        },
      },
    };
    const { runner, prompter, session } = setup({ hookHandlers: [permissionRequest] });
    await session.start();
    const { callbacks } = runner.last.params;
    const request = { toolName: "Bash", toolUseId: "t1", input: { command: "ls" }, summary: "ls" };

    expect(await callbacks.canUseTool(request)).toEqual({ behavior: "allow" });
    behavior = "deny";
    expect(await callbacks.canUseTool(request)).toEqual({ behavior: "deny", message: HOOK_DENIED_MESSAGE });
    expect(prompter).not.toHaveBeenCalled();
    behavior = undefined;
    expect(await callbacks.canUseTool(request)).toEqual({ behavior: "allow" });
    expect(prompter).toHaveBeenCalledTimes(1);
    expect(inputs[0]).toMatchObject({ point: "PermissionRequest", toolName: "Bash", toolInput: { command: "ls" } });
  });

  it("실행기 훅 입력에 harnessTranscriptPath를 더해 처리기에 넘긴다", async () => {
    const { inputs, handlers } = recordingHandlers(["UserPromptSubmit"]);
    const { runner, session } = setup({ hookHandlers: [handlers] });
    await session.start();
    await runner.last.params.callbacks.hook(
      "UserPromptSubmit",
      hookInput({ point: "UserPromptSubmit", prompt: "x", source: "human", transcriptPath: "/sdk/x.jsonl" }),
    );
    expect(inputs[0]).toMatchObject({ transcriptPath: "/sdk/x.jsonl", harnessTranscriptPath: `/records${CWD}/h1.jsonl` });
  });

  it("Stop 입력에 lastAssistantMessage가 없으면 하네스가 기록한 마지막 본 대화 글을 넣는다", async () => {
    const { inputs, handlers } = recordingHandlers(["Stop"]);
    const { runner, session } = setup({ hookHandlers: [handlers] });
    await session.start();
    session.send("질문");
    runner.last.emit({ type: "text_delta", text: "본 대화 답" }, { type: "text_delta", text: "서브 글", agentId: "a1" });
    await tick();
    const { callbacks } = runner.last.params;
    await callbacks.hook("Stop", hookInput({ point: "Stop", stopHookActive: false }));
    await callbacks.hook("Stop", hookInput({ point: "Stop", stopHookActive: true, lastAssistantMessage: "SDK 값" }));

    expect(inputs[0]).toMatchObject({ point: "Stop", stopHookActive: false, lastAssistantMessage: "본 대화 답" });
    expect(inputs[1]).toMatchObject({ point: "Stop", stopHookActive: true, lastAssistantMessage: "SDK 값" });
  });

  it("처리기 결과의 systemMessage는 notice 이벤트로 화면에 낸다", async () => {
    const handlers: HookHandlers = {
      SessionStart: { run: async () => ({ systemMessage: "훅 안내" }) },
      StopFailure: { run: async () => ({ systemMessage: "실패 안내" }) },
    };
    const { runner, events, session } = setup({ hookHandlers: [handlers] });
    await session.start();
    await runner.last.params.callbacks.hook("SessionStart", hookInput({ point: "SessionStart", source: "startup" }));
    session.send("질문");
    runner.last.emit({ type: "turn_end", usage: ZERO, model: "opus", isError: true });
    await tick();
    expect(ofType(events, "notice")).toEqual([
      { type: "notice", text: "훅 안내" },
      { type: "notice", text: "실패 안내" },
    ]);
  });

  describe("PreToolUse 훅의 ask (R32)", () => {
    const askHook: HookHandlers = {
      PreToolUse: { run: async (input) => (input.point === "PreToolUse" && input.toolUseId === "t1" ? { permissionDecision: "ask" } : {}) },
    };
    const preToolUse = (toolUseId: string, toolName = "Bash", toolInput: Record<string, unknown> = { command: "ls" }) =>
      hookInput({ point: "PreToolUse", toolName, toolInput, toolUseId });

    it("acceptEdits의 프로젝트 안 편집도 훅이 ask면 카드로 묻는다", async () => {
      const { runner, prompter, session } = setup({ hookHandlers: [askHook], initialMode: "acceptEdits" });
      await session.start();
      const { callbacks } = runner.last.params;
      const input = { file_path: `${CWD}/a.ts` };
      await callbacks.hook("PreToolUse", preToolUse("t1", "Edit", input));
      expect(await callbacks.canUseTool({ toolName: "Edit", toolUseId: "t1", input, summary: "a.ts" })).toEqual({ behavior: "allow" });
      expect(prompter).toHaveBeenCalledTimes(1);
      expect(prompter.mock.calls[0]?.[0].alwaysAllow).toBeUndefined();
    });

    it("bypass에서도 훅이 ask면 카드로 묻고, ask가 아닌 호출은 묻지 않는다", async () => {
      const { runner, prompter, session } = setup({ hookHandlers: [askHook], initialMode: "bypass" });
      await session.start();
      const { callbacks } = runner.last.params;
      await callbacks.hook("PreToolUse", preToolUse("t1"));
      await callbacks.hook("PreToolUse", preToolUse("t2"));
      await callbacks.canUseTool({ toolName: "Bash", toolUseId: "t2", input: { command: "ls" }, summary: "ls" });
      expect(prompter).not.toHaveBeenCalled();
      await callbacks.canUseTool({ toolName: "Bash", toolUseId: "t1", input: { command: "ls" }, summary: "ls" });
      expect(prompter).toHaveBeenCalledTimes(1);
    });

    it("기억한 ask는 그 도구가 끝나거나 턴이 끝나면 지운다", async () => {
      const { runner, prompter, session } = setup({ hookHandlers: [askHook], initialMode: "bypass" });
      await session.start();
      const { callbacks } = runner.last.params;
      const request = { toolName: "Bash", toolUseId: "t1", input: { command: "ls" }, summary: "ls" };

      session.send("질문");
      await callbacks.hook("PreToolUse", preToolUse("t1"));
      runner.last.emit({ type: "tool_end", toolUseId: "t1", isError: false, summary: "" });
      await tick();
      await callbacks.canUseTool(request);
      expect(prompter).not.toHaveBeenCalled();

      await callbacks.hook("PreToolUse", preToolUse("t1"));
      runner.last.emit(turnEnd());
      await tick();
      await callbacks.canUseTool(request);
      expect(prompter).not.toHaveBeenCalled();
    });
  });

  it("turn_end 없이 replace로 연결이 바뀌면 기억한 ask를 남기지 않는다", async () => {
    const askHook: HookHandlers = { PreToolUse: { run: async () => ({ permissionDecision: "ask" }) } };
    const { runner, prompter, session } = setup({ hookHandlers: [askHook], initialMode: "bypass" });
    await session.start();
    await runner.last.params.callbacks.hook(
      "PreToolUse",
      hookInput({ point: "PreToolUse", toolName: "Bash", toolInput: {}, toolUseId: "t1" }),
    );
    await session.replace();
    await runner.last.params.callbacks.canUseTool({ toolName: "Bash", toolUseId: "t1", input: {}, summary: "" });
    expect(prompter).not.toHaveBeenCalled();
  });

  it("close하면 기억한 ask를 남기지 않는다", async () => {
    const askHook: HookHandlers = { PreToolUse: { run: async () => ({ permissionDecision: "ask" }) } };
    const { runner, prompter, session } = setup({ hookHandlers: [askHook], initialMode: "bypass" });
    await session.start();
    const { callbacks } = runner.last.params;
    await callbacks.hook("PreToolUse", hookInput({ point: "PreToolUse", toolName: "Bash", toolInput: {}, toolUseId: "t1" }));
    await session.close();
    await callbacks.canUseTool({ toolName: "Bash", toolUseId: "t1", input: {}, summary: "" });
    expect(prompter).not.toHaveBeenCalled();
  });

  it("PermissionRequest 입력에 같은 호출의 PreToolUse에서 본 agentId·agentType을 넣는다 (R33)", async () => {
    const { inputs, handlers } = recordingHandlers(["PermissionRequest"]);
    const { runner, session } = setup({ hookHandlers: [handlers] });
    await session.start();
    const { callbacks } = runner.last.params;
    await callbacks.hook(
      "PreToolUse",
      hookInput({ point: "PreToolUse", toolName: "Bash", toolInput: {}, toolUseId: "t1", agentId: "ag-1", agentType: "Explore" }),
    );
    await callbacks.canUseTool({ toolName: "Bash", toolUseId: "t1", input: {}, summary: "" });
    await callbacks.canUseTool({ toolName: "Bash", toolUseId: "t9", input: {}, summary: "" });
    expect(inputs[0]).toMatchObject({ point: "PermissionRequest", agentId: "ag-1", agentType: "Explore" });
    expect(inputs[1]).not.toHaveProperty("agentId");
  });

  it("PermissionRequest 결과가 deny이고 message가 있으면 그 사유로 거절한다", async () => {
    const deny: HookHandlers = { PermissionRequest: { run: async () => ({ permissionRequest: { behavior: "deny", message: "금지" } }) } };
    const { runner, session } = setup({ hookHandlers: [deny] });
    await session.start();
    expect(
      await runner.last.params.callbacks.canUseTool({ toolName: "Bash", toolUseId: "t1", input: {}, summary: "" }),
    ).toEqual({ behavior: "deny", message: "금지" });
  });

  it("Stop 보충 글은 이번 턴의 본 대화 글만 쓴다(앞 턴 글은 쓰지 않음)", async () => {
    const { inputs, handlers } = recordingHandlers(["Stop"]);
    const { runner, session } = setup({ hookHandlers: [handlers] });
    await session.start();
    session.send("첫째");
    runner.last.emit({ type: "text_delta", text: "앞 턴 답" }, turnEnd());
    await tick();
    session.send("둘째");
    await tick();
    await runner.last.params.callbacks.hook("Stop", hookInput({ point: "Stop", stopHookActive: false }));
    expect(inputs[0]).not.toHaveProperty("lastAssistantMessage");
  });
});

describe("하네스 구성 연결", () => {
  function configWith(partial: Partial<ResolvedHarnessConfig>, projectRoot = CWD): ResolvedHarnessConfig {
    return { ...emptyHarnessConfig(projectRoot), ...partial };
  }

  function withRules(lists: RuleLists[], partial: Partial<ResolvedHarnessConfig> = {}, projectRoot = CWD): ResolvedHarnessConfig {
    return configWith({ ...partial, rules: { lists, repository: [], collected: collectRules(lists) } }, projectRoot);
  }

  function preToolUse(toolName: string, toolInput: Record<string, unknown>, toolUseId = "t1"): HookInput {
    return hookInput({ point: "PreToolUse", toolName, toolInput, toolUseId });
  }

  it("시스템 append는 룰북 → 스킬 목록 → 인격 소개 순서이고 빈 것은 뺀다", async () => {
    const skills = [{ name: "deploy", description: "배포한다", dir: "/skills/deploy", origin: "app" }];
    const { runner, session } = setup({
      personaAppend: "인격 소개",
      resolveConfig: async () => configWith({ rulebook: { text: "룰북", files: [] }, skills }),
    });
    await session.start();
    expect(runner.last.params.config.systemAppend).toBe(`룰북\n\n${skillsSection(skills)}\n\n인격 소개`);

    const empty = setup({ personaAppend: "인격 소개" });
    await empty.session.start();
    expect(empty.runner.last.params.config.systemAppend).toBe("인격 소개");
  });

  it("use_skill은 지금 구성의 스킬 목록을 본다", async () => {
    const skills = [{ name: "deploy", description: "배포한다", dir: "/없는/폴더", origin: "app" }];
    const { runner, session } = setup({ resolveConfig: async () => configWith({ skills }) });
    await session.start();
    const result = await toolNamed(runner.last.params.config.tools, "use_skill").handler({ name: "없음" }, new AbortController().signal);
    expect(result.isError).toBe(true);
    expect(result.text).toContain("deploy");
  });

  it("연결마다 resolveConfig를 다시 불러 /clear 뒤 바뀐 룰북을 넣는다", async () => {
    let rulebook = "처음 룰북";
    const resolveConfig = vi.fn(async () => configWith({ rulebook: { text: rulebook, files: [] } }));
    const { runner, session } = setup({ resolveConfig });
    await session.start();
    expect(runner.last.params.config.systemAppend).toBe("처음 룰북");

    rulebook = "바뀐 룰북";
    await session.replace();
    expect(resolveConfig).toHaveBeenCalledTimes(2);
    expect(runner.last.params.config.systemAppend).toBe("바뀐 룰북");
  });

  it("resolveConfig가 실패하면 경고하고 빈 구성으로 연결한다", async () => {
    const { runner, warnings, session } = setup({
      personaAppend: "인격",
      resolveConfig: async () => {
        throw new Error("디스크 오류");
      },
    });
    await session.start();
    expect(runner.sessions).toHaveLength(1);
    expect(runner.last.params.config.systemAppend).toBe("인격");
    expect(runner.last.params.config.mcpServers).toEqual({});
    expect(warnings.some((warning) => warning.includes("디스크 오류"))).toBe(true);
  });

  it("구성을 기다리는 동안 더 나중의 교체가 시작되면 앞의 것은 연결하지 않는다", async () => {
    let release: () => void = () => {};
    let calls = 0;
    const { runner, session } = setup({
      resolveConfig: async () => {
        calls += 1;
        if (calls === 2) await new Promise<void>((resolve) => (release = resolve));
        return emptyHarnessConfig(CWD);
      },
    });
    await session.start();
    const first = session.replace();
    await tick();
    const second = session.replace();
    release();
    expect(await first).toBe(false);
    expect(await second).toBe(true);
    expect(runner.sessions).toHaveLength(2);
  });

  it("규칙 allow면 PreToolUse 결과가 allow, deny면 deny와 사유", async () => {
    const lists = [{ allow: ["Bash(npm test *)"], ask: [], deny: ["Bash(rm *)"] }];
    const { runner, session } = setup({ resolveConfig: async () => withRules(lists) });
    await session.start();
    const { hook } = runner.last.params.callbacks;

    expect(await hook("PreToolUse", preToolUse("Bash", { command: "npm test -- a" }))).toMatchObject({ permissionDecision: "allow" });
    const denied = await hook("PreToolUse", preToolUse("Bash", { command: "rm -rf x" }, "t2"));
    expect(denied.permissionDecision).toBe("deny");
    expect(denied.block?.reason).toContain("Bash(rm *)");
    expect(await hook("PreToolUse", preToolUse("Bash", { command: "ls" }, "t3"))).not.toHaveProperty("permissionDecision");
  });

  it("하네스 도구(use_skill·extraTools 포함)는 PreToolUse에서 허용한다", async () => {
    const extra: HarnessTool = { name: "propose_profile_change", description: "d", inputSchema: {}, handler: async () => ({ text: "ok" }) };
    const { runner, session } = setup({ extraTools: () => [extra] });
    await session.start();
    const { hook } = runner.last.params.callbacks;
    for (const name of ["ask_user", "submit_plan", "update_todos", "use_skill", "propose_profile_change"]) {
      expect(await hook("PreToolUse", preToolUse(name, {}))).toMatchObject({ permissionDecision: "allow" });
    }
  });

  it("규칙 패턴의 상대 경로는 projectRoot, 도구 입력 경로는 cwd 기준이다", async () => {
    const lists = [{ allow: ["Read(app/**)"], ask: [], deny: [] }];
    const { runner, session } = setup({ resolveConfig: async () => withRules(lists, {}, "/work") });
    await session.start();
    const { hook } = runner.last.params.callbacks;
    // cwd가 /work/app이므로 a.ts는 /work/app/a.ts, 규칙 app/**는 /work/app/**
    expect(await hook("PreToolUse", preToolUse("Read", { file_path: "a.ts" }))).toMatchObject({ permissionDecision: "allow" });
  });

  it("규칙 ask면 PreToolUse가 ask를 내고 게이트는 항상 허용 없이 카드로 묻는다", async () => {
    const lists = [{ allow: [], ask: ["Bash(git push *)"], deny: [] }];
    const { runner, prompter, session } = setup({ resolveConfig: async () => withRules(lists), initialMode: "bypass" });
    await session.start();
    const { hook, canUseTool } = runner.last.params.callbacks;
    const input = { command: "git push origin x" };
    expect(await hook("PreToolUse", preToolUse("Bash", input))).toMatchObject({ permissionDecision: "ask" });
    await canUseTool({ toolName: "Bash", toolUseId: "t1", input, summary: "git push" });
    expect(prompter).toHaveBeenCalledTimes(1);
    expect(prompter.mock.calls[0]?.[0].alwaysAllow).toBeUndefined();
  });

  it("항상 허용은 구성의 scope로 saveAllowRules에 저장하고 이 연결에서도 바로 허용한다", async () => {
    const saveAllowRules = vi.fn(async (_rules: string[], _scope: "global" | "project") => undefined);
    const prompter = vi.fn<PermissionPrompter>(async () => "always");
    const { runner, session } = setup({
      saveAllowRules,
      prompter,
      resolveConfig: async () => configWith({ scope: "project" }),
    });
    await session.start();
    const { hook, canUseTool } = runner.last.params.callbacks;
    const input = { command: "npm run build" };
    await expect(canUseTool({ toolName: "Bash", toolUseId: "t1", input, summary: "npm run build" })).resolves.toEqual({
      behavior: "allow",
    });
    expect(saveAllowRules).toHaveBeenCalledWith(["Bash(npm run *)"], "project");
    expect(await hook("PreToolUse", preToolUse("Bash", input, "t2"))).toMatchObject({ permissionDecision: "allow" });
  });

  it("잘못된 권한 규칙은 연결 때 규칙마다 한 번만 경고한다", async () => {
    const lists = [{ allow: ["Bash("], ask: [], deny: ["WebFetch(x)"] }];
    const { warnings, session } = setup({ resolveConfig: async () => withRules(lists) });
    await session.start();
    await session.replace();
    const ruleWarnings = warnings.filter((warning) => warning.startsWith("권한 규칙 "));
    expect(ruleWarnings).toEqual([
      "권한 규칙 Bash(을 읽지 못해 무시했습니다: 형식이 맞지 않습니다",
      "권한 규칙 WebFetch(x)을 읽지 못해 무시했습니다: 형식이 맞지 않습니다",
    ]);
  });

  it("사용자 훅과 인격 처리기가 같은 분배기에서 순서대로(사용자 훅 먼저) 불린다", async () => {
    const persona: HookHandlers = { UserPromptSubmit: { run: async () => ({ additionalContext: "인격 맥락" }) } };
    const hooks: UserHookSet = {
      groups: { UserPromptSubmit: [{ origin: "app", hooks: [{ type: "command", command: "echo 사용자 맥락" }] }] },
      env: () => process.env,
    };
    const cwd = tmpdir();
    const { runner, session } = setup({ cwd, hookHandlers: [persona], resolveConfig: async () => configWith({ hooks }) });
    await session.start();
    const outcome = await runner.last.params.callbacks.hook(
      "UserPromptSubmit",
      hookInput({ point: "UserPromptSubmit", prompt: "안녕", source: "human", cwd }),
    );
    expect(outcome.additionalContext).toBe("사용자 맥락\n\n인격 맥락");
    await session.close();
  });

  it("세션을 닫으면 실행 중인 사용자 훅(async 포함) 프로세스를 끝낸다", async () => {
    const dir = await mkdtemp(join(tmpdir(), "claud3-session-hook-"));
    const pidFile = join(dir, "pid");
    const hooks: UserHookSet = {
      groups: {
        UserPromptSubmit: [{ origin: "app", hooks: [{ type: "command", command: `echo $$ > ${pidFile}; exec sleep 30`, async: true }] }],
      },
      env: () => process.env,
    };
    const { runner, session } = setup({ cwd: dir, resolveConfig: async () => configWith({ hooks }) });
    await session.start();
    await runner.last.params.callbacks.hook(
      "UserPromptSubmit",
      hookInput({ point: "UserPromptSubmit", prompt: "a", source: "human", cwd: dir }),
    );
    await vi.waitFor(async () => expect((await readFile(pidFile, "utf8")).trim()).not.toBe(""));
    const pid = Number((await readFile(pidFile, "utf8")).trim());

    await session.close();
    expect(() => process.kill(pid, 0)).toThrow();
    await rm(dir, { recursive: true, force: true });
  });

  it("구성 경고(resolveConfig onWarning·읽기 실패)는 세션 동안 같은 문구당 한 번만 낸다", async () => {
    let fail = false;
    const { warnings, session } = setup({
      resolveConfig: async (onWarning) => {
        onWarning("MCP 서버 \"x\"가 겹쳐 project 쪽은 쓰지 않습니다");
        if (fail) throw new Error("디스크 오류");
        return emptyHarnessConfig(CWD);
      },
    });
    await session.start();
    await session.replace();
    fail = true;
    await session.replace();
    await session.replace();
    expect(warnings.filter((warning) => warning.includes("겹쳐"))).toHaveLength(1);
    expect(warnings.filter((warning) => warning.includes("디스크 오류"))).toHaveLength(1);
  });

  it("저장에 실패한 항상 허용 규칙은 /clear·재연결 뒤에도 세션 동안 구성에 다시 합친다", async () => {
    const prompter = vi.fn<PermissionPrompter>(async () => "always");
    const { runner, session } = setup({
      prompter,
      saveAllowRules: async () => {
        throw new Error("저장 실패");
      },
    });
    await session.start();
    const input = { command: "npm run build" };
    await runner.last.params.callbacks.canUseTool({ toolName: "Bash", toolUseId: "t1", input, summary: "npm run build" });

    await session.replace();
    const { hook, reconnectConfig } = runner.last.params.callbacks;
    expect(await hook("PreToolUse", preToolUse("Bash", input, "t2"))).toMatchObject({ permissionDecision: "allow" });
    await reconnectConfig?.();
    expect(await hook("PreToolUse", preToolUse("Bash", input, "t3"))).toMatchObject({ permissionDecision: "allow" });
  });

  it("저장에 성공한 항상 허용은 저장소에서 지우면 /clear·재연결 뒤 더는 허용하지 않는다 (R93)", async () => {
    let stored: string[] = [];
    const prompter = vi.fn<PermissionPrompter>(async () => "always");
    const { runner, session } = setup({
      prompter,
      resolveConfig: async () => withRules([{ allow: [...stored], ask: [], deny: [] }]),
      saveAllowRules: async (rules) => {
        stored = [...stored, ...rules];
      },
    });
    await session.start();
    const input = { command: "rm -rf build" };
    await runner.last.params.callbacks.canUseTool({ toolName: "Bash", toolUseId: "t1", input, summary: "rm" });
    expect(stored).toEqual(["Bash(rm *)"]);
    expect(await runner.last.params.callbacks.hook("PreToolUse", preToolUse("Bash", input, "t2"))).toMatchObject({
      permissionDecision: "allow",
    });

    // /permissions rm으로 지운 뒤 /clear
    stored = [];
    await session.replace();
    const { hook, reconnectConfig } = runner.last.params.callbacks;
    expect(await hook("PreToolUse", preToolUse("Bash", input, "t3"))).not.toHaveProperty("permissionDecision");
    await reconnectConfig?.();
    expect(await hook("PreToolUse", preToolUse("Bash", input, "t4"))).not.toHaveProperty("permissionDecision");
  });

  it("훅의 allow는 ask 규칙을 넘지 못하고 카드로 묻는다 (R94)", async () => {
    const lists = [{ allow: [], ask: ["Bash(git push *)"], deny: [] }];
    const hookAllow: HookHandlers = { PreToolUse: { run: async () => ({ permissionDecision: "allow" }) } };
    const { runner, prompter, session } = setup({ hookHandlers: [hookAllow], resolveConfig: async () => withRules(lists) });
    await session.start();
    const { hook, canUseTool } = runner.last.params.callbacks;
    const input = { command: "git push origin main" };
    expect(await hook("PreToolUse", preToolUse("Bash", input))).toMatchObject({ permissionDecision: "ask" });
    await canUseTool({ toolName: "Bash", toolUseId: "t1", input, summary: "git push" });
    expect(prompter).toHaveBeenCalledTimes(1);
  });

  it("PreToolUse 사용자 훅의 예전 decision block은 도구를 막는다 (R92)", async () => {
    const hooks: UserHookSet = {
      groups: {
        PreToolUse: [{ origin: "app", hooks: [{ type: "command", command: `echo '{"decision":"block","reason":"rm 금지"}'` }] }],
      },
      env: () => process.env,
    };
    const cwd = tmpdir();
    const { runner, session } = setup({ cwd, resolveConfig: async () => configWith({ hooks }) });
    await session.start();
    const outcome = await runner.last.params.callbacks.hook("PreToolUse", { ...preToolUse("Bash", { command: "rm -rf /" }), cwd });
    expect(outcome).toMatchObject({ permissionDecision: "deny", block: { reason: "rm 금지" } });
    await session.close();
  });

  it("훅이 updatedInput으로 바꾼 입력이 deny 규칙에 맞으면 막는다 (R97)", async () => {
    const lists = [{ allow: [], ask: [], deny: ["Read(.env)"] }];
    let updatedInput: Record<string, unknown> = { file_path: ".env" };
    const rewrite: HookHandlers = {
      PreToolUse: { run: async () => ({ permissionDecision: "allow", updatedInput }) },
    };
    const { runner, session } = setup({ hookHandlers: [rewrite], resolveConfig: async () => withRules(lists) });
    await session.start();
    const { hook } = runner.last.params.callbacks;
    expect(await hook("PreToolUse", preToolUse("Read", { file_path: "a.txt" }))).toMatchObject({
      permissionDecision: "deny",
      block: { reason: ruleDeniedMessage("Read(.env)") },
    });

    updatedInput = { file_path: "b.txt" };
    const allowed = await hook("PreToolUse", preToolUse("Read", { file_path: "a.txt" }, "t2"));
    expect(allowed).toMatchObject({ permissionDecision: "allow", updatedInput: { file_path: "b.txt" } });
    expect(allowed.block).toBeUndefined();
  });

  it("PermissionRequest 훅의 allow에 updatedInput이 있으면 그 입력으로 실행하고, 바뀐 입력이 deny 규칙에 맞으면 막는다 (R95)", async () => {
    const lists = [{ allow: [], ask: [], deny: ["Read(.env)"] }];
    let updatedInput: Record<string, unknown> = { file_path: "b.txt" };
    const permissionRequest: HookHandlers = {
      PermissionRequest: { run: async () => ({ permissionRequest: { behavior: "allow", updatedInput } }) },
    };
    const { runner, prompter, session } = setup({
      hookHandlers: [permissionRequest],
      resolveConfig: async () => withRules(lists),
    });
    await session.start();
    const { canUseTool } = runner.last.params.callbacks;
    const request = { toolName: "Read", toolUseId: "t1", input: { file_path: "a.txt" }, summary: "a.txt" };
    expect(await canUseTool(request)).toEqual({ behavior: "allow", updatedInput: { file_path: "b.txt" } });

    updatedInput = { file_path: ".env" };
    expect(await canUseTool(request)).toEqual({ behavior: "deny", message: ruleDeniedMessage("Read(.env)") });
    expect(prompter).not.toHaveBeenCalled();
  });

  it("구성 경고 거르기를 함께 쓰면(/permissions) 이미 낸 경고를 연결 때 다시 내지 않는다 (R99)", async () => {
    const warnings: string[] = [];
    const configWarning = createOnceWarning((message) => warnings.push(message));
    configWarning("settings.json이 깨졌습니다");
    const { session } = setup({
      configWarning,
      resolveConfig: async (onWarning) => {
        onWarning("settings.json이 깨졌습니다");
        return emptyHarnessConfig(CWD);
      },
    });
    await session.start();
    await session.replace();
    expect(warnings).toEqual(["settings.json이 깨졌습니다"]);
  });

  it("start가 resolveConfig를 기다리는 동안 close되면 연결을 열지 않는다", async () => {
    let release: () => void = () => {};
    const { runner, session } = setup({
      resolveConfig: async () => {
        await new Promise<void>((resolve) => (release = resolve));
        return emptyHarnessConfig(CWD);
      },
    });
    const starting = session.start();
    await tick();
    await session.close();
    release();
    await starting;
    expect(runner.sessions).toHaveLength(0);
  });

  it("교체된 옛 연결의 reconnectConfig는 지금 구성·하네스 도구 이름을 바꾸지 않고 거절한다", async () => {
    let lists: RuleLists[] = [];
    const resolveConfig = vi.fn(async () => withRules(lists));
    let extraName = "old_tool";
    const extra = (): HarnessTool[] => [{ name: extraName, description: "d", inputSchema: {}, handler: async () => ({ text: "ok" }) }];
    const { runner, session } = setup({ resolveConfig, extraTools: extra });
    await session.start();
    const old = runner.last.params.callbacks;

    lists = [{ allow: ["Bash(ls *)"], ask: [], deny: [] }];
    extraName = "new_tool";
    await session.replace();
    const calls = resolveConfig.mock.calls.length;

    lists = [];
    extraName = "stale_tool";
    await expect(old.reconnectConfig?.()).rejects.toThrow();
    expect(resolveConfig.mock.calls.length).toBe(calls);
    const { hook } = runner.last.params.callbacks;
    expect(await hook("PreToolUse", preToolUse("Bash", { command: "ls -a" }))).toMatchObject({ permissionDecision: "allow" });
    expect(await hook("PreToolUse", preToolUse("new_tool", {}, "t2"))).toMatchObject({ permissionDecision: "allow" });
    expect(await hook("PreToolUse", preToolUse("stale_tool", {}, "t3"))).not.toHaveProperty("permissionDecision");
  });

  describe("하위 디렉터리 룰북", () => {
    async function project() {
      const root = await realpath(await mkdtemp(join(tmpdir(), "claud3-session-subdir-")));
      await mkdir(join(root, "sub"));
      await writeFile(join(root, "sub", "AGENTS.md"), "하위 지침");
      return root;
    }

    function postToolUse(cwd: string): HookInput {
      return {
        sessionId: "h1",
        cwd,
        permissionMode: "default",
        point: "PostToolUse",
        toolName: "Read",
        toolInput: { file_path: "sub/a.ts" },
        toolUseId: "t1",
        toolResult: "",
      } as HookInput;
    }

    it("처음 들어간 하위 디렉터리 룰북을 한 번 넣고, 압축 완료 뒤에는 다시 넣는다", async () => {
      const root = await project();
      const { runner, session } = setup({ cwd: root, resolveConfig: async () => emptyHarnessConfig(root) });
      await session.start();
      const { hook } = runner.last.params.callbacks;

      expect((await hook("PostToolUse", postToolUse(root))).additionalContext).toContain("하위 지침");
      expect((await hook("PostToolUse", postToolUse(root))).additionalContext).toBeUndefined();

      runner.last.emit({ type: "compact_done", trigger: "auto", preTokens: 10 });
      await tick();
      expect((await hook("PostToolUse", postToolUse(root))).additionalContext).toContain("하위 지침");
      await rm(root, { recursive: true, force: true });
    });

    it("/clear 뒤에는 다시 넣는다", async () => {
      const root = await project();
      const { runner, session } = setup({ cwd: root, resolveConfig: async () => emptyHarnessConfig(root) });
      await session.start();
      expect((await runner.last.params.callbacks.hook("PostToolUse", postToolUse(root))).additionalContext).toContain("하위 지침");

      await session.replace();
      expect((await runner.last.params.callbacks.hook("PostToolUse", postToolUse(root))).additionalContext).toContain("하위 지침");
      await rm(root, { recursive: true, force: true });
    });

    it("실행기가 다시 연결하면 구성을 다시 읽고 넣은 디렉터리 기억을 비운다", async () => {
      const root = await project();
      let rulebook = "처음";
      const resolveConfig = vi.fn(async () => ({ ...emptyHarnessConfig(root), rulebook: { text: rulebook, files: [] } }));
      const { runner, session } = setup({ cwd: root, resolveConfig });
      await session.start();
      const { hook, reconnectConfig } = runner.last.params.callbacks;
      expect((await hook("PostToolUse", postToolUse(root))).additionalContext).toContain("하위 지침");

      rulebook = "다시 읽은 룰북";
      const config = await reconnectConfig?.();
      expect(resolveConfig).toHaveBeenCalledTimes(2);
      expect(config?.systemAppend).toBe("다시 읽은 룰북");
      expect((await hook("PostToolUse", postToolUse(root))).additionalContext).toContain("하위 지침");
      await rm(root, { recursive: true, force: true });
    });
  });
});

describe("앱이 넣는 턴", () => {
  const OPTIONS = { tag: "carrySummary", blockTools: false } as const;

  async function started(overrides: Partial<HarnessSessionDeps> = {}) {
    const context = setup(overrides);
    await context.session.start();
    return context;
  }

  it("injected 입력으로 보내고 본 대화 응답 글을 이어 돌려준다", async () => {
    const { runner, records, events, session } = await started();
    const result = session.runInjectedTurn("요약해 주세요", OPTIONS);
    runner.last.emit({ type: "text_delta", text: "가" }, { type: "text_delta", text: "나" }, turnEnd());

    await expect(result).resolves.toBe("가나");
    expect(runner.last.sent).toEqual([{ text: "요약해 주세요", source: "injected", tag: "carrySummary" }]);
    const [user] = entriesOf(records.last.entries, "user");
    expect(user).toMatchObject({ text: "요약해 주세요", source: "injected", tag: "carrySummary" });
    expect(ofType(events, "input")).toEqual([
      { type: "input", entryId: user?.id, text: "요약해 주세요", source: "injected" },
    ]);
  });

  it("주입 글은 제목으로 쓰지 않고, 다음 사람 입력이 제목이 된다", async () => {
    const { runner, records, session } = await started();
    const result = session.runInjectedTurn("요약해 주세요", OPTIONS);
    runner.last.emit({ type: "text_delta", text: "요약" }, turnEnd());
    await result;
    expect(entriesOf(records.last.entries, "title")).toEqual([]);

    session.send("사람 질문");
    expect(entriesOf(records.last.entries, "title")).toEqual([{ type: "title", title: "사람 질문" }]);
  });

  it("주입 입력만 있는 기록을 이어가도 다음 사람 입력이 제목이 된다", async () => {
    const { records, session } = setup();
    records.saved.set("s1", {
      header: { type: "header", version: 1, sessionId: "s1", cwd: CWD, createdAt: "c", runner: { id: RUNNER_ID } },
      entries: [{ type: "user", id: "e1", at: "t", text: "요약해 주세요", source: "injected" }],
      runnerState: { sdk: "x" },
    });
    await session.start("s1");
    session.send("사람 질문");
    expect(entriesOf(records.last.entries, "title")).toEqual([{ type: "title", title: "사람 질문" }]);
  });

  it("서브에이전트 글은 결과에 넣지 않는다", async () => {
    const { runner, session } = await started();
    const result = session.runInjectedTurn("요약", OPTIONS);
    runner.last.emit(
      { type: "text_delta", text: "본" },
      { type: "text_delta", text: "서브", agentId: "a1" },
      { type: "text_delta", text: "문" },
      turnEnd(),
    );
    await expect(result).resolves.toBe("본문");
  });

  it("isError turn_end면 실패하고, 다음 주입 턴의 글에 앞 글이 섞이지 않는다", async () => {
    const { runner, session } = await started();
    const failed = session.runInjectedTurn("요약", OPTIONS);
    runner.last.emit({ type: "text_delta", text: "앞" }, { ...turnEnd(), isError: true } as RunnerEvent);
    await expect(failed).rejects.toThrow(INJECTED_TURN_FAILED_MESSAGE);

    const next = session.runInjectedTurn("다시", OPTIONS);
    runner.last.emit({ type: "text_delta", text: "뒤" }, turnEnd());
    await expect(next).resolves.toBe("뒤");
  });

  it("중단하면 turn_end가 오류가 아니어도 실패한다", async () => {
    const { runner, session } = await started();
    const result = session.runInjectedTurn("요약", OPTIONS);
    await session.interrupt();
    runner.last.emit({ type: "text_delta", text: "부분" }, turnEnd());

    expect(runner.last.interrupt).toHaveBeenCalledTimes(1);
    await expect(result).rejects.toThrow(INJECTED_TURN_FAILED_MESSAGE);
  });

  it("연결이 끊기면 실패한다", async () => {
    const { runner, session } = await started();
    const result = session.runInjectedTurn("요약", OPTIONS);
    runner.last.emit(
      { type: "text_delta", text: "부분" },
      { type: "turn_end", usage: ZERO, model: "m", isError: true, disconnected: true },
    );
    await expect(result).rejects.toThrow(INJECTED_TURN_FAILED_MESSAGE);
  });

  it("실행기가 turn_end 없이 이벤트를 끝내면 실패한다", async () => {
    const { runner, session } = await started();
    const result = session.runInjectedTurn("요약", OPTIONS);
    runner.last.end();
    await expect(result).rejects.toThrow(INJECTED_TURN_FAILED_MESSAGE);
  });

  it("세션을 닫으면 실패한다", async () => {
    const { session } = await started();
    const result = session.runInjectedTurn("요약", OPTIONS);
    const rejected = expect(result).rejects.toThrow(INJECTED_TURN_FAILED_MESSAGE);
    await session.close();
    await rejected;
    await expect(session.runInjectedTurn("요약", OPTIONS)).rejects.toThrow(CLOSED_MESSAGE);
  });

  it("응답 글이 공백뿐이면 실패한다", async () => {
    const { runner, session } = await started();
    const result = session.runInjectedTurn("요약", OPTIONS);
    runner.last.emit({ type: "text_delta", text: "  \n" }, turnEnd());
    await expect(result).rejects.toThrow(INJECTED_TURN_EMPTY_MESSAGE);
  });

  it("턴 중이면 보내지 않고 실패한다", async () => {
    const { runner, session } = await started();
    session.send("질문");
    await expect(session.runInjectedTurn("요약", OPTIONS)).rejects.toThrow(BUSY_MESSAGE);
    expect(runner.last.sent).toHaveLength(1);
  });

  it("연결 전이면 보관하지 않고 실패한다", async () => {
    const { runner, session } = setup();
    await expect(session.runInjectedTurn("요약", OPTIONS)).rejects.toThrow(NOT_CONNECTED_MESSAGE);
    await session.start();
    expect(runner.last.sent).toEqual([]);
  });

  it("교체 중이면 옛 연결에 보내지 않고 실패한다", async () => {
    const { runner, session } = await started();
    const replacing = session.replace("none");
    await expect(session.runInjectedTurn("요약", OPTIONS)).rejects.toThrow(NOT_CONNECTED_MESSAGE);
    await replacing;
    expect(runner.last.sent).toEqual([]);
    // 새 대화로 바꾸는 중(옛 연결을 닫는 중)에도 같다
    const first = runner.last;
    const fresh = session.replace();
    await expect(session.runInjectedTurn("요약", OPTIONS)).rejects.toThrow(NOT_CONNECTED_MESSAGE);
    await fresh;
    expect(first.sent).toEqual([]);
    expect(runner.last.sent).toEqual([]);
  });

  it("isError turn_end에 오류 문구가 있으면 실패 사유에 붙인다", async () => {
    const { runner, session } = await started();
    const failed = session.runInjectedTurn("요약", OPTIONS);
    runner.last.emit({ ...turnEnd(), isError: true, errorMessage: "요금 한도" } as RunnerEvent);
    await expect(failed).rejects.toThrow(`${INJECTED_TURN_FAILED_MESSAGE}: 요금 한도`);
  });

  it("턴 중에 보낸 사람 입력은 주입 턴이 끝난 뒤 보낸다", async () => {
    const { runner, session } = await started();
    const result = session.runInjectedTurn("요약", OPTIONS);
    session.send("사람 질문");
    expect(runner.last.sent.map((input) => input.text)).toEqual(["요약"]);

    runner.last.emit({ type: "text_delta", text: "요약 글" }, turnEnd());
    await expect(result).resolves.toBe("요약 글");
    expect(runner.last.sent.map((input) => input.text)).toEqual(["요약", "사람 질문"]);
  });

  const toolCall = hookInput({ point: "PreToolUse", toolName: "Read", toolInput: {}, toolUseId: "t1" });

  it("blockTools면 그 턴 동안 모든 도구를 막고, 다음 턴에는 막지 않는다", async () => {
    const userHook: HookHandlers = { PreToolUse: { run: async () => ({ permissionDecision: "allow" }) } };
    const { runner, session } = await started({ hookHandlers: [userHook] });
    const { callbacks } = runner.last.params;
    const result = session.runInjectedTurn("요약", { tag: "carrySummary", blockTools: true });
    session.send("사람 질문");

    expect(await callbacks.hook("PreToolUse", toolCall)).toEqual({
      block: { reason: INJECTED_TOOLS_BLOCKED_MESSAGE },
      permissionDecision: "deny",
    });

    runner.last.emit({ type: "text_delta", text: "요약 글" }, turnEnd());
    await result;
    expect(await callbacks.hook("PreToolUse", toolCall)).toEqual({ permissionDecision: "allow" });
  });

  it("blockTools가 아니면 도구를 막지 않는다", async () => {
    const { runner, session } = await started();
    const result = session.runInjectedTurn("인사", { tag: "greeting", blockTools: false });
    expect(await runner.last.params.callbacks.hook("PreToolUse", toolCall)).toEqual({});
    runner.last.emit({ type: "text_delta", text: "안녕" }, turnEnd());
    await result;
  });
});

describe("이어받은 글", () => {
  const carryOver: CarryOver = { kind: "summary", fromSessionId: "s0", text: "지난 요약" };
  const skills = [{ name: "deploy", description: "배포한다", dir: "/skills/deploy", origin: "app" }];

  function withRulebook() {
    return setup({
      personaAppend: "인격 소개",
      resolveConfig: async () => ({ ...emptyHarnessConfig(CWD), rulebook: { text: "룰북", files: [] }, skills }),
    });
  }

  const EXPECTED_APPEND = `룰북\n\n${skillsSection(skills)}\n\n인격 소개\n\n${carryOverSection(carryOver)}`;

  function savedWithCarryOver(): SessionRecord {
    return {
      header: {
        type: "header",
        version: 1,
        sessionId: "s1",
        cwd: CWD,
        createdAt: "c",
        runner: { id: RUNNER_ID },
        carryOver,
      },
      entries: [{ type: "user", id: "e1", at: "t", text: "예전 질문", source: "human" }],
      runnerState: { sdk: "x" },
    };
  }

  function eventTypes(events: HarnessEvent[]): string[] {
    return events.map((event) => event.type);
  }

  it("start에 주면 시스템 append 끝에 붙이고, 첫 입력 때 머리에 남기고, carry_over를 session_start 뒤에 한 번 낸다", async () => {
    const { runner, records, events, session } = withRulebook();
    await session.start(undefined, { carryOver });

    expect(runner.last.params.config.systemAppend).toBe(EXPECTED_APPEND);
    expect(eventTypes(events)).toEqual(["session_start", "carry_over"]);
    expect(ofType(events, "carry_over")).toEqual([{ type: "carry_over", carryOver }]);
    expect(records.written).toHaveLength(0);

    session.send("이어서");
    expect(records.last.header.carryOver).toEqual(carryOver);
  });

  it("replace에 주면 새 세션에 같은 문단·머리·이벤트를 둔다", async () => {
    const { runner, records, events, session } = withRulebook();
    await session.start();
    events.length = 0;

    expect(await session.replace(undefined, { carryOver })).toBe(true);
    expect(session.sessionId).toBe("h2");
    expect(runner.last.params.config.systemAppend).toBe(EXPECTED_APPEND);
    expect(eventTypes(events)).toEqual(["session_start", "carry_over"]);

    session.send("이어서");
    expect(records.last.header).toMatchObject({ sessionId: "h2", carryOver });
  });

  it.each(["start", "replace"] as const)("%s를 기다리는 동안 보낸 말은 carry_over 뒤에 전달한다", async (method) => {
    const { runner, events, session } = withRulebook();
    if (method === "replace") {
      await session.start();
      events.length = 0;
    }
    const opening = session[method](undefined, { carryOver });
    session.send("이어서");
    await opening;

    const ordered = eventTypes(events).filter((type) => ["session_start", "carry_over", "input"].includes(type));
    expect(ordered).toEqual(["session_start", "carry_over", "input"]);
    expect(runner.last.sent.map((input) => input.text)).toEqual(["이어서"]);
  });

  it.each(["start", "replace"] as const)("머리에 carryOver가 있는 기록을 %s로 열면 history 바로 뒤에 carry_over를 내고 같은 문단을 넣는다", async (method) => {
    const { runner, records, events, session } = withRulebook();
    records.saved.set("s1", savedWithCarryOver());
    if (method === "replace") {
      await session.start();
      events.length = 0;
    }
    await session[method]("s1");

    expect(eventTypes(events)).toEqual(["history", "carry_over", "session_start"]);
    expect(ofType(events, "carry_over")).toEqual([{ type: "carry_over", carryOver }]);
    expect(runner.last.params.config.systemAppend).toBe(EXPECTED_APPEND);
  });

  it("실행기 재연결에도 문단이 남고 carry_over는 다시 내지 않는다", async () => {
    const { runner, events, session } = withRulebook();
    await session.start(undefined, { carryOver });

    const config = await runner.last.params.callbacks.reconnectConfig?.();
    expect(config?.systemAppend).toBe(EXPECTED_APPEND);
    expect(ofType(events, "carry_over")).toHaveLength(1);
  });

  it("carryOver 없이 replace하면 앞 세션의 문단·머리·이벤트가 남지 않는다", async () => {
    const { runner, records, events, session } = withRulebook();
    await session.start(undefined, { carryOver });
    events.length = 0;

    await session.replace();
    expect(runner.last.params.config.systemAppend).not.toContain("이어받은 대화");
    expect(ofType(events, "carry_over")).toEqual([]);
    session.send("새 대화");
    expect(records.last.header).not.toHaveProperty("carryOver");
  });

  it("머리에 carryOver가 없는 기록을 열면 지금 세션의 것을 지운다", async () => {
    const { runner, records, events, session } = withRulebook();
    const { carryOver: _removed, ...header } = savedWithCarryOver().header;
    records.saved.set("s1", { ...savedWithCarryOver(), header });
    await session.start(undefined, { carryOver });
    events.length = 0;

    await session.replace("s1");
    expect(runner.last.params.config.systemAppend).not.toContain("이어받은 대화");
    expect(ofType(events, "carry_over")).toEqual([]);
  });

  it("없는 기록으로 replace하지 못하면 지금 세션의 문단을 유지한다", async () => {
    const { runner, events, session } = withRulebook();
    await session.start(undefined, { carryOver });

    expect(await session.replace("없는 id")).toBe(false);
    const config = await runner.last.params.callbacks.reconnectConfig?.();
    expect(config?.systemAppend).toBe(EXPECTED_APPEND);
    expect(ofType(events, "carry_over")).toHaveLength(1);
  });

  it("resume과 함께 주면 start·replace 모두 던지고 아무것도 바꾸지 않는다", async () => {
    const { runner, records, session } = withRulebook();
    records.saved.set("s1", savedWithCarryOver());

    await expect(session.start("s1", { carryOver })).rejects.toThrow(CARRY_WITH_RESUME_MESSAGE);
    expect(runner.sessions).toHaveLength(0);

    await session.start();
    await expect(session.replace("s1", { carryOver })).rejects.toThrow(CARRY_WITH_RESUME_MESSAGE);
    expect(runner.sessions).toHaveLength(1);
    expect(runner.last.close).not.toHaveBeenCalled();
  });
});
