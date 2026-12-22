import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Conversation, OpenConversationParams, OpenConversationResult } from "../src/app/conversation.js";
import { createAppServices, type AppServices } from "../src/app/services.js";
import type { HarnessEvent, PermissionMode } from "../src/harness/events.js";
import type { PermissionDecision, UserQuestionAnswers } from "../src/harness/prompts.js";
import type { CarryOver } from "../src/harness/carryOver.js";
import type { InputImage, Runner } from "../src/harness/runner.js";
import { BUSY_MESSAGE } from "../src/commands.js";
import { NOT_CONNECTED_MESSAGE, type HarnessSession } from "../src/harness/session.js";
import { createConversationHost, UNKNOWN_ATTACHMENT_MESSAGE, type ConversationHostDeps } from "../src/gui/main/conversationHost.js";
import { isMainToRenderer, type CostBrief, type MainToRenderer, type ScreenPhase } from "../src/gui/shared/ipc.js";
import { initialMood, readMood } from "../src/persona/mood.js";
import type { PersonaProfile } from "../src/persona/profile.js";
import type { PersonaSnapshot } from "../src/persona/runtime.js";
import type { StartupIo } from "../src/ui/runOptions.js";
import type { UsageCall } from "../src/usageLog.js";
import { addUsage, readUsage } from "../src/usageStore.js";
import { fakeModelClient } from "./fakeModelClient.js";
import { effectiveShortcuts } from "../src/gui/shared/shortcuts.js";

const profile = JSON.parse(
  readFileSync(new URL("./fixtures/persona-rapi.json", import.meta.url), "utf8"),
) as PersonaProfile;

function snapshot(): PersonaSnapshot {
  const state = initialMood(new Date("2026-12-17T00:00:00Z"));
  return { profile, state, reading: readMood(state.stress, state.dopamine) };
}

function fakeRunner(): Runner {
  return {
    id: "fake",
    limits: [],
    open: () => {
      throw new Error("열리지 않아야 합니다");
    },
  };
}

const tempDirs: string[] = [];
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

const openedServices: AppServices[] = [];
function makeServices(): AppServices {
  const services = createAppServices({
    apiKey: async () => "sk-test",
    userConfig: {},
    onWarning: () => undefined,
    homeDir: tempDir("host-home-"),
    configDir: tempDir("host-config-"),
    runners: { chat: fakeRunner, research: fakeRunner },
    modelClient: fakeModelClient({ failure: "시험에서는 부르지 않음" }).client,
  });
  openedServices.push(services);
  return services;
}

afterEach(async () => {
  await Promise.all(openedServices.splice(0).map((services) => services.migration.done));
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const image: InputImage = { path: "/att/a.png", mediaType: "image/png" };

const carryOver: CarryOver = { kind: "summary", fromSessionId: "s0", text: "요약" };

const turnResult: HarnessEvent = {
  type: "turn_result",
  usage: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 },
  model: "claude-test",
  costUsd: 0,
  totalCostUsd: 0,
  isError: false,
};

interface FakeOptions {
  beforeStart?: (io: StartupIo) => Promise<void>;
  startFailures?: number;
  hasRecord?: boolean;
  /** 주면 session.start가 이것이 끝날 때까지 기다린다 */
  startGate?: Promise<void>;
  pendingProposal?: boolean;
}

/** 가짜 대화: 세션은 시험에 필요한 것만 흉내 낸다 */
function fakeConversation(configDir: string, options: FakeOptions = {}) {
  const listeners: ((event: HarnessEvent) => void)[] = [];
  let failures = options.startFailures ?? 0;
  const state = {
    hasRecord: options.hasRecord ?? false,
    busy: false,
    mode: "default" as PermissionMode,
    carryOver: undefined as CarryOver | undefined,
  };
  const calls: string[] = [];
  const injected = {
    resolve: (_text: string): void => undefined,
    reject: (_error: Error): void => undefined,
  };
  const session = {
    get sessionId() {
      return "s1";
    },
    get hasRecord() {
      return state.hasRecord;
    },
    get isBusy() {
      return state.busy;
    },
    get currentPermissionMode() {
      return state.mode;
    },
    get currentModel() {
      return "claude-test";
    },
    get requestedModel() {
      return undefined;
    },
    get totalCostUsd() {
      return 0;
    },
    get currentCarryOver() {
      return state.carryOver;
    },
    onEvent: (listener: (event: HarnessEvent) => void) => listeners.push(listener),
    start: vi.fn(async (_resume?: string) => {
      calls.push("start");
      await options.startGate;
      if (failures > 0) {
        failures--;
        throw new Error("연결 실패");
      }
    }),
    send: vi.fn((_text: string, _images?: InputImage[]) => {
      calls.push("send");
    }),
    replace: vi.fn(async (_resume?: string, _options?: { carryOver?: CarryOver }) => true),
    // 실제 세션처럼 앱의 input 이벤트를 바로 내고, 응답은 시험이 injected로 끝낸다
    runInjectedTurn: vi.fn(
      (text: string, _options: { tag: string; blockTools: boolean }) =>
        new Promise<string>((resolve, reject) => {
          injected.resolve = resolve;
          injected.reject = reject;
          for (const listener of listeners) listener({ type: "input", entryId: "i1", text, source: "injected" });
        }),
    ),
    recordHandoffOut: vi.fn(async (_entry: { toPersona: string }) => undefined),
    interrupt: vi.fn(async () => {
      injected.reject(new Error("중단"));
    }),
    compact: vi.fn(async (_instruction?: string) => undefined),
    setPermissionMode: vi.fn(async (mode: PermissionMode) => {
      state.mode = mode;
      for (const listener of listeners) listener({ type: "permission_mode", mode });
    }),
    setModel: vi.fn(async (_model: string) => undefined),
    listModels: vi.fn(async () => [{ id: "m1", label: "모델 1" }]),
  };
  const close = vi.fn(async () => undefined);
  const bindGrowthAsker = vi.fn();
  const conversation: Conversation = {
    session: session as unknown as HarnessSession,
    persona: { snapshot, subscribe: () => () => undefined },
    commandContext: {
      session: session as unknown as HarnessSession,
      // 호스트가 addUsage로 쓰는 곳과 같은 앱 설정 폴더를 읽는다
      readUsage: () => readUsage(configDir),
    },
    beforeStart: async (io) => {
      calls.push("beforeStart");
      await options.beforeStart?.(io);
    },
    // 앱 코어는 턴 기록 뒤의 사용량을 돌려준다. 시험은 같은 앱 설정 폴더를 그대로 읽는다.
    usageAfterTurn: () => readUsage(configDir),
    pendingProposal: options.pendingProposal ?? false,
    bindGrowthAsker,
    close,
  };
  const emit = (event: HarnessEvent): void => {
    for (const listener of listeners) listener(event);
  };
  return { conversation, session, close, bindGrowthAsker, emit, calls, state, injected };
}

async function setup(options: FakeOptions = {}) {
  const services = makeServices();
  await addUsage(1.5, services.configDir);
  const fake = fakeConversation(services.configDir, options);
  const messages: MainToRenderer[] = [];
  let opened: OpenConversationParams | undefined;
  const actions = {
    newConversation: vi.fn(async (_persona: string, _inNewWindow: boolean) => undefined),
    openSession: vi.fn(async (_id: string, _inNewWindow: boolean) => undefined),
    openSessionSheet: vi.fn(),
  };
  const usageListeners = new Set<(call: UsageCall) => void>();
  const cost = {
    brief: vi.fn(async (sessionId: string | undefined): Promise<CostBrief> => ({
      sessionUsd: sessionId === undefined ? 0 : 0.42,
      today: { usd: 3.1 },
      remaining: { usd: 81.2, confirmed: false },
    })),
    subscribe: (listener: (call: UsageCall) => void) => {
      usageListeners.add(listener);
      return () => {
        usageListeners.delete(listener);
      };
    },
  };
  const recordUsage = (call: Partial<UsageCall> = {}): void => {
    for (const listener of usageListeners) listener({ at: new Date().toISOString(), kind: "turn", models: {}, usd: 0.1, ...call });
  };
  const deps: ConversationHostDeps = {
    windowId: 7,
    cwd: "/work/proj",
    persona: "rapi",
    services,
    post: (message) => {
      // 보내는 모든 메시지는 IPC로 복제될 수 있어야 한다(signal 같은 값이 섞이면 던진다)
      expect(isMainToRenderer(structuredClone(message))).toBe(true);
      messages.push(message);
    },
    open: async (_services, params): Promise<OpenConversationResult> => {
      opened = params;
      return { ok: true, conversation: fake.conversation };
    },
    readWorkspace: async () => ({ directory: "~/proj", branch: "main" }),
    // 파일 접근과 같은 findProjectRoot 결과(시험은 cwd 위 폴더)
    projectRoot: async () => "/work",
    // main이 저장된 언어·단축키로 만든 설정(기본값과 다르게 두어 덮어쓰지 않는지 본다)
    settings: () => ({ showThinking: false, language: "en", shortcuts: effectiveShortcuts({ find: "CmdOrCtrl+G" }) }),
    carryState: () => ({ phase: "idle" }),
    // 저장소가 아는 id는 id1 하나
    attachments: { resolve: (id) => (id === "id1" ? image : undefined) },
    actions,
    cost,
    // main이 창마다 들고 새 호스트에 넘기는 요청 id 카운터
    nextRequestId: (() => {
      let seq = 0;
      return () => ++seq;
    })(),
  };
  const host = createConversationHost(deps);
  const params = (): OpenConversationParams => {
    if (opened === undefined) throw new Error("아직 열리지 않음");
    return opened;
  };
  const phases = (): ScreenPhase[] =>
    messages.flatMap((message) => (message.channel === "window:state" ? [message.state.phase] : []));
  const of = <C extends MainToRenderer["channel"]>(channel: C): Extract<MainToRenderer, { channel: C }>[] =>
    messages.filter((message): message is Extract<MainToRenderer, { channel: C }> => message.channel === channel);
  return { host, fake, messages, params, phases, of, actions, deps, cost, recordUsage, usageListeners };
}

describe("createConversationHost", () => {
  it("시작 질문이 끝난 뒤에 세션을 미리 연결하고 phase를 startup → empty로 보낸다", async () => {
    let finishStartup = (): void => undefined;
    const ctx = await setup({ beforeStart: () => new Promise<void>((resolve) => (finishStartup = resolve)) });
    const started = ctx.host.start();
    await vi.waitFor(() => expect(ctx.fake.calls).toContain("beforeStart"));
    expect(ctx.fake.session.start).not.toHaveBeenCalled();
    expect(ctx.phases()).toContain("startup");
    finishStartup();
    await started;
    expect(ctx.fake.calls).toEqual(["beforeStart", "start"]);
    const phases = ctx.phases();
    expect(phases.indexOf("startup")).toBeLessThan(phases.lastIndexOf("empty"));
    expect(phases.at(-1)).toBe("empty");
    expect(ctx.params().interactive).toBe(true);
    // GUI는 생각 요약을 받아 설정에 따라 혼잣말로 보인다
    expect(ctx.params().thinkingSummary).toBe(true);
    expect(ctx.host.openFailed).toBe(false);
    expect(ctx.params().persona).toBe("rapi");
    const state = ctx.of("window:state").at(-1)?.state;
    expect(state).toMatchObject({ windowId: 7, cwd: "/work/proj", cwdLabel: "~/proj", branch: "main", model: "claude-test" });
    expect(state?.persona.name).toBe("rapi");
  });

  it("window:state에 프로젝트 루트(projectRoot)를 싣고, 읽지 못하면 싣지 않는다(화면은 cwd로 대체)", async () => {
    const ctx = await setup();
    await ctx.host.start();
    expect(ctx.of("window:state").at(-1)?.state.projectRoot).toBe("/work");
    const failing = createConversationHost({ ...ctx.deps, projectRoot: async () => { throw new Error("x"); } });
    const before = ctx.of("window:state").length;
    await failing.start();
    const states = ctx.of("window:state").slice(before);
    expect(states.length).toBeGreaterThan(0);
    expect(states.every((message) => message.state.projectRoot === undefined)).toBe(true);
  });

  it("성장 질문 창을 묶는다(source ask_user)", async () => {
    const ctx = await setup();
    await ctx.host.start();
    const asker = ctx.fake.bindGrowthAsker.mock.calls[0]?.[0];
    expect(typeof asker).toBe("function");
    void asker({ questions: [{ question: "바꿀까요?", header: "성장", options: [], multiSelect: false }] });
    expect(ctx.of("question:request").at(-1)?.request.source).toBe("ask_user");
  });

  it("시작 질문의 ask는 source startup으로 카드를 띄운다", async () => {
    const answers: (UserQuestionAnswers | undefined)[] = [];
    const ctx = await setup({
      beforeStart: async (io) => {
        answers.push(await io.ask({ questions: [{ question: "신뢰할까요?", header: "신뢰", options: [], multiSelect: false }] }));
      },
    });
    const started = ctx.host.start();
    await vi.waitFor(() => expect(ctx.of("question:request")).toHaveLength(1));
    const card = ctx.of("question:request")[0];
    expect(card?.request.source).toBe("startup");
    ctx.host.answerQuestion(card?.id ?? -1, { "신뢰할까요?": "신뢰" });
    await started;
    expect(answers).toEqual([{ "신뢰할까요?": "신뢰" }]);
  });

  it("권한 요청에 id를 붙여 보내고 답으로 끝내며, signal이 abort되면 request:cancel을 보낸다", async () => {
    const ctx = await setup();
    await ctx.host.start();
    const prompter = ctx.params().prompter;
    const answered = prompter({ toolName: "Bash", summary: "ls", input: { command: "ls" } });
    const card = ctx.of("permission:request")[0];
    expect(card).toEqual({ channel: "permission:request", id: 1, request: { toolName: "Bash", summary: "ls", input: { command: "ls" } } });
    ctx.host.answerPermission(1, "always");
    await expect(answered).resolves.toBe("always");

    const controller = new AbortController();
    const cancelled = prompter({ toolName: "Edit", summary: "a.ts", signal: controller.signal });
    expect(ctx.of("permission:request").at(-1)?.id).toBe(2);
    expect(ctx.of("permission:request").at(-1)?.request).not.toHaveProperty("signal");
    controller.abort();
    await expect(cancelled).resolves.toBe("deny");
    expect(ctx.of("request:cancel")).toEqual([{ channel: "request:cancel", id: 2 }]);
  });

  it("질문 요청의 signal이 abort되면 request:cancel을 보내고 undefined로 끝낸다", async () => {
    const ctx = await setup();
    await ctx.host.start();
    const controller = new AbortController();
    const asked = ctx.params().asker({
      questions: [{ question: "무엇을?", header: "질문", options: [], multiSelect: false }],
      signal: controller.signal,
    });
    const card = ctx.of("question:request").at(-1);
    expect(card?.request.source).toBe("ask_user");
    controller.abort();
    await expect(asked).resolves.toBeUndefined();
    expect(ctx.of("request:cancel")).toEqual([{ channel: "request:cancel", id: card?.id }]);
  });

  it("떠 있는 권한·질문 요청은 close() 때 deny·undefined로 끝나고 대화를 한 번 닫는다", async () => {
    const ctx = await setup();
    await ctx.host.start();
    const permission = ctx.params().prompter({ toolName: "Bash", summary: "rm" });
    const question = ctx.params().asker({ questions: [{ question: "q", header: "h", options: [], multiSelect: false }] });
    await ctx.host.close();
    await expect(permission).resolves.toBe("deny");
    await expect(question).resolves.toBeUndefined();
    expect(ctx.fake.close).toHaveBeenCalledTimes(1);
    await ctx.host.close();
    expect(ctx.fake.close).toHaveBeenCalledTimes(1);
  });

  it("close()는 남은 요청마다 request:cancel을 보내 화면의 옛 카드를 지운다", async () => {
    const ctx = await setup();
    await ctx.host.start();
    void ctx.params().prompter({ toolName: "Bash", summary: "rm" });
    void ctx.params().asker({ questions: [{ question: "q", header: "h", options: [], multiSelect: false }] });
    const ids = [...ctx.of("permission:request"), ...ctx.of("question:request")].map((message) => message.id);
    await ctx.host.close();
    expect(ctx.of("request:cancel").map((message) => message.id).sort()).toEqual(ids.sort());
  });

  it("같은 창에서 호스트를 바꾸면 요청 id가 main의 카운터로 이어져 겹치지 않는다", async () => {
    const ctx = await setup();
    await ctx.host.start();
    void ctx.params().prompter({ toolName: "Bash", summary: "ls" });
    const first = ctx.of("permission:request").at(-1)?.id;
    await ctx.host.close();
    const next = createConversationHost(ctx.deps);
    await next.start();
    void ctx.params().prompter({ toolName: "Bash", summary: "pwd" });
    const second = ctx.of("permission:request").at(-1)?.id;
    expect(first).toBe(1);
    expect(second).toBe(2);
  });

  it("start()는 시작하자마자 conversation:reset을 보내 화면을 빈 대화로 만든다", async () => {
    const ctx = await setup();
    await ctx.host.start();
    expect(ctx.messages[0]).toEqual({ channel: "conversation:reset" });
    expect(ctx.of("conversation:reset")).toHaveLength(1);
  });

  it("replaceSession()으로 빈 새 대화가 되면 conversation:reset을, 기록이 있는 세션을 열면 보내지 않는다", async () => {
    const ctx = await setup();
    await ctx.host.start();
    await expect(ctx.host.replaceSession()).resolves.toBe(true);
    expect(ctx.of("conversation:reset")).toHaveLength(2);
    ctx.fake.state.hasRecord = true;
    await expect(ctx.host.replaceSession("old")).resolves.toBe(true);
    // 이전 세션 열기는 history가 대화를 갈아 끼운다
    expect(ctx.of("conversation:reset")).toHaveLength(2);
    ctx.fake.session.replace.mockResolvedValueOnce(false);
    ctx.fake.state.hasRecord = false;
    await expect(ctx.host.replaceSession()).resolves.toBe(false);
    expect(ctx.of("conversation:reset")).toHaveLength(2);
  });

  it("교체 중에 보낸 말은 reset에 지워지지 않고 reset 메시지에 실려 새 대화에 남는다", async () => {
    const ctx = await setup();
    await ctx.host.start();
    let finish: (value: boolean) => void = () => undefined;
    ctx.fake.session.replace.mockImplementationOnce(() => new Promise<boolean>((resolve) => (finish = resolve)));
    const replacing = ctx.host.replaceSession();
    ctx.host.send("교체 중 보낸 말", [], []);
    finish(true);
    await replacing;
    expect(ctx.messages.slice(-4).map((m) => m.channel)).toContain("conversation:resent");
    const resetAt = ctx.messages.findLastIndex((m) => m.channel === "conversation:reset");
    const resentAt = ctx.messages.findLastIndex((m) => m.channel === "conversation:resent");
    expect(resentAt).toBeGreaterThan(resetAt);
    expect(ctx.of("conversation:resent")).toEqual([{ channel: "conversation:resent", items: [{ text: "교체 중 보낸 말" }] }]);
    // 다음 교체에는 이어지지 않는다
    await ctx.host.replaceSession();
    expect(ctx.of("conversation:resent")).toHaveLength(1);
  });

  it("교체 중에 보낸 그림은 경로와 첨부 id를 함께 실어 다시 그린다", async () => {
    const ctx = await setup();
    await ctx.host.start();
    let finish: (value: boolean) => void = () => undefined;
    ctx.fake.session.replace.mockImplementationOnce(() => new Promise<boolean>((resolve) => (finish = resolve)));
    const replacing = ctx.host.replaceSession();
    ctx.host.send("", [], ["id1"]);
    finish(true);
    await replacing;
    expect(ctx.of("conversation:resent")).toEqual([
      { channel: "conversation:resent", items: [{ text: "", images: [image.path], imageIds: ["id1"] }] },
    ]);
  });

  it("겹친 교체에서 먼저 끝난 교체가 나중 교체의 모으기를 지우지 않는다", async () => {
    const ctx = await setup();
    await ctx.host.start();
    const finishers: Array<(value: boolean) => void> = [];
    ctx.fake.session.replace.mockImplementation(() => new Promise<boolean>((resolve) => finishers.push(resolve)));
    const first = ctx.host.replaceSession();
    const second = ctx.host.replaceSession();
    finishers[0]?.(false);
    await first;
    ctx.host.send("두 번째 교체 중", [], []);
    finishers[1]?.(true);
    await second;
    expect(ctx.of("conversation:resent").at(-1)?.items.map((item) => item.text)).toEqual(["두 번째 교체 중"]);
  });

  it("교체 A 중에 보낸 말은 교체 B가 성공한 뒤에도 남는다", async () => {
    const ctx = await setup();
    await ctx.host.start();
    const finishers: Array<(value: boolean) => void> = [];
    ctx.fake.session.replace.mockImplementation(() => new Promise<boolean>((resolve) => finishers.push(resolve)));
    const first = ctx.host.replaceSession();
    ctx.host.send("A 중에 보낸 말", [], []);
    const second = ctx.host.replaceSession();
    ctx.host.send("B 중에 보낸 말", [], []);
    finishers[0]?.(false);
    await first;
    finishers[1]?.(true);
    await second;
    expect(ctx.of("conversation:resent").at(-1)?.items.map((item) => item.text)).toEqual(["A 중에 보낸 말", "B 중에 보낸 말"]);
  });

  it("기록 있는 세션 교체에서도 replace 중 보낸 말은 다시 그리고, 옮기기를 기다리는 동안 보낸 말은 다시 그리지 않는다", async () => {
    const ctx = await setup();
    let finishMigration: () => void = () => undefined;
    const done = new Promise<void>((resolve) => (finishMigration = resolve));
    ctx.deps.services = { ...ctx.deps.services, migration: { ...ctx.deps.services.migration, done } };
    const host = createConversationHost(ctx.deps);
    await host.start();
    ctx.fake.state.hasRecord = true;
    let finish: (value: boolean) => void = () => undefined;
    ctx.fake.session.replace.mockImplementationOnce(() => new Promise<boolean>((resolve) => (finish = resolve)));
    const replacing = host.replaceSession("old");
    host.send("옮기는 중 보낸 말", [], []);
    finishMigration();
    await vi.waitFor(() => expect(ctx.fake.session.replace).toHaveBeenCalled());
    host.send("replace 중 보낸 말", [], []);
    finish(true);
    await replacing;
    expect(ctx.of("conversation:resent").at(-1)?.items.map((item) => item.text)).toEqual(["replace 중 보낸 말"]);
    // reset은 start의 한 번뿐(history가 갈아 끼운다)
    expect(ctx.of("conversation:reset")).toHaveLength(1);
  });

  it("deps.open이 던지면 열기 실패(error phase)로 다룬다", async () => {
    const ctx = await setup();
    ctx.deps.open = async () => {
      throw new Error("열기 폭발");
    };
    const host = createConversationHost(ctx.deps);
    await host.start();
    expect(host.openFailed).toBe(true);
    expect(ctx.phases().at(-1)).toBe("error");
  });

  it("닫힌 호스트의 늦은 warn은 창으로 보내지 않는다", async () => {
    const ctx = await setup();
    await ctx.host.start();
    let fail: (error: Error) => void = () => undefined;
    ctx.fake.session.replace.mockImplementationOnce(() => new Promise<boolean>((_resolve, reject) => (fail = reject)));
    const replacing = ctx.host.replaceSession();
    await ctx.host.close();
    const before = ctx.messages.length;
    fail(new Error("늦은 실패"));
    await replacing;
    expect(ctx.messages.slice(before)).toEqual([]);
  });

  it("대기 중인 관계 단계 제안이 있으면 시작 질문·연결 뒤 /relationship review를 돌린다", async () => {
    const ctx = await setup({ pendingProposal: true });
    const review = vi.fn(async () => ({ kind: "noPending" as const }));
    const opened = ctx.deps.open;
    ctx.deps.open = async (services, params) => {
      const result = await opened(services, params);
      if (result.ok) {
        result.conversation.commandContext.relationship = {
          report: () => "",
          review,
          recompute: async () => undefined,
          hasPendingProposal: () => true,
        } as unknown as NonNullable<Conversation["commandContext"]["relationship"]>;
      }
      return result;
    };
    const host = createConversationHost(ctx.deps);
    await host.start("abc");
    expect(ctx.fake.calls).toEqual(["beforeStart", "start"]);
    await vi.waitFor(() => expect(review).toHaveBeenCalledTimes(1));
  });

  it("대기 제안이 없으면 /relationship review를 돌리지 않는다", async () => {
    const ctx = await setup();
    await ctx.host.start();
    await new Promise((resolve) => setTimeout(resolve, 10));
    // 돌렸다면 인격 관계가 없는 가짜 맥락이라 "인격 없음" 문구가 찍힌다
    expect(ctx.of("command:print")).toEqual([]);
  });

  it("ready()는 상태·인격·설정과 떠 있는 요청을 같은 id로 다시 보내고, 기록이 있으면 history를 다시 보낸다", async () => {
    const ctx = await setup({ hasRecord: true });
    const entries = [{ type: "user", id: "e1", at: "2026-12-17T00:00:00Z", text: "안녕" }];
    ctx.deps.services.records.open = vi.fn(async () => ({ entries }) as unknown as Awaited<ReturnType<AppServices["records"]["open"]>>);
    await ctx.host.start();
    void ctx.params().prompter({ toolName: "Bash", summary: "ls" });
    const before = ctx.messages.length;
    ctx.host.ready();
    const after = ctx.messages.slice(before);
    const channels = after.map((message) => message.channel);
    expect(channels).toEqual(expect.arrayContaining(["window:state", "persona:display", "settings:changed", "permission:request"]));
    const resent = after.find((message) => message.channel === "permission:request");
    expect(resent).toMatchObject({ id: 1, request: { toolName: "Bash" } });
    expect(after.find((message) => message.channel === "settings:changed")).toEqual({
      channel: "settings:changed",
      settings: { showThinking: false, language: "en", shortcuts: effectiveShortcuts({ find: "CmdOrCtrl+G" }) },
    });
    await vi.waitFor(() =>
      expect(ctx.of("session:event").some((message) => message.event.type === "history")).toBe(true),
    );
    expect(ctx.deps.services.records.open).toHaveBeenCalledWith("s1", "/work/proj");
  });

  it("미리 연결이 던지면 warn 알림과 phase empty, 첫 send에서 다시 연결한 뒤 보낸다", async () => {
    const ctx = await setup({ startFailures: 1 });
    await ctx.host.start();
    expect(ctx.of("notice")).toEqual([
      { channel: "notice", level: "warn", text: "연결하지 못했어요. 첫 메시지를 보낼 때 다시 연결합니다: 연결 실패" },
    ]);
    expect(ctx.phases().at(-1)).toBe("empty");
    ctx.host.send("안녕", [], []);
    await vi.waitFor(() => expect(ctx.fake.session.send).toHaveBeenCalledWith("안녕"));
    expect(ctx.fake.calls).toEqual(["beforeStart", "start", "start", "send"]);
    expect(ctx.phases().at(-1)).toBe("chat");
  });

  it("다시 연결도 실패하면 warn 알림을 내고 입력은 보내지 않는다", async () => {
    const ctx = await setup({ startFailures: 2 });
    await ctx.host.start();
    ctx.host.send("안녕", [], []);
    await vi.waitFor(() => expect(ctx.of("notice")).toHaveLength(2));
    expect(ctx.of("notice")[1]?.level).toBe("warn");
    expect(ctx.fake.session.send).not.toHaveBeenCalled();
  });

  it("send는 첨부 경로를 메시지 끝에 줄마다 붙이고 첫 입력이면 phase chat", async () => {
    const ctx = await setup();
    await ctx.host.start();
    ctx.host.send("봐 줘", ["/a/b.png", "/c.ts"], []);
    expect(ctx.fake.session.send).toHaveBeenCalledWith("봐 줘\n\n/a/b.png\n/c.ts");
    expect(ctx.phases().at(-1)).toBe("chat");
  });

  it("명령을 라우팅한다: /clear·/resume·/resume <id>는 창 쪽 동작, 그 밖은 runCommand", async () => {
    const ctx = await setup();
    await ctx.host.start();
    await ctx.host.runCommand("/clear");
    expect(ctx.actions.newConversation).toHaveBeenCalledWith("rapi", false);
    await ctx.host.runCommand("/resume");
    expect(ctx.actions.openSessionSheet).toHaveBeenCalledTimes(1);
    await ctx.host.runCommand("/resume abc");
    expect(ctx.actions.openSession).toHaveBeenCalledWith("abc", false);
    await ctx.host.runCommand("/cost");
    expect(ctx.of("command:print").at(-1)?.text).toContain("전체 누적 $1.5000");
  });

  it("본 대화 글의 행동 줄을 persona:display로 보내고 서브에이전트 글은 무시한다", async () => {
    const ctx = await setup();
    await ctx.host.start();
    ctx.fake.emit({ type: "text_delta", text: "(하품한다)\n", agentId: "a1" });
    expect(ctx.of("persona:display").some((message) => message.display.latestAction !== undefined)).toBe(false);
    ctx.fake.emit({ type: "text_delta", text: "(고개를 끄덕인다)\n네" });
    expect(ctx.of("persona:display").at(-1)?.display.latestAction).toBe("고개를 끄덕인다");
    expect(ctx.of("session:event").map((message) => message.event.type)).toEqual(["text_delta", "text_delta"]);
  });

  it("permission_mode·turn_result 때 window:state를 보낸다. 사용량은 호스트가 더하지 않는다", async () => {
    const ctx = await setup();
    await ctx.host.start();
    const before = ctx.of("window:state").length;
    ctx.fake.state.mode = "plan";
    ctx.fake.emit({ type: "permission_mode", mode: "plan" });
    expect(ctx.of("window:state").at(-1)?.state.mode).toBe("plan");
    // 턴 금액은 앱 코어가 기록한다(여기서는 같은 사용량 파일에 한 번 더한 것으로 흉내 낸다)
    await addUsage(0.25, ctx.deps.services.configDir);
    ctx.fake.emit({
      type: "turn_result",
      usage: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 },
      model: "claude-test",
      costUsd: 0.25,
      totalCostUsd: 0.25,
      isError: false,
    });
    await vi.waitFor(() => expect(ctx.of("window:state").length).toBeGreaterThan(before + 1));
    // 시작 때 읽은 1.5에 이번 턴 0.25가 같은 사용량 파일에 더해진다. 호스트가 다시 더했다면 2.0이 된다
    expect((await readUsage(ctx.deps.services.configDir)).spentUsd).toBeCloseTo(1.75);
  });

  it("대화를 열지 못하면 phase error와 이유를 보낸다", async () => {
    const ctx = await setup();
    ctx.deps.open = async () => ({ ok: false, message: "인격을 찾지 못했습니다" });
    const host = createConversationHost(ctx.deps);
    await host.start();
    const state = ctx.of("window:state").at(-1)?.state;
    expect(state?.phase).toBe("error");
    expect(state?.errorMessage).toBe("인격을 찾지 못했습니다");
    expect(host.sessionId).toBeUndefined();
    // main이 이 값을 보고 인격 잠금을 놓는다(spec 12절)
    expect(host.openFailed).toBe(true);
  });

  it("대화를 열지 못한 창에서도 /persona-create는 이름을 묻고 만들며, 흐름이 끝난 뒤에 resolve한다", async () => {
    const ctx = await setup();
    let finish = (): void => undefined;
    const created: string[] = [];
    ctx.deps.open = async () => ({ ok: false, message: "인격을 찾지 못했습니다" });
    ctx.deps.createPersona = async (name, io) => {
      created.push(name);
      io.print("만드는 중");
      await new Promise<void>((resolve) => (finish = resolve));
    };
    const host = createConversationHost(ctx.deps);
    await host.start();
    let done = false;
    const running = host.runCommand("/persona-create").then(() => {
      done = true;
    });
    await vi.waitFor(() => expect(ctx.of("question:request")).toHaveLength(1));
    const card = ctx.of("question:request")[0];
    expect(card?.request.source).toBe("command");
    const question = card?.request.questions[0]?.question ?? "";
    host.answerQuestion(card?.id ?? -1, { [question]: "mio" });
    await vi.waitFor(() => expect(created).toEqual(["mio"]));
    expect(ctx.of("command:print").map((message) => message.text)).toContain("만드는 중");
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(done).toBe(false);
    finish();
    await running;
    expect(done).toBe(true);
  });

  it("인격 만들기 흐름이 던져도 상태(window:state)를 보낸다", async () => {
    const ctx = await setup();
    ctx.deps.createPersona = async () => {
      throw new Error("만들기 실패");
    };
    const host = createConversationHost(ctx.deps);
    await host.start();
    const before = ctx.of("window:state").length;
    await expect(host.runCommand("/persona-create mio")).rejects.toThrow("만들기 실패");
    expect(ctx.of("window:state").length).toBe(before + 1);
  });

  it("대화가 열린 창의 /persona-create는 응답 중이면 만들지 않고, 아니면 같은 처리로 만든다", async () => {
    const ctx = await setup();
    const created: string[] = [];
    ctx.deps.createPersona = async (name) => {
      created.push(name);
    };
    const host = createConversationHost(ctx.deps);
    await host.start();
    ctx.fake.state.busy = true;
    await host.runCommand("/persona-create mio");
    expect(created).toEqual([]);
    expect(ctx.of("command:print").at(-1)?.text).toBe("턴이 끝난 뒤 다시 입력해 주세요");
    ctx.fake.state.busy = false;
    await host.runCommand("/persona-create mio");
    expect(created).toEqual(["mio"]);
  });

  it("answerPermission의 결정 타입을 그대로 넘긴다", async () => {
    const ctx = await setup();
    await ctx.host.start();
    const decisions: PermissionDecision[] = [];
    void ctx.params().prompter({ toolName: "ExitPlanMode", summary: "계획", plan: {} }).then((d) => decisions.push(d));
    ctx.host.answerPermission(1, "allowAcceptEdits");
    await vi.waitFor(() => expect(decisions).toEqual(["allowAcceptEdits"]));
  });
  it("start(resume) 진행 중 send는 start를 다시 부르지 않고 바로 보낸다(resume 연결을 덮지 않음)", async () => {
    let openGate = (): void => undefined;
    const ctx = await setup({ startGate: new Promise<void>((resolve) => (openGate = resolve)) });
    const started = ctx.host.start("abc");
    await vi.waitFor(() => expect(ctx.fake.session.start).toHaveBeenCalledTimes(1));
    ctx.host.send("안녕", [], []);
    expect(ctx.fake.session.send).toHaveBeenCalledWith("안녕");
    openGate();
    await started;
    expect(ctx.fake.session.start).toHaveBeenCalledTimes(1);
    expect(ctx.fake.session.start).toHaveBeenCalledWith("abc");
    expect(ctx.phases().at(-1)).toBe("chat");
  });

  it("시작 질문 단계의 send는 start를 부르지 않고 보내지도 않는다", async () => {
    let finishStartup = (): void => undefined;
    const ctx = await setup({ beforeStart: () => new Promise<void>((resolve) => (finishStartup = resolve)) });
    const started = ctx.host.start();
    await vi.waitFor(() => expect(ctx.fake.calls).toContain("beforeStart"));
    ctx.host.send("안녕", [], []);
    await Promise.resolve();
    expect(ctx.fake.session.start).not.toHaveBeenCalled();
    expect(ctx.fake.session.send).not.toHaveBeenCalled();
    finishStartup();
    await started;
    expect(ctx.fake.session.start).toHaveBeenCalledTimes(1);
    expect(ctx.fake.session.send).not.toHaveBeenCalled();
    expect(ctx.phases().at(-1)).toBe("empty");
  });

  it("시작 질문 중 close()하면 연결하지 않고 phase를 더 보내지 않는다", async () => {
    let finishStartup = (): void => undefined;
    const ctx = await setup({ beforeStart: () => new Promise<void>((resolve) => (finishStartup = resolve)) });
    const started = ctx.host.start();
    await vi.waitFor(() => expect(ctx.fake.calls).toContain("beforeStart"));
    await ctx.host.close();
    const count = ctx.phases().length;
    finishStartup();
    await started;
    expect(ctx.fake.session.start).not.toHaveBeenCalled();
    expect(ctx.phases()).toHaveLength(count);
  });

  it("replaceSession이 성공하면 최근 행동을 비우고 persona:display를 다시 보낸다", async () => {
    const ctx = await setup();
    await ctx.host.start();
    ctx.fake.emit({ type: "text_delta", text: "(고개를 끄덕인다)\n" });
    expect(ctx.of("persona:display").at(-1)?.display.latestAction).toBe("고개를 끄덕인다");
    // 줄이 끝나지 않은 행동 줄 조각은 새 대화로 이어지지 않는다
    ctx.fake.emit({ type: "text_delta", text: "(하품" });
    await expect(ctx.host.replaceSession()).resolves.toBe(true);
    expect(ctx.of("persona:display").at(-1)?.display).not.toHaveProperty("latestAction");
    ctx.fake.emit({ type: "text_delta", text: "한다)\n" });
    expect(ctx.of("persona:display").at(-1)?.display).not.toHaveProperty("latestAction");
  });
  it("start(resume)의 미리 연결이 실패하면 첫 send의 재연결도 같은 resume으로 연다", async () => {
    const ctx = await setup({ startFailures: 1 });
    await ctx.host.start("abc");
    ctx.host.send("안녕", [], []);
    await vi.waitFor(() => expect(ctx.fake.session.send).toHaveBeenCalledWith("안녕"));
    expect(ctx.fake.session.start.mock.calls).toEqual([["abc"], ["abc"]]);
  });

  it("interrupt·setMode·setModel·listModels는 세션으로 넘기고, compact는 /compact 명령으로 돈다", async () => {
    const ctx = await setup();
    await ctx.host.start();
    await ctx.host.interrupt();
    expect(ctx.fake.session.interrupt).toHaveBeenCalledTimes(1);
    await ctx.host.setMode("plan");
    expect(ctx.fake.session.setPermissionMode).toHaveBeenCalledWith("plan");
    expect(ctx.of("window:state").at(-1)?.state.mode).toBe("plan");
    await ctx.host.setModel("m1");
    expect(ctx.fake.session.setModel).toHaveBeenCalledWith("m1");
    await expect(ctx.host.listModels()).resolves.toEqual([{ id: "m1", label: "모델 1" }]);
    await ctx.host.compact("요약만");
    expect(ctx.fake.session.compact).toHaveBeenCalledWith("요약만");
    await ctx.host.compact();
    expect(ctx.fake.session.compact).toHaveBeenLastCalledWith(undefined);
  });

  it("setModel이 던지면 warn 알림으로 알린다", async () => {
    const ctx = await setup();
    await ctx.host.start();
    ctx.fake.session.setModel.mockRejectedValueOnce(new Error("턴 중"));
    await ctx.host.setModel("m1");
    expect(ctx.of("notice").at(-1)).toEqual({ channel: "notice", level: "warn", text: "턴 중" });
  });

  it("열기 전에는 listModels가 빈 목록이고 hasRecord는 세션 값을 따른다", async () => {
    const ctx = await setup({ hasRecord: true });
    await expect(ctx.host.listModels()).resolves.toEqual([]);
    expect(ctx.host.hasRecord).toBe(false);
    await ctx.host.start();
    expect(ctx.host.hasRecord).toBe(true);
  });
});

describe("생성물 판정", () => {
  function writeEvent(toolUseId: string, filePath: string): HarnessEvent {
    return { type: "tool_start", toolUseId, name: "Write", summary: filePath, input: { file_path: filePath, content: "x" } };
  }

  it("새 파일 Write면 tool:created가 session:event보다 먼저", async () => {
    const ctx = await setup();
    await ctx.host.start();
    const dir = tempDir("host-created-");
    ctx.fake.emit(writeEvent("t1", join(dir, "new.ts")));
    // 상대 경로는 cwd(/work/proj) 기준이라 없는 파일이다
    ctx.fake.emit(writeEvent("t2", "src/new.ts"));
    const channels = ctx.messages
      .filter((message) => message.channel === "tool:created" || message.channel === "session:event")
      .map((message) => (message.channel === "tool:created" ? `created:${message.toolUseId}` : `event:${message.channel === "session:event" && message.event.type === "tool_start" ? message.event.toolUseId : "-"}`));
    expect(channels.filter((name) => name !== "event:-")).toEqual(["created:t1", "event:t1", "created:t2", "event:t2"]);
  });

  it("있는 파일 Write면 tool:created 없음", async () => {
    const ctx = await setup();
    await ctx.host.start();
    const dir = tempDir("host-created-");
    const existing = join(dir, "old.ts");
    writeFileSync(existing, "old");
    ctx.fake.emit(writeEvent("t1", existing));
    // Write가 아니거나 경로가 없으면 판정하지 않는다
    ctx.fake.emit({ type: "tool_start", toolUseId: "t2", name: "Edit", summary: "", input: { file_path: join(dir, "x.ts") } });
    ctx.fake.emit({ type: "tool_start", toolUseId: "t3", name: "Write", summary: "", input: {} });
    expect(ctx.of("tool:created")).toEqual([]);
    expect(ctx.of("session:event").filter((message) => message.event.type === "tool_start")).toHaveLength(3);
  });
});

describe("비용 요약 알림", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("새 호스트가 start(resume)로 세션을 열면 그 세션 합계로 cost:summary를 보낸다(reset 뒤 상태 줄을 채움)", async () => {
    const ctx = await setup();
    await ctx.host.start("abc");
    await vi.waitFor(() => expect(ctx.of("cost:summary").length).toBeGreaterThan(0));
    const resetAt = ctx.messages.findIndex((message) => message.channel === "conversation:reset");
    const summaryAt = ctx.messages.findIndex((message) => message.channel === "cost:summary");
    expect(summaryAt).toBeGreaterThan(resetAt);
    expect(ctx.cost.brief).toHaveBeenLastCalledWith("s1");
    expect(ctx.of("cost:summary").at(-1)?.cost.sessionUsd).toBe(0.42);
  });

  it("세션 줄 기록 뒤 1초 안에 cost:summary 한 번", async () => {
    const ctx = await setup();
    await ctx.host.start();
    vi.useFakeTimers();
    const before = ctx.of("cost:summary").length;
    ctx.recordUsage({ sessionId: "s1" });
    await vi.advanceTimersByTimeAsync(500);
    ctx.recordUsage({ sessionId: "s1", kind: "persona" });
    // 세션 밖 줄도 오늘·잔액이 바뀌므로 모은다
    ctx.recordUsage({});
    // 다른 창의 세션 줄은 무시한다
    ctx.recordUsage({ sessionId: "other" });
    await vi.advanceTimersByTimeAsync(499);
    expect(ctx.of("cost:summary")).toHaveLength(before);
    await vi.advanceTimersByTimeAsync(1);
    expect(ctx.of("cost:summary")).toHaveLength(before + 1);
    expect(ctx.of("cost:summary").at(-1)?.cost).toEqual({ sessionUsd: 0.42, today: { usd: 3.1 }, remaining: { usd: 81.2, confirmed: false } });
    expect(ctx.cost.brief).toHaveBeenLastCalledWith("s1");
    await vi.advanceTimersByTimeAsync(5000);
    expect(ctx.of("cost:summary")).toHaveLength(before + 1);

    ctx.recordUsage({ sessionId: "other" });
    await vi.advanceTimersByTimeAsync(2000);
    expect(ctx.of("cost:summary")).toHaveLength(before + 1);
  });

  it("턴이 끝나면 턴 기록을 기다린 뒤 cost:summary를 보낸다", async () => {
    const ctx = await setup();
    await ctx.host.start();
    let finishRecord = (): void => undefined;
    const recorded = new Promise<void>((resolve) => (finishRecord = resolve));
    ctx.fake.conversation.usageAfterTurn = async () => {
      await recorded;
      return readUsage(ctx.deps.services.configDir);
    };
    const before = ctx.of("cost:summary").length;
    ctx.fake.emit({ type: "turn_result", costUsd: 0.1, totalCostUsd: 0.1, model: "claude-test", usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, isError: false });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(ctx.of("cost:summary")).toHaveLength(before);
    finishRecord();
    await vi.waitFor(() => expect(ctx.of("cost:summary")).toHaveLength(before + 1));
  });

  it("닫으면 타이머와 구독을 정리한다", async () => {
    const ctx = await setup();
    await ctx.host.start();
    vi.useFakeTimers();
    const before = ctx.of("cost:summary").length;
    ctx.recordUsage({ sessionId: "s1" });
    await ctx.host.close();
    await vi.advanceTimersByTimeAsync(2000);
    expect(ctx.of("cost:summary")).toHaveLength(before);
    expect(ctx.usageListeners.size).toBe(0);
  });

  it("화면이 다시 구독하거나 세션을 바꾸면 cost:summary를 보낸다", async () => {
    const ctx = await setup();
    await ctx.host.start();
    const before = ctx.of("cost:summary").length;
    ctx.host.ready();
    await vi.waitFor(() => expect(ctx.of("cost:summary")).toHaveLength(before + 1));
    await ctx.host.replaceSession();
    await vi.waitFor(() => expect(ctx.of("cost:summary")).toHaveLength(before + 2));
  });

  it("postCostSummary는 지금 세션의 요약을 바로 보낸다", async () => {
    const ctx = await setup();
    await ctx.host.start();
    await ctx.host.postCostSummary();
    expect(ctx.of("cost:summary").at(-1)?.cost.sessionUsd).toBe(0.42);
  });
});

describe("이어받기·숨은 턴·그림", () => {
  const sentEvents = (ctx: Awaited<ReturnType<typeof setup>>): string[] =>
    ctx.of("session:event").map((message) => message.event.type);
  const hiddenOptions = { tag: "carrySummary", blockTools: true, hidden: true } as const;

  it("숨은 턴의 이벤트는 turn_result까지 보내지 않고, 다음 사람 턴은 보낸다", async () => {
    const ctx = await setup();
    await ctx.host.start();
    const running = ctx.host.runInjectedTurn("요약해 줘", hiddenOptions);
    expect(ctx.fake.session.runInjectedTurn).toHaveBeenCalledWith("요약해 줘", { tag: "carrySummary", blockTools: true });
    ctx.fake.emit({ type: "text_delta", text: "요약" });
    ctx.fake.emit({ type: "tool_start", toolUseId: "t1", name: "Write", summary: "x", input: { file_path: "no-such-file" } });
    ctx.fake.injected.resolve("요약");
    await expect(running).resolves.toBe("요약");
    // 약속이 먼저 끝나고 늦게 오는 같은 턴의 turn_result도 나가지 않는다
    ctx.fake.emit(turnResult);
    expect(sentEvents(ctx)).toEqual([]);
    expect(ctx.of("tool:created")).toEqual([]);
    // 비용 요약·상태 처리는 그대로다
    await vi.waitFor(() => expect(ctx.of("cost:summary").length).toBeGreaterThan(1));
    ctx.fake.emit({ type: "input", entryId: "i2", text: "안녕", source: "human" });
    ctx.fake.emit({ type: "text_delta", text: "응" });
    expect(sentEvents(ctx)).toEqual(["input", "text_delta"]);
  });

  it.each<[string, HarnessEvent]>([
    ["사람 입력", { type: "input", entryId: "i2", text: "안녕", source: "human" }],
    ["session_start", { type: "session_start", sessionId: "s2", runner: "fake", model: "m" }],
  ])("turn_result 없이 끝난 숨은 턴의 숨김은 다음 %s에서 풀린다", async (_name, next) => {
    const ctx = await setup();
    await ctx.host.start();
    const running = ctx.host.runInjectedTurn("요약해 줘", hiddenOptions);
    ctx.fake.injected.reject(new Error("끊김"));
    await expect(running).rejects.toThrow("끊김");
    ctx.fake.emit({ type: "text_delta", text: "늦은 글" });
    expect(sentEvents(ctx)).toEqual([]);
    ctx.fake.emit(next);
    expect(sentEvents(ctx)).toEqual([next.type]);
  });

  it("턴을 시작하지 못한 숨은 턴은 아무것도 숨기지 않는다", async () => {
    const ctx = await setup();
    await ctx.host.start();
    ctx.fake.session.runInjectedTurn.mockRejectedValueOnce(new Error("연결 없음"));
    await expect(ctx.host.runInjectedTurn("요약해 줘", hiddenOptions)).rejects.toThrow("연결 없음");
    ctx.fake.emit({ type: "error", message: "알림" });
    expect(sentEvents(ctx)).toEqual(["error"]);
  });

  it("턴 중에 부른 숨은 턴은 거절하고 진행 중인 턴을 숨기지 않는다", async () => {
    const ctx = await setup();
    await ctx.host.start();
    ctx.fake.state.busy = true;
    await expect(ctx.host.runInjectedTurn("요약해 줘", hiddenOptions)).rejects.toThrow(BUSY_MESSAGE);
    expect(ctx.fake.session.runInjectedTurn).not.toHaveBeenCalled();
    ctx.fake.emit({ type: "text_delta", text: "진행" });
    expect(sentEvents(ctx)).toEqual(["text_delta"]);
  });

  it("숨은 턴 중 interrupt()하면 약속이 reject한다", async () => {
    const ctx = await setup();
    await ctx.host.start();
    const running = ctx.host.runInjectedTurn("요약해 줘", hiddenOptions);
    const rejected = expect(running).rejects.toThrow("중단");
    await ctx.host.interrupt();
    await rejected;
  });

  it("숨은 턴 중 interrupt 뒤 isError turn_result로 숨김이 풀리고 다음 사람 턴은 보낸다", async () => {
    const ctx = await setup();
    await ctx.host.start();
    const running = ctx.host.runInjectedTurn("요약해 줘", hiddenOptions);
    const rejected = expect(running).rejects.toThrow("중단");
    await ctx.host.interrupt();
    await rejected;
    ctx.fake.emit({ ...turnResult, isError: true });
    expect(sentEvents(ctx)).toEqual([]);
    ctx.fake.emit({ type: "input", entryId: "i2", text: "안녕", source: "human" });
    expect(sentEvents(ctx)).toEqual(["input"]);
  });

  it("숨은 턴의 글은 인격 패널의 행동 줄을 바꾸지 않는다", async () => {
    const ctx = await setup();
    await ctx.host.start();
    const displays = ctx.of("persona:display").length;
    const running = ctx.host.runInjectedTurn("요약해 줘", hiddenOptions);
    ctx.fake.emit({ type: "text_delta", text: "(고개를 끄덕인다)\n요약" });
    ctx.fake.injected.resolve("요약");
    await running;
    ctx.fake.emit(turnResult);
    expect(ctx.of("persona:display")).toHaveLength(displays);
  });

  it("숨은 턴이 끝난 뒤에도 session_closed는 화면으로 보낸다", async () => {
    const ctx = await setup();
    await ctx.host.start();
    const running = ctx.host.runInjectedTurn("요약해 줘", hiddenOptions);
    ctx.fake.injected.reject(new Error("끊김"));
    await expect(running).rejects.toThrow("끊김");
    ctx.fake.emit({ type: "text_delta", text: "늦은 글" });
    ctx.fake.emit({ type: "session_closed", sessionId: "s1", totalCostUsd: 0, resumable: false });
    expect(sentEvents(ctx)).toEqual(["session_closed"]);
  });

  it("미리 연결이 실패했으면 앱의 턴도 다시 연결한 뒤 돌린다", async () => {
    const ctx = await setup({ startFailures: 1 });
    await ctx.host.start();
    const running = ctx.host.runInjectedTurn("첫 인사", { tag: "greeting", blockTools: false, hidden: false });
    await vi.waitFor(() => expect(ctx.fake.session.runInjectedTurn).toHaveBeenCalled());
    expect(ctx.fake.session.start).toHaveBeenCalledTimes(2);
    ctx.fake.injected.resolve("반가워요");
    await expect(running).resolves.toBe("반가워요");
  });

  it("다시 연결도 실패하면 앱의 턴을 돌리지 않고 실패한다", async () => {
    const ctx = await setup({ startFailures: 2 });
    await ctx.host.start();
    await expect(
      ctx.host.runInjectedTurn("첫 인사", { tag: "greeting", blockTools: false, hidden: false }),
    ).rejects.toThrow(NOT_CONNECTED_MESSAGE);
    expect(ctx.fake.session.runInjectedTurn).not.toHaveBeenCalled();
  });

  it("hidden이 아닌 앱의 턴은 이벤트를 그대로 보낸다", async () => {
    const ctx = await setup();
    await ctx.host.start();
    const running = ctx.host.runInjectedTurn("남길 글", { tag: "handoff", blockTools: true, hidden: false });
    ctx.fake.emit({ type: "text_delta", text: "글" });
    ctx.fake.injected.resolve("글");
    await expect(running).resolves.toBe("글");
    expect(sentEvents(ctx)).toEqual(["input", "text_delta"]);
  });

  it("send는 파일 경로를 글에 붙이고 아는 그림만 넘기며, 모르는 id는 한 번 경고한다", async () => {
    const ctx = await setup();
    await ctx.host.start();
    ctx.host.send("본문", ["/p/x.txt"], ["id1", "zzz", "yyy"]);
    expect(ctx.fake.session.send).toHaveBeenCalledWith("본문\n\n/p/x.txt", [image]);
    expect(ctx.of("notice")).toEqual([{ channel: "notice", text: UNKNOWN_ATTACHMENT_MESSAGE, level: "warn" }]);
  });

  it("그림만 있는 send는 보내고, 모르는 그림뿐이면 보내지 않는다", async () => {
    const ctx = await setup();
    await ctx.host.start();
    ctx.host.send("", [], ["zzz"]);
    expect(ctx.fake.session.send).not.toHaveBeenCalled();
    ctx.host.send("", [], ["id1"]);
    expect(ctx.fake.session.send).toHaveBeenCalledWith("", [image]);
  });

  it("carryOver로 교체하면 교체 전에 reset을 보내고 교체 뒤에는 reset·resent를 보내지 않는다", async () => {
    const ctx = await setup();
    await ctx.host.start();
    const from = ctx.messages.length;
    ctx.fake.session.replace.mockImplementationOnce(async () => {
      ctx.host.send("교체 중 보낸 말", [], []);
      ctx.fake.emit({ type: "carry_over", carryOver });
      return true;
    });
    await expect(ctx.host.replaceSession(undefined, { carryOver })).resolves.toBe(true);
    expect(ctx.fake.session.replace).toHaveBeenCalledWith(undefined, { carryOver });
    const after = ctx.messages.slice(from);
    const channels = after.map((message) => message.channel);
    expect(channels.filter((channel) => channel === "conversation:reset")).toHaveLength(1);
    expect(channels.indexOf("conversation:reset")).toBeLessThan(channels.indexOf("session:event"));
    expect(channels).not.toContain("conversation:resent");
    // 카드가 있으니 빈 화면이 아니다
    expect(ctx.phases().at(-1)).toBe("chat");
  });

  it("턴 중의 carryOver 교체는 화면을 비우지 않는다", async () => {
    const ctx = await setup();
    await ctx.host.start();
    ctx.fake.state.busy = true;
    ctx.fake.session.replace.mockRejectedValueOnce(new Error(BUSY_MESSAGE));
    await expect(ctx.host.replaceSession(undefined, { carryOver })).resolves.toBe(false);
    expect(ctx.of("conversation:reset")).toHaveLength(1);
  });

  it("start의 carryOver를 세션에 넘기고, 연결에 실패해 다시 연결할 때도 넘긴다", async () => {
    const ctx = await setup({ startFailures: 1 });
    await ctx.host.start(undefined, { carryOver });
    expect(ctx.fake.session.start).toHaveBeenLastCalledWith(undefined, { carryOver });
    expect(ctx.phases().at(-1)).toBe("chat");
    ctx.host.send("안녕", [], []);
    await vi.waitFor(() => expect(ctx.fake.session.send).toHaveBeenCalled());
    expect(ctx.fake.session.start).toHaveBeenCalledTimes(2);
    expect(ctx.fake.session.start).toHaveBeenLastCalledWith(undefined, { carryOver });
  });

  it("window:state에 지금 세션의 기록 여부(hasRecord)를 싣는다(이어받기 토글)", async () => {
    const ctx = await setup();
    await ctx.host.start();
    expect(ctx.of("window:state").at(-1)?.state.hasRecord).toBe(false);
    ctx.fake.state.hasRecord = true;
    ctx.fake.emit(turnResult);
    expect(ctx.of("window:state").at(-1)?.state.hasRecord).toBe(true);
  });

  it("ready()는 창의 이어가기 상태를 carry:state로 다시 보낸다", async () => {
    const ctx = await setup();
    ctx.deps.carryState = () => ({ phase: "failed", kind: "handoff" });
    await ctx.host.start();
    ctx.host.ready();
    expect(ctx.of("carry:state")).toEqual([{ channel: "carry:state", state: { phase: "failed", kind: "handoff" } }]);
  });

  it("ready()는 지금 세션이 이어받은 글을 history 뒤에 carry_over로 다시 보낸다", async () => {
    const ctx = await setup({ hasRecord: true });
    const entries = [{ type: "user", id: "e1", at: "2026-12-17T00:00:00Z", text: "안녕" }];
    ctx.deps.services.records.open = vi.fn(async () => ({ entries }) as unknown as Awaited<ReturnType<AppServices["records"]["open"]>>);
    await ctx.host.start();
    ctx.fake.state.carryOver = carryOver;
    ctx.host.ready();
    await vi.waitFor(() => expect(sentEvents(ctx)).toContain("carry_over"));
    expect(sentEvents(ctx).slice(-2)).toEqual(["history", "carry_over"]);
    expect(ctx.of("session:event").at(-1)).toEqual({ channel: "session:event", event: { type: "carry_over", carryOver } });
  });

  it("ready()는 기록이 아직 없는 세션도 이어받은 글을 다시 보낸다", async () => {
    const ctx = await setup();
    await ctx.host.start(undefined, { carryOver });
    ctx.fake.state.carryOver = carryOver;
    ctx.host.ready();
    await vi.waitFor(() => expect(sentEvents(ctx)).toEqual(["carry_over"]));
  });

  it("recordHandoffOut은 세션에 넘기고, displayName은 인격 표시 이름이다", async () => {
    const ctx = await setup();
    expect(ctx.host.displayName).toBeUndefined();
    await ctx.host.start();
    expect(ctx.host.displayName).toBe(profile.displayName);
    await ctx.host.recordHandoffOut({ toPersona: "yuri" });
    expect(ctx.fake.session.recordHandoffOut).toHaveBeenCalledWith({ toPersona: "yuri" });
  });
});
