import { readFileSync } from "node:fs";
import type { HookCallback, HookInput as SdkHookInput } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, it, vi } from "vitest";
import type { ReactionJudge, ToneJudge } from "../src/persona/actions.js";
import { NO_SHEET_MESSAGE } from "../src/persona/condition/report.js";
import type { ConditionSheet, RareEventSpec } from "../src/persona/condition/sheet.js";
import { initialConditionState } from "../src/persona/condition/state.js";
import type { ConditionState } from "../src/persona/condition/state.js";
import type { HookInput, HookOutcome } from "../src/harness/hooks.js";
import { initialMood } from "../src/persona/mood.js";
import type { MoodState } from "../src/persona/mood.js";
import type { PersonaProfile } from "../src/persona/profile.js";
import { emptyMemoryFile } from "../src/persona/memory/experience.js";
import type { Experience, StartupMemories } from "../src/persona/memory/experience.js";
import type { MemoryRecorder } from "../src/persona/memory/recorder.js";
import { buildSystemAppend } from "../src/persona/prompt.js";
import { createPersonaRuntime } from "../src/persona/runtime.js";
import type {
  PersonaConditionDeps,
  PersonaMemoryDeps,
  PersonaRelationshipDeps,
  PersonaRuntimeDeps,
} from "../src/persona/runtime.js";
import { emptyRelationshipFile } from "../src/persona/relationship/ledger.js";
import type { RelationshipSnapshot } from "../src/persona/relationship/ledger.js";
import { DEFAULT_RELATIONSHIP_RULES } from "../src/persona/relationship/rules.js";
import type { RelationshipRules } from "../src/persona/relationship/rules.js";
import { SENSITIVITY_MULTIPLIERS } from "../src/persona/tuning.js";
import type { SignalSources } from "../src/persona/signals.js";

const PROFILE = JSON.parse(
  readFileSync(new URL("./fixtures/persona-rapi.json", import.meta.url), "utf8"),
) as PersonaProfile;
const START = new Date(2026, 10, 4, 10, 0);
const BASE = { sessionId: "s", cwd: "/tmp" };
const SDK_BASE = { session_id: "s", transcript_path: "/tmp/t", cwd: "/tmp" };

/** 모든 칭찬·욕 후보가 인격을 향한 말이라고 판단하는 가짜 대상 판단기. */
const towardPersona: ToneJudge = async () => ({ praise: "persona", insult: "persona" });

function quietSources(now: Date): SignalSources {
  return { now, readMemoryAvailablePercent: async () => 50, loadAverage1m: 0, cpuCount: 8 };
}

function setup(overrides: Partial<PersonaRuntimeDeps> = {}, start: Date = START) {
  let now = start;
  const saved: MoodState[] = [];
  const warnings: string[] = [];
  const deps: PersonaRuntimeDeps = {
    profile: PROFILE,
    initialState: initialMood(start),
    saveMood: async (state) => {
      saved.push(state);
    },
    signalSources: quietSources,
    judge: async () => undefined,
    toneJudge: async () => undefined,
    clock: () => now,
    onWarning: (message) => warnings.push(message),
    ...overrides,
  };
  const runtime = createPersonaRuntime(deps);
  const call = (input: HookInput): Promise<HookOutcome> => {
    const handler = runtime.hookHandlers[input.point];
    if (handler === undefined) {
      throw new Error(`처리기 ${input.point} 없음`);
    }
    return handler.run(input, new AbortController().signal);
  };
  const callSdk = (input: SdkHookInput): Promise<Record<string, unknown>> => {
    const callback: HookCallback | undefined = runtime.hooks[input.hook_event_name]?.[0]?.hooks[0];
    if (callback === undefined) {
      throw new Error(`hook ${input.hook_event_name} 없음`);
    }
    return callback(input, undefined, { signal: new AbortController().signal });
  };
  return {
    runtime,
    saved,
    warnings,
    call,
    callSdk,
    advance: (ms: number) => {
      now = new Date(now.getTime() + ms);
    },
    setTime: (date: Date) => {
      now = date;
    },
  };
}

function prompt(text: string, source: "human" | "injected" = "human"): HookInput {
  return { ...BASE, point: "UserPromptSubmit", prompt: text, source };
}

function toolFailure(): HookInput {
  return { ...BASE, point: "PostToolUseFailure", toolName: "Bash", toolInput: {}, toolUseId: "u", error: "x" };
}

function toolSuccess(): HookInput {
  return { ...BASE, point: "PostToolUse", toolName: "Read", toolInput: {}, toolUseId: "u", toolResult: "" };
}

function stop(): HookInput {
  return { ...BASE, point: "Stop" };
}

function contextOf(output: HookOutcome): string | undefined {
  return output.additionalContext;
}

describe("createPersonaRuntime", () => {
  it("시스템 append에 인격 소개가 들어 있다", () => {
    expect(setup().runtime.systemAppend).toContain("# 인격: 라피");
  });

  it("입력이 들어오면 상태 블록을 주입하고, 저장하고, 구독자에게 알린다", async () => {
    const { runtime, saved, call } = setup();
    const listener = vi.fn();
    runtime.subscribe(listener);
    const output = await call(prompt("안녕"));
    expect(contextOf(output)).toMatch(/^\[라피 상태\]/);
    expect(saved).toHaveLength(1);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(runtime.snapshot().state.lastSessionStartAt).toBe(START.toISOString());
  });

  it("사용자 행동 줄의 반응을 상태와 문구에 반영한다", async () => {
    const { runtime, call } = setup({ toneJudge: towardPersona });
    const output = await call(prompt("오늘 수고했어\n(츄르를 준다)"));
    expect(contextOf(output)).toContain("사용자 행동: 츄르를 준다 → stress −20, dopamine +25.");
    expect(runtime.snapshot().state.stress).toBeLessThan(-20);
  });

  it("판단기가 새로 판단한 반응을 기억한다", async () => {
    const judge: ReactionJudge = async ({ action }) => ({ action, stress: -10, dopamine: 10, note: "" });
    const { runtime, call } = setup({ judge });
    await call(prompt("(담요를 덮어준다)"));
    expect(runtime.snapshot().state.learnedReactions).toEqual([{ action: "담요를 덮어준다", stress: -10, dopamine: 10, note: "" }]);
  });

  it("다른 대상을 향한 욕(판단기 other)은 stress를 바꾸지 않는다", async () => {
    const toneJudge = vi.fn<ToneJudge>(async () => ({ insult: "other" }));
    const { runtime, call } = setup({ toneJudge });
    await call(prompt("제미나이 멍청해"));
    expect(toneJudge).toHaveBeenCalledTimes(1);
    expect(runtime.snapshot().state.stress).toBe(0);
    expect(runtime.snapshot().state.recentReasons.some((reason) => reason.text === "욕설")).toBe(false);
  });

  it("인격을 향한 욕(판단기 persona)은 insult로 반영한다", async () => {
    const { runtime, call } = setup({ toneJudge: async () => ({ insult: "persona" }) });
    await call(prompt("제미나이 멍청해"));
    expect(runtime.snapshot().state.stress).toBeGreaterThan(0);
    expect(runtime.snapshot().state.recentReasons.some((reason) => reason.text === "욕설")).toBe(true);
  });

  it("대상 판단기에 이번 입력을 기억하기 전의 최근 입력을 넘긴다", async () => {
    const toneJudge = vi.fn<ToneJudge>(async () => undefined);
    const { call } = setup({ toneJudge });
    await call(prompt("제미나이가 또 틀렸어"));
    await call(prompt("제미나이 멍청해"));
    expect(toneJudge).toHaveBeenCalledWith(expect.objectContaining({ recentPrompts: ["제미나이가 또 틀렸어"] }));
  });

  it("행동 판단기와 대상 판단기를 동시에 시작한다", async () => {
    let markActionStarted = (): void => undefined;
    let markToneStarted = (): void => undefined;
    const actionStarted = new Promise<void>((resolve) => {
      markActionStarted = resolve;
    });
    const toneStarted = new Promise<void>((resolve) => {
      markToneStarted = resolve;
    });
    // 서로 상대가 시작되기를 기다린다. 차례로 돌리면 먼저 시작한 쪽이 시간 제한(10초)까지 멈춰 테스트가 시간 초과로 실패한다.
    const judge: ReactionJudge = async ({ action }) => {
      markActionStarted();
      await toneStarted;
      return { action, stress: -10, dopamine: 10, note: "" };
    };
    const toneJudge: ToneJudge = async () => {
      markToneStarted();
      await actionStarted;
      return { insult: "persona" };
    };
    const { runtime, call } = setup({ judge, toneJudge });
    const output = await call(prompt("이 멍청한\n(담요를 덮어준다)"));
    expect(contextOf(output)).toContain("사용자 행동: 담요를 덮어준다");
    const kinds = runtime.snapshot().state.recentReasons.map((reason) => reason.text);
    expect(kinds).toContain("욕설");
  }, 3_000);

  it("칭찬·욕 키워드가 없는 입력은 대상 판단기를 부르지 않는다", async () => {
    const toneJudge = vi.fn<ToneJudge>(async () => ({ insult: "persona" }));
    const { call } = setup({ toneJudge });
    await call(prompt("빌드해 줘"));
    expect(toneJudge).not.toHaveBeenCalled();
  });

  it("기계 입력은 대상 판단기를 부르지 않는다", async () => {
    const toneJudge = vi.fn<ToneJudge>(async () => ({ insult: "persona" }));
    const { runtime, call } = setup({ toneJudge });
    await call(prompt("이 멍청한", "injected"));
    await call(prompt("<task-notification>\n이 멍청한 작업\n</task-notification>", "injected"));
    expect(toneJudge).not.toHaveBeenCalled();
    expect(runtime.snapshot().state.stress).toBe(0);
  });

  it("동시에 들어온 도구 실패 3개를 순서대로 모두 반영한다", async () => {
    const { runtime, call } = setup();
    await Promise.all([call(toolFailure()), call(toolFailure()), call(toolFailure())]);
    const { state } = runtime.snapshot();
    expect(state.failureStreak).toBe(3);
    expect(state.stress).toBeCloseTo(4 + 6 + 8);
  });

  it("도구 이벤트는 주입하지 않는다", async () => {
    const { call } = setup();
    expect(await call(toolSuccess())).toEqual({});
  });

  it("턴이 60초를 넘기면 Stop에서 응답 지연을 반영하고 다음 문구의 원인에 넣는다", async () => {
    const { call, advance } = setup();
    await call(prompt("빌드해 줘"));
    advance(61_000);
    await call(stop());
    const output = await call(prompt("다음"));
    expect(contextOf(output)).toContain("응답 지연");
  });

  it("사용자가 아닌 입력(작업 알림 등)은 수치를 바꾸지 않고 상태만 알려 준다", async () => {
    const { runtime, call } = setup();
    await call(prompt("이 멍청한", "injected"));
    expect(runtime.snapshot().state.stress).toBe(0);
  });

  it("injected 입력은 subagent 보고 형태여도 사용자 입력으로 치지 않는다", async () => {
    const { runtime, call } = setup();
    const handBack = '<agent-message from="a1">\n[Subagent hand-back] 보고\n  이 멍청한 코드\n</agent-message>';
    const output = await call(prompt(handBack, "injected"));
    expect(runtime.snapshot().state.stress).toBe(0);
    expect(runtime.snapshot().state.recentPrompts).toEqual([]);
    expect(contextOf(output)).not.toContain("사용자 행동");
  });

  it("저장이 실패하면 경고하고 대화는 계속한다", async () => {
    const { call, warnings } = setup({
      saveMood: async () => {
        throw new Error("disk full");
      },
    });
    expect(await call(prompt("안녕"))).toEqual({});
    expect(warnings).toEqual(["인격 처리 중 오류: disk full"]);
  });

  it("구독을 해제하면 더 알리지 않는다", async () => {
    const { runtime, call } = setup();
    const listener = vi.fn();
    const unsubscribe = runtime.subscribe(listener);
    unsubscribe();
    await call(prompt("안녕"));
    expect(listener).not.toHaveBeenCalled();
  });

  it("도구 이벤트도 흐른 시간만큼 먼저 감쇠한다", async () => {
    const { runtime, call, advance } = setup({ initialState: { ...initialMood(START), stress: 80 } });
    advance(30 * 60_000);
    await call(toolSuccess());
    expect(runtime.snapshot().state.stress).toBeCloseTo(39);
  });

  it("도구 성공은 최근 원인에 넣지 않는다", async () => {
    const { call } = setup();
    await call(prompt("시작"));
    await call(toolFailure());
    await call(toolSuccess());
    await call(toolSuccess());
    const output = await call(prompt("다음"));
    expect(contextOf(output)).toContain("최근 원인: 도구 실패.");
  });
});

describe("기억 연결", () => {
  const compactMemory: Experience = {
    id: "e1",
    summary: "compact 명령 만들 때 main이 바뀌어 있었다",
    feeling: "…다행이었어요.",
    importance: 2,
    at: START.toISOString(),
    sessionId: "old",
    moodReasons: ["테스트 통과"],
    moodDelta: { stress: 0, dopamine: 6 },
  };
  const related = "compact 명령 또 손봐야겠다";

  function fakeRecorder(overrides: Partial<MemoryRecorder> = {}): MemoryRecorder & {
    register: ReturnType<typeof vi.fn>;
    request: ReturnType<typeof vi.fn>;
  } {
    return {
      register: vi.fn(),
      request: vi.fn(async () => undefined),
      catchUp: vi.fn(async () => undefined),
      current: () => emptyMemoryFile(),
      ...overrides,
    } as MemoryRecorder & { register: ReturnType<typeof vi.fn>; request: ReturnType<typeof vi.fn> };
  }

  function withMemory(experiences: Experience[] = [compactMemory], recorder = fakeRecorder(), startup: StartupMemories = { memories: [] }) {
    const memory: PersonaMemoryDeps = { recorder, startup, experiences: () => experiences };
    return { ...setup({ memory }), recorder };
  }

  const preCompact = (): HookInput => ({ ...BASE, point: "PreCompact", trigger: "manual" });
  const sessionEnd = (): HookInput => ({ ...BASE, point: "SessionEnd", reason: "clear" });

  it("기억이 없으면 훅과 append가 지금과 같다", () => {
    const { runtime } = setup();
    expect(Object.keys(runtime.hookHandlers).sort()).toEqual(["PostToolUse", "PostToolUseFailure", "Stop", "UserPromptSubmit"]);
    expect(runtime.systemAppend).toBe(buildSystemAppend(PROFILE));
  });

  it("기억이 있으면 PreCompact·SessionEnd 훅과 시작 기억 append", () => {
    const startup = { memories: [compactMemory] };
    const { runtime } = withMemory([compactMemory], fakeRecorder(), startup);
    expect(runtime.hookHandlers.PreCompact).toBeDefined();
    expect(runtime.hookHandlers.SessionEnd).toBeDefined();
    expect(runtime.systemAppend).toBe(buildSystemAppend(PROFILE, startup));
  });

  it("처음 보는 세션을 한 번만 등록한다", async () => {
    const { call, recorder } = withMemory();
    await call(prompt("안녕"));
    await call(stop());
    expect(recorder.register).toHaveBeenCalledTimes(1);
    expect(recorder.register).toHaveBeenCalledWith("s", "/tmp");
  });

  it("사용자 턴 10번마다 기록을 요청하고, 입력 없는 Stop은 세지 않는다", async () => {
    const { call, recorder } = withMemory([]);
    await call(stop());
    for (let turn = 0; turn < 9; turn++) {
      await call(prompt(`작업 ${turn}`));
      await call(stop());
    }
    expect(recorder.request).not.toHaveBeenCalled();
    await call(prompt("열 번째"));
    await call(stop());
    expect(recorder.request).toHaveBeenCalledWith("s");
    expect(recorder.request).toHaveBeenCalledTimes(1);
  });

  it("PreCompact는 기록을 기다리되 20초가 지나면 끝난다", async () => {
    vi.useFakeTimers();
    try {
      const recorder = fakeRecorder({ request: vi.fn(() => new Promise<void>(() => undefined)) });
      const { call } = withMemory([], recorder);
      let finished = false;
      const done = call(preCompact()).then(() => {
        finished = true;
      });
      await vi.advanceTimersByTimeAsync(19_000);
      expect(finished).toBe(false);
      await vi.advanceTimersByTimeAsync(1_000);
      await done;
      expect(finished).toBe(true);
      expect(recorder.request).toHaveBeenCalledWith("s", { urgent: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it("SessionEnd는 기록을 요청하고 기다리지 않는다", async () => {
    const recorder = fakeRecorder({ request: vi.fn(() => new Promise<void>(() => undefined)) });
    const { call } = withMemory([], recorder);
    await call(sessionEnd());
    expect(recorder.request).toHaveBeenCalledWith("s");
  });

  it("기록이 끝나지 않아도 Stop 훅은 끝난다", async () => {
    const recorder = fakeRecorder({ request: vi.fn(() => new Promise<void>(() => undefined)) });
    const { call } = withMemory([], recorder);
    for (let turn = 0; turn < 10; turn++) {
      await call(prompt(`작업 ${turn}`));
      await call(stop());
    }
    expect(recorder.request).toHaveBeenCalledTimes(1);
  });

  it("관련 입력이면 기억이 떠오르고 기분이 움직인다", async () => {
    const { call, runtime } = withMemory();
    const context = contextOf(await call(prompt(related)));
    expect(context).toContain("떠오른 기억:");
    expect(context).toContain("compact 명령 만들 때 main이 바뀌어 있었다");
    expect(runtime.snapshot().state.recentReasons.at(-1)?.text).toMatch(/^기억: /);
    expect(runtime.snapshot().state.dopamine).toBeGreaterThan(0);
  });

  it("사용자 입력이 아니면 떠올리지 않는다", async () => {
    const { call } = withMemory();
    expect(contextOf(await call(prompt(related, "injected")))).not.toContain("떠오른 기억");
  });

  it("시작 기억에 든 것은 떠올리지 않는다", async () => {
    const { call } = withMemory([compactMemory], fakeRecorder(), { memories: [compactMemory] });
    expect(contextOf(await call(prompt(related)))).not.toContain("떠오른 기억");
  });

  it("같은 기억은 10턴 안에 다시 떠오르지 않고, 강하게 떠오름은 한 번만", async () => {
    const strongMemory = { ...compactMemory, importance: 3 as const };
    const { call } = withMemory([strongMemory]);
    expect(contextOf(await call(prompt(related)))).toContain("강하게 떠오름");
    expect(contextOf(await call(prompt(related)))).not.toContain("떠오른 기억");
    for (let turn = 0; turn < 8; turn++) {
      await call(prompt(`다른 얘기 ${turn}`));
    }
    const again = contextOf(await call(prompt(related)));
    expect(again).toContain("떠오른 기억:");
    expect(again).not.toContain("강하게 떠오름");
  });

  it("moodContext는 극단 진입과 부호 전환 표시점을 20개까지 쌓는다", async () => {
    const { call, runtime } = withMemory([]);
    await call(prompt("(츄르를 준다)"));
    for (let index = 0; index < 30; index++) {
      await call(toolFailure());
    }
    const { markers, reasons } = runtime.moodContext();
    expect(markers.length).toBeGreaterThan(0);
    expect(markers.length).toBeLessThanOrEqual(20);
    expect(markers.some((marker) => marker.text.startsWith("극단 진입"))).toBe(true);
    expect(reasons).toBe(runtime.snapshot().state.recentReasons);
  });
});

describe("컨디션 연결", () => {
  const MONDAY = new Date(2026, 11, 14, 10, 0);
  const COLD: RareEventSpec = {
    id: "cold",
    label: "감기",
    dailyChance: 0.1,
    overworkFactor: 0,
    durationDays: [3, 3],
    effect: { baseline: { stress: 10, dopamine: -10 } },
  };
  const WORKING_PROFILE: PersonaProfile = {
    ...PROFILE,
    workHours: { days: [1, 2, 3, 4, 5], start: "09:00", end: "18:00" },
  };

  function sheetOf(overrides: Partial<ConditionSheet> = {}): ConditionSheet {
    return {
      version: 1,
      persona: "rapi",
      createdAt: new Date(2026, 11, 1, 9, 0).toISOString(),
      daily: [],
      weekdays: {},
      seasons: [],
      holidays: {},
      cycles: [],
      rareEvents: [],
      ...overrides,
    };
  }

  function withCondition(
    condition: Partial<PersonaConditionDeps> = {},
    start: Date = MONDAY,
    overrides: Partial<PersonaRuntimeDeps> = {},
  ) {
    const savedStates: ConditionState[] = [];
    const deps: PersonaConditionDeps = {
      sheet: sheetOf(),
      initialState: initialConditionState(),
      saveState: async (state) => {
        savedStates.push(state);
      },
      extraHolidays: [],
      random: () => 0.99,
      ...condition,
    };
    return { ...setup({ condition: deps, ...overrides }, start), savedStates };
  }

  function testPassed(): HookInput {
    return { ...BASE, point: "PostToolUse", toolName: "Bash", toolInput: { command: "npm test" }, toolUseId: "u", toolResult: "" };
  }

  function firstLine(output: HookOutcome): string | undefined {
    return contextOf(output)?.split("\n")[0];
  }

  it("시트와 condition이 없으면 월요일 욕설 stress 증가에 1.2가 붙는다", async () => {
    const { runtime, call } = setup({ toneJudge: towardPersona }, MONDAY);
    await call(prompt("이 멍청한"));
    const reason = runtime.snapshot().state.recentReasons.find((item) => item.text === "욕설");
    expect(reason?.stress).toBeCloseTo(12);
  });

  it("같은 종류 이벤트는 30분 안에 반복될수록 덜 오르고, 31분 뒤에는 다시 그대로다", async () => {
    const { runtime, call, advance } = setup({}, MONDAY);
    const lastDopamine = () => runtime.snapshot().state.recentReasons.at(-1)?.dopamine ?? 0;
    const gains: number[] = [];
    for (let index = 0; index < 3; index++) {
      await call(testPassed());
      gains.push(lastDopamine());
    }
    expect(gains[0]).toBeGreaterThan(0);
    expect(gains[2]).toBeCloseTo(gains[0] * 0.5);
    advance(31 * 60_000);
    await call(testPassed());
    expect(lastDopamine()).toBeCloseTo(gains[0]);
  });

  it("도구 실패는 반복 체감 없이 연속 가산만 붙는다", async () => {
    const { runtime, call } = setup({}, MONDAY);
    for (let index = 0; index < 3; index++) {
      await call(toolFailure());
    }
    const stresses = runtime.snapshot().state.recentReasons.map((reason) => reason.stress);
    expect(stresses[0]).toBeCloseTo(4 * 1.2);
    expect(stresses[1]).toBeCloseTo(6 * 1.2);
    expect(stresses[2]).toBeCloseTo(8 * 1.2);
  });

  it("욕설과 같은 요청 반복은 30분 안에 반복돼도 그대로 오른다", async () => {
    const { runtime, call } = setup({ toneJudge: towardPersona }, MONDAY);
    for (let index = 0; index < 3; index++) {
      await call(prompt("이 멍청한"));
    }
    const reasons = runtime.snapshot().state.recentReasons;
    const stressesOf = (text: string) => reasons.filter((reason) => reason.text === text).map((reason) => reason.stress);
    expect(stressesOf("욕설")).toHaveLength(3);
    for (const stress of stressesOf("욕설")) {
      expect(stress).toBeCloseTo(10 * 1.2);
    }
    expect(stressesOf("같은 요청 반복")).toHaveLength(2);
    for (const stress of stressesOf("같은 요청 반복")) {
      expect(stress).toBeCloseTo(5 * 1.2);
    }
  });

  it("시트 요일 기준점으로 감쇠한다", async () => {
    const sheet = sheetOf({ weekdays: { "1": { baseline: { stress: 20, dopamine: 0 } } } });
    const { runtime, call, advance } = withCondition({ sheet });
    advance(30 * 60_000);
    await call(prompt("작업 알림", "injected"));
    expect(runtime.snapshot().state.stress).toBeCloseTo(10);
  });

  it("하루 굴림에서 걸린 드문 사건을 상태 블록 첫 줄에 붙이고 저장한다", async () => {
    const { call, savedStates } = withCondition({ sheet: sheetOf({ rareEvents: [COLD] }), random: () => 0 });
    expect(firstLine(await call(prompt("안녕")))).toContain(" · 감기 1일째");
    expect(savedStates.at(-1)?.activeEvent).toEqual({ id: "cold", startOn: "2026-12-14", endOn: "2026-12-16" });
  });

  it("자정을 넘긴 도구 이벤트에서도 하루를 굴리고 다음 상태 블록은 새 날짜 기준이다", async () => {
    const { call, savedStates, setTime } = withCondition(
      { sheet: sheetOf({ rareEvents: [COLD] }), random: () => 0 },
      new Date(2026, 11, 14, 23, 50),
    );
    expect(firstLine(await call(prompt("야근 시작")))).toContain("감기 1일째");
    setTime(new Date(2026, 11, 15, 0, 10));
    await call(toolSuccess());
    expect(savedStates.at(-1)?.rolledOn).toBe("2026-12-15");
    setTime(new Date(2026, 11, 15, 0, 20));
    expect(firstLine(await call(prompt("계속")))).toContain("감기 2일째");
  });

  it("업무 시간 밖 사용자 입력만 세고, 기분이 바뀐 뒤 최대 stress를 남긴다", async () => {
    const { runtime, call, savedStates } = withCondition({}, new Date(2026, 11, 14, 20, 0), {
      profile: WORKING_PROFILE,
      toneJudge: towardPersona,
    });
    await call(prompt("이 멍청한"));
    const stress = runtime.snapshot().state.stress;
    await call(prompt("작업 알림", "injected"));
    const today = savedStates.at(-1)?.days.find((day) => day.date === "2026-12-14");
    expect(today?.afterHoursTurns).toBe(1);
    expect(stress).toBeGreaterThan(0);
    expect(today?.maxStress).toBeCloseTo(stress);
  });

  it("업무 시간이 없는 인격은 업무 시간 밖 입력을 세지 않는다", async () => {
    const { call, savedStates } = withCondition({}, new Date(2026, 11, 14, 20, 0));
    await call(prompt("안녕"));
    expect(savedStates.at(-1)?.days.find((day) => day.date === "2026-12-14")?.afterHoursTurns).toBe(0);
  });

  it("시트가 없으면 상태를 저장하지 않는다", async () => {
    const saveState = vi.fn(async () => undefined);
    const { call } = withCondition({ sheet: null, saveState });
    await call(prompt("이 멍청한"));
    await call(toolFailure());
    expect(saveState).not.toHaveBeenCalled();
  });

  it("컨디션 계산이 실패하면 한 번만 경고하고 그 턴은 시트 없이 계산한다", async () => {
    const sheet = sheetOf({ rareEvents: [COLD], weekdays: { "1": { stressGain: 2 } } });
    const { runtime, call, warnings } = withCondition(
      {
        sheet,
        random: () => {
          throw new Error("난수 고장");
        },
      },
      MONDAY,
      { toneJudge: towardPersona },
    );
    expect(firstLine(await call(prompt("이 멍청한")))).toMatch(/^\[라피 상태\]/);
    const reason = runtime.snapshot().state.recentReasons.find((item) => item.text === "욕설");
    expect(reason?.stress).toBeCloseTo(12);
    await call(prompt("다음"));
    expect(warnings).toEqual(["인격 컨디션 계산 오류: 난수 고장"]);
  });

  it("컨디션 상태 저장이 실패해도 상태 블록과 알림은 그대로이고 경고는 한 번만 낸다", async () => {
    const { runtime, call, warnings } = withCondition({
      saveState: async () => {
        throw new Error("disk full");
      },
    });
    const listener = vi.fn();
    runtime.subscribe(listener);
    expect(firstLine(await call(prompt("안녕")))).toMatch(/^\[라피 상태\]/);
    expect(firstLine(await call(prompt("다음")))).toMatch(/^\[라피 상태\]/);
    expect(listener).toHaveBeenCalledTimes(2);
    expect(warnings).toEqual(["인격 컨디션 상태 저장 오류: disk full"]);
  });

  it("굴림이 아니라 컨디션 계산 자체가 던져도 한 번만 경고하고 시트 없이 계산한다", async () => {
    const sheet = sheetOf({ weekdays: { "1": { stressGain: 2 } } });
    Object.defineProperty(sheet, "daily", {
      get() {
        throw new Error("계산 고장");
      },
    });
    const { runtime, call, warnings } = withCondition({ sheet }, MONDAY, { toneJudge: towardPersona });
    expect(firstLine(await call(prompt("이 멍청한")))).toMatch(/^\[라피 상태\]/);
    const reason = runtime.snapshot().state.recentReasons.find((item) => item.text === "욕설");
    expect(reason?.stress).toBeCloseTo(12);
    await call(prompt("다음"));
    expect(warnings).toEqual(["인격 컨디션 계산 오류: 계산 고장"]);
  });

  it("컨디션 상태 저장이 실패하면 다음 commit에서 상태가 바뀌지 않았어도 다시 저장한다", async () => {
    const savedStates: ConditionState[] = [];
    let failing = true;
    const { call } = withCondition({
      saveState: async (state) => {
        if (failing) {
          throw new Error("disk full");
        }
        savedStates.push(state);
      },
    });
    await call(prompt("안녕"));
    expect(savedStates).toHaveLength(0);
    failing = false;
    // 기계 입력은 컨디션 상태를 바꾸지 않으므로, 저장은 앞에서 실패한 상태를 다시 쓰는 것이다.
    await call(prompt("작업 알림", "injected"));
    expect(savedStates).toHaveLength(1);
    expect(savedStates[0]?.rolledOn).toBe("2026-12-14");
  });

  it("setConditionSheet 뒤 다음 입력부터 새 시트를 쓰고 상태를 비워 그날 다시 굴린다", async () => {
    const { runtime, call } = withCondition({ random: () => 0 });
    expect(firstLine(await call(prompt("안녕")))).not.toContain("감기");
    await runtime.setConditionSheet(sheetOf({ rareEvents: [COLD] }));
    expect(firstLine(await call(prompt("다음")))).toContain(" · 감기 1일째");
  });

  it("진행 중인 hook이 끝난 뒤에 시트를 바꾸고, 초기 상태를 저장한 뒤 새 시트로 굴린다", async () => {
    let release = (): void => undefined;
    let entered = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const judging = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const toneJudge: ToneJudge = async () => {
      entered();
      await gate;
      return { insult: "persona" };
    };
    const { runtime, call, savedStates } = withCondition({ random: () => 0 }, MONDAY, { toneJudge });
    const running = call(prompt("이 멍청한"));
    // hook이 판단기를 기다리는 동안 시트를 바꾼다.
    await judging;
    const replacing = runtime.setConditionSheet(sheetOf({ rareEvents: [COLD] }));
    release();
    expect(firstLine(await running)).not.toContain("감기");
    await replacing;
    // 앞의 hook은 옛 시트로 굴린 상태를 저장하고, 교체는 그 뒤에 초기 상태를 저장한다.
    expect(savedStates.map((state) => state.rolledOn)).toEqual(["2026-12-14", null]);
    expect(firstLine(await call(prompt("다음")))).toContain(" · 감기 1일째");
    expect(savedStates.at(-1)?.activeEvent).toEqual({ id: "cold", startOn: "2026-12-14", endOn: "2026-12-16" });
  });

  it("conditionReport는 진행 중인 hook이 끝난 뒤에 굴리고 저장한다", async () => {
    let release = (): void => undefined;
    let entered = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const judging = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const toneJudge: ToneJudge = async () => {
      entered();
      await gate;
      return { insult: "persona" };
    };
    const { runtime, call, savedStates, setTime } = withCondition({}, MONDAY, { toneJudge });
    const running = call(prompt("이 멍청한"));
    await judging;
    // 다음 날로 넘겨 보고가 굴림·저장을 하게 한다.
    setTime(new Date(2026, 11, 15, 10, 0));
    let reported = false;
    const reporting = runtime.conditionReport().then((text) => {
      reported = true;
      return text;
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(reported).toBe(false);
    release();
    await running;
    expect(await reporting).toMatch(/^오늘 컨디션\n/);
    expect(savedStates.map((state) => state.rolledOn)).toEqual(["2026-12-14", "2026-12-15"]);
  });

  it("컨디션 파일을 읽지 못해 꺼졌으면 conditionReport는 시트 없음 대신 그 이유를 낸다", async () => {
    const { runtime } = withCondition({ sheet: null, disabledReason: "권한 없음" });
    expect(await runtime.conditionReport()).toBe("컨디션 파일을 읽지 못해 이번 실행은 컨디션 없이 시작했어요: 권한 없음");
  });

  it("저장이 꺼진 동안은 상태를 저장하지 않고, setConditionSheet 뒤부터 저장하고 평소 보고를 낸다", async () => {
    const { runtime, call, savedStates } = withCondition({ disabledReason: "권한 없음" });
    await call(prompt("안녕"));
    expect(savedStates).toHaveLength(0);
    await runtime.setConditionSheet(sheetOf());
    await call(prompt("다음"));
    expect(savedStates.at(-1)?.rolledOn).toBe("2026-12-14");
    expect(await runtime.conditionReport()).toMatch(/^오늘 컨디션\n/);
  });

  it("conditionReport는 시트가 없으면 안내 문구, 있으면 오늘 컨디션을 낸다", async () => {
    expect(await setup().runtime.conditionReport()).toBe(NO_SHEET_MESSAGE);
    expect(await withCondition().runtime.conditionReport()).toMatch(/^오늘 컨디션\n/);
  });

  it("conditionReport는 첫 입력 전에도 하루를 굴려 새 사건을 보여 주고 상태를 저장한다", async () => {
    const { runtime, savedStates } = withCondition({ sheet: sheetOf({ rareEvents: [COLD] }), random: () => 0 });
    expect(await runtime.conditionReport()).toContain("감기 3일 중 1일째");
    expect(savedStates.at(-1)?.activeEvent).toEqual({ id: "cold", startOn: "2026-12-14", endOn: "2026-12-16" });
  });

  it("setConditionSheet 직후 conditionReport에 새 시트의 사건이 보인다", async () => {
    const { runtime, call } = withCondition({ random: () => 0 });
    await call(prompt("안녕"));
    await runtime.setConditionSheet(sheetOf({ rareEvents: [COLD] }));
    expect(await runtime.conditionReport()).toContain("감기 3일 중 1일째");
  });

  it("conditionReport는 계산이 실패하면 경고하고 시트 없음과 다른 실패 문구를 낸다", async () => {
    const sheet = sheetOf();
    Object.defineProperty(sheet, "daily", {
      get() {
        throw new Error("계산 고장");
      },
    });
    const { runtime, warnings } = withCondition({ sheet });
    expect(await runtime.conditionReport()).toBe("컨디션을 계산하지 못했어요: 계산 고장");
    expect(warnings).toEqual(["인격 컨디션 계산 오류: 계산 고장"]);
  });
});

describe("관계 연결", () => {
  /** START(수요일)는 요일 배율이 1이라 욕 stress는 10 × 민감도 배율이다. */
  const INSULT_STRESS = 10 * (SENSITIVITY_MULTIPLIERS[PROFILE.sensitivity.stress - 1] ?? 1);
  const MONDAY = new Date(2026, 11, 14, 10, 0);

  function snapshotOf(values: Partial<RelationshipSnapshot>, rules: RelationshipRules = DEFAULT_RELATIONSHIP_RULES) {
    return { ...emptyRelationshipFile(rules).snapshot, ...values };
  }

  function withRelationship(
    relationship: Partial<PersonaRelationshipDeps> = {},
    start: Date = START,
    overrides: Partial<PersonaRuntimeDeps> = {},
  ) {
    const togetherDays: string[] = [];
    const deps: PersonaRelationshipDeps = {
      snapshot: () => snapshotOf({}),
      addTogetherDay: async (date) => {
        togetherDays.push(date);
      },
      stageText: null,
      ...relationship,
    };
    return { ...setup({ relationship: deps, toneJudge: towardPersona, ...overrides }, start), togetherDays };
  }

  function stressOf(runtime: ReturnType<typeof setup>["runtime"], text: string): number[] {
    return runtime.snapshot().state.recentReasons.filter((reason) => reason.text === text).map((reason) => reason.stress);
  }

  it("신뢰 100이면 인격을 향한 욕 stress 증가에 0.7을 곱하고, 대상이 아닌 도구 실패는 그대로다", async () => {
    const { runtime, call } = withRelationship({ snapshot: () => snapshotOf({ trust: 100 }) });
    await call(prompt("이 멍청한"));
    await call(toolFailure());
    expect(stressOf(runtime, "욕설")[0]).toBeCloseTo(INSULT_STRESS * 0.7);
    expect(stressOf(runtime, "도구 실패")[0]).toBeCloseTo(4);
  });

  it("친밀도에 따라 인격을 향한 칭찬 dopamine 증가 배율(0 → 1, 100 → 1.3)이 달라진다", async () => {
    // 이벤트 변화량 dopamine 8에 배율을 곱하고, 칭찬의 stress −4가 커플링으로 dopamine +1.2를 더한다.
    const praiseDopamine = async (intimacy: number): Promise<number> => {
      const { runtime, call } = withRelationship({ snapshot: () => snapshotOf({ intimacy }) });
      await call(prompt("정말 잘했어요"));
      return runtime.snapshot().state.recentReasons.find((reason) => reason.text === "칭찬")?.dopamine ?? 0;
    };
    expect(await praiseDopamine(0)).toBeCloseTo(8 * 1 + 1.2);
    expect(await praiseDopamine(50)).toBeCloseTo(8 * 1.15 + 1.2);
    expect(await praiseDopamine(100)).toBeCloseTo(8 * 1.3 + 1.2);
  });

  it("컨디션 배율과 곱한 뒤 0.5~2로 자르고, 대상이 아니면 컨디션 배율만 쓴다", async () => {
    const rules: RelationshipRules = {
      ...DEFAULT_RELATIONSHIP_RULES,
      sensitivity: { ...DEFAULT_RELATIONSHIP_RULES.sensitivity, trustToStressGain: { at0: 1, at100: 2 } },
    };
    const sheet: ConditionSheet = {
      version: 1,
      persona: "rapi",
      createdAt: new Date(2026, 11, 1, 9, 0).toISOString(),
      daily: [],
      weekdays: { "1": { stressGain: 1.5 } },
      seasons: [],
      holidays: {},
      cycles: [],
      rareEvents: [],
    };
    const condition: PersonaConditionDeps = {
      sheet,
      initialState: initialConditionState(),
      saveState: async () => undefined,
      extraHolidays: [],
      random: () => 0.99,
    };
    const { runtime, call } = withRelationship({ snapshot: () => snapshotOf({ trust: 60 }, rules) }, MONDAY, {
      condition,
    });
    await call(prompt("이 멍청한"));
    await call(toolFailure());
    expect(stressOf(runtime, "욕설")[0]).toBeCloseTo(INSULT_STRESS * 2);
    expect(stressOf(runtime, "도구 실패")[0]).toBeCloseTo(4 * 1.5);
  });

  it("스냅샷이 중간에 바뀌면 다음 이벤트부터 새 값을 쓴다", async () => {
    let current = snapshotOf({ trust: 0 });
    const { runtime, call } = withRelationship({ snapshot: () => current });
    await call(prompt("이 멍청한"));
    current = snapshotOf({ trust: 100 });
    await call(prompt("이 바보야"));
    const insults = stressOf(runtime, "욕설");
    expect(insults[0]).toBeCloseTo(INSULT_STRESS);
    expect(insults[1]).toBeCloseTo(INSULT_STRESS * 0.7);
  });

  it("첫 사용자 입력에 오늘을 함께한 날로 한 번 알리고, 같은 날 다음 입력에는 알리지 않는다", async () => {
    const { call, togetherDays } = withRelationship({}, MONDAY);
    await call(prompt("안녕"));
    await call(prompt("다음"));
    expect(togetherDays).toEqual(["2026-12-14"]);
  });

  it("기계 입력은 함께한 날로 치지 않고, 이어진 사용자 입력에서 알린다", async () => {
    const { call, togetherDays } = withRelationship({}, MONDAY);
    await call(prompt("작업 끝", "injected"));
    await call(prompt("<task-notification>\n작업 끝\n</task-notification>", "injected"));
    expect(togetherDays).toEqual([]);
    await call(prompt("안녕"));
    expect(togetherDays).toEqual(["2026-12-14"]);
  });

  it("자정을 넘긴 사용자 입력은 새 날짜로 알린다", async () => {
    const { call, togetherDays, setTime } = withRelationship({}, new Date(2026, 11, 14, 23, 59));
    await call(prompt("안녕"));
    setTime(new Date(2026, 11, 15, 0, 1));
    await call(prompt("다음"));
    expect(togetherDays).toEqual(["2026-12-14", "2026-12-15"]);
  });

  it("함께한 날 저장이 끝나지 않아도 UserPromptSubmit 훅은 끝난다", async () => {
    const { call } = withRelationship({ addTogetherDay: () => new Promise<void>(() => undefined) });
    expect(contextOf(await call(prompt("안녕")))).toMatch(/^\[라피 상태\]/);
  });

  it("함께한 날 저장이 reject해도 한 번만 경고하고 턴은 그대로다", async () => {
    const rejectedDays: string[] = [];
    const { call, warnings, setTime } = withRelationship(
      {
        addTogetherDay: (date) => {
          rejectedDays.push(date);
          return Promise.reject(new Error("저장 고장"));
        },
      },
      new Date(2026, 11, 14, 23, 59),
    );
    expect(contextOf(await call(prompt("안녕")))).toMatch(/^\[라피 상태\]/);
    // 다음 날로 넘겨 저장(과 reject)이 실제로 두 번 일어나게 한다.
    setTime(new Date(2026, 11, 15, 0, 1));
    expect(contextOf(await call(prompt("다음")))).toMatch(/^\[라피 상태\]/);
    await new Promise((resolve) => setImmediate(resolve));
    expect(rejectedDays).toEqual(["2026-12-14", "2026-12-15"]);
    expect(warnings).toEqual(["인격 관계 처리 오류: 저장 고장"]);
  });

  it("스냅샷 읽기가 던지면 한 번만 경고하고, 턴은 그대로이며 그 이벤트는 컨디션 배율만 쓴다", async () => {
    const { runtime, call, warnings } = withRelationship({
      snapshot: () => {
        throw new Error("스냅샷 고장");
      },
    });
    expect(contextOf(await call(prompt("이 멍청한")))).toMatch(/^\[라피 상태\]/);
    await call(prompt("이 바보야"));
    expect(stressOf(runtime, "욕설")).toEqual([
      expect.closeTo(INSULT_STRESS),
      expect.closeTo(INSULT_STRESS),
    ]);
    expect(warnings).toEqual(["인격 관계 처리 오류: 스냅샷 고장"]);
  });

  it("단계 서술이 있으면 시스템 append에 지금의 관계 단락이 들어가고, 없으면 그대로다", () => {
    const text = "이제 선배가 바쁠 때 말을 줄여 줄 줄 안다.";
    expect(withRelationship({ stageText: text }).runtime.systemAppend).toContain(`## 지금의 관계\n${text}`);
    expect(withRelationship().runtime.systemAppend).toBe(setup().runtime.systemAppend);
  });

  it("growth 맥락을 넘기면 시스템 append에 마음에 담아 둔 변화 단락이 들어간다", () => {
    const growth = { note: "메모", changes: [], evidence: [], conflicts: [] };
    expect(setup({ growth }).runtime.systemAppend).toBe(buildSystemAppend(PROFILE, undefined, null, growth));
    expect(setup({ growth }).runtime.systemAppend).toContain("## 마음에 담아 둔 변화");
    expect(setup({ growth: null }).runtime.systemAppend).toBe(setup().runtime.systemAppend);
  });
});

describe("PersonaRuntime.hookHandlers 시간 제한", () => {
  it("PreCompact 처리기는 기록 대기 20초에 여유 5초를 더한 25000ms다", () => {
    const recorder = { register: vi.fn(), request: vi.fn(async () => undefined) } as unknown as MemoryRecorder;
    const memory: PersonaMemoryDeps = { recorder, startup: { memories: [] }, experiences: () => [] };
    const { runtime } = setup({ memory });
    expect(runtime.hookHandlers.PreCompact?.timeoutMs).toBe(25_000);
    expect(runtime.hookHandlers.SessionEnd?.timeoutMs).toBe(25_000);
  });
});

describe("PersonaRuntime.hooks (SDK 어댑터)", () => {
  const sdkPrompt = (text: string, source?: "user" | "sdk" | "system"): SdkHookInput => ({
    ...SDK_BASE,
    hook_event_name: "UserPromptSubmit",
    prompt: text,
    ...(source === undefined ? {} : { source }),
  });

  it("처리기와 같은 결과를 hookSpecificOutput으로 돌려준다", async () => {
    const { callSdk } = setup();
    const output = await callSdk(sdkPrompt("안녕"));
    expect(output).toMatchObject({ hookSpecificOutput: { hookEventName: "UserPromptSubmit" } });
  });

  it("source가 system이거나 subagent 보고·작업 알림이면 사용자 입력으로 치지 않는다", async () => {
    const { runtime, callSdk } = setup();
    await callSdk(sdkPrompt("이 멍청한", "system"));
    await callSdk(sdkPrompt('<agent-message from="a1">\n보고 이 멍청한\n</agent-message>', "sdk"));
    await callSdk(sdkPrompt("<task-notification>\n이 멍청한\n</task-notification>"));
    expect(runtime.snapshot().state.recentPrompts).toEqual([]);
  });

  it("사용자 중단으로 끝난 도구 실패는 반영하지 않는다", async () => {
    const { runtime, callSdk } = setup();
    await callSdk({ ...SDK_BASE, hook_event_name: "PostToolUseFailure", tool_name: "Bash", tool_input: {}, tool_use_id: "u", error: "x", is_interrupt: true });
    expect(runtime.snapshot().state.failureStreak).toBe(0);
    await callSdk({ ...SDK_BASE, hook_event_name: "PostToolUseFailure", tool_name: "Bash", tool_input: {}, tool_use_id: "u", error: "x" });
    expect(runtime.snapshot().state.failureStreak).toBe(1);
  });

  it("기억이 있으면 PreCompact 제한 시간은 25초다", () => {
    const recorder = { register: vi.fn(), request: vi.fn(async () => undefined) } as unknown as MemoryRecorder;
    const { runtime } = setup({ memory: { recorder, startup: { memories: [] }, experiences: () => [] } });
    expect(runtime.hooks.PreCompact?.[0]?.timeout).toBe(25);
  });
});
