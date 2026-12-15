import type {
  HookCallback,
  HookCallbackMatcher,
  HookEvent,
  HookInput as SdkHookInput,
  HookJSONOutput,
} from "@anthropic-ai/claude-agent-sdk";
import type { HookHandlers, HookInput, HookOutcome } from "../harness/hooks.js";
import { computeCondition, noCondition } from "./condition/compute.js";
import type { Condition } from "./condition/compute.js";
import { localDateKey } from "./condition/dates.js";
import { conditionDisabledMessage, conditionFailedMessage, formatConditionReport } from "./condition/report.js";
import type { ConditionSheet } from "./condition/sheet.js";
import { initialConditionState, recordStress, recordUserTurn, rollDay } from "./condition/state.js";
import type { ConditionState } from "./condition/state.js";
import { isRecord } from "./guards.js";
import { extractActionLines, resolveReactions, resolveTone } from "./actions.js";
import type { ReactionJudge, ToneJudge } from "./actions.js";
import {
  advanceExtremeTurns,
  applyEvent,
  DAMPED_EVENT_KINDS,
  decay,
  isWorkTime,
  readMood,
  rememberPrompt,
  signFlips,
} from "./mood.js";
import type { MoodEvent, MoodEventKind, MoodReading, MoodReason, MoodState } from "./mood.js";
import { recallEvent, recallMemories } from "./memory/experience.js";
import type { Experience, MoodMarker, StartupMemories } from "./memory/experience.js";
import type { MemoryRecorder } from "./memory/recorder.js";
import type { PersonaProfile } from "./profile.js";
import type { GrowthPromptContext } from "./growth/context.js";
import { buildSystemAppend, buildTurnContext, DIRECTION_LABELS } from "./prompt.js";
import type { TurnReport } from "./prompt.js";
import { combineGains, relationshipGains } from "./relationship/compute.js";
import type { GainPair } from "./relationship/compute.js";
import type { RelationshipSnapshot } from "./relationship/ledger.js";
import { signalEvents } from "./signals.js";
import type { SignalSources } from "./signals.js";
import { MOOD_MARKERS, PRECOMPACT_WAIT_MS, RECORD_EVERY_TURNS, REPEAT_WINDOW_MS } from "./tuning.js";
import { isInjectedPrompt, normalizePrompt, promptEvents, toolEvents, turnDurationEvents } from "./turnEvents.js";

/** 반응 판단(최대 2번 × 10초, 대상 판단은 동시에 최대 10초)과 sysctl을 기다릴 수 있도록 넉넉히 둔다. */
const HOOK_TIMEOUT_MS = 30_000;
/** PreCompact 대기 시간 위에 더하는 훅 시간 제한 여유. */
const HOOK_MARGIN_MS = 5_000;
/** 기록을 기다리는 PreCompact·SessionEnd 처리기의 시간 제한. */
const MEMORY_HOOK_TIMEOUT_MS = PRECOMPACT_WAIT_MS + HOOK_MARGIN_MS;
/** 사용자가 직접 보낸 입력의 source. 작업 알림 같은 기계 입력은 수치를 바꾸지 않는다(본문 검사는 isInjectedPrompt). */
const USER_SOURCES = new Set([undefined, "user", "sdk"]);

export interface PersonaSnapshot {
  profile: PersonaProfile;
  state: MoodState;
  reading: MoodReading;
}

export interface PersonaMemoryDeps {
  recorder: MemoryRecorder;
  startup: StartupMemories;
  /** 회상 대상. 세션 중 새로 기록된 경험도 들어 있다. */
  experiences: () => readonly Experience[];
}

export interface PersonaConditionDeps {
  sheet: ConditionSheet | null;
  initialState: ConditionState;
  saveState: (state: ConditionState) => Promise<void>;
  /** config.json의 개인 휴가 날짜. */
  extraHolidays: readonly string[];
  random: () => number;
  /**
   * 시작할 때 컨디션 파일을 읽지 못해 컨디션 없이 열었으면 그 이유. 이 값이 있는 동안 상태를 저장하지 않고,
   * `/condition`은 시트 없음 대신 이 이유를 알린다. setConditionSheet가 지우고 저장을 켠다.
   */
  disabledReason?: string;
}

/** 컨디션 없이 여는 기본값. 시트가 없으면 상태를 저장하지 않는다. */
const NO_CONDITION_DEPS: PersonaConditionDeps = {
  sheet: null,
  initialState: initialConditionState(),
  saveState: async () => undefined,
  extraHolidays: [],
  random: Math.random,
};

export interface PersonaRelationshipDeps {
  /** 지금의 관계 스냅샷. 세션 중 갱신되면 다음 이벤트부터 새 값을 쓴다. */
  snapshot: () => RelationshipSnapshot;
  /** 함께한 날(로컬 YYYY-MM-DD)을 원장에 넣는다. reject하지 않는다. */
  addTogetherDay: (date: string) => Promise<void>;
  /** 시스템 append의 "## 지금의 관계" 서술. 세션 시작 때 정한다. */
  stageText: string | null;
}

export interface PersonaRuntimeDeps {
  profile: PersonaProfile;
  initialState: MoodState;
  saveMood: (state: MoodState) => Promise<void>;
  signalSources: (now: Date) => SignalSources;
  judge: ReactionJudge;
  /** 칭찬·욕 키워드가 나온 입력에서 인격을 향한 말인지 판단한다. */
  toneJudge: ToneJudge;
  clock: () => Date;
  onWarning: (message: string) => void;
  /** 없으면 기억 기능을 쓰지 않는다(훅·append가 지금과 같다). */
  memory?: PersonaMemoryDeps;
  /** 없으면 시트 없는 컨디션(요일 stress 배율만)으로 동작한다. */
  condition?: PersonaConditionDeps;
  /** 없으면 관계 배율 1, 함께한 날 없음, 관계 서술 없음. */
  relationship?: PersonaRelationshipDeps;
  /** 대기 초안·원본 충돌 맥락. 없거나 null이면 시스템 append에 단락이 없다. */
  growth?: GrowthPromptContext | null;
}

export interface PersonaRuntime {
  readonly systemAppend: string;
  /** 하네스 훅 처리기. 하네스 세션의 `hookHandlers`로 넘긴다. */
  readonly hookHandlers: HookHandlers;
  /** 옛 화면 경로용 SDK hooks. `hookHandlers`를 감싼 변환이다(T14에서 지운다). */
  readonly hooks: Partial<Record<HookEvent, HookCallbackMatcher[]>>;
  snapshot(): PersonaSnapshot;
  subscribe(listener: (snapshot: PersonaSnapshot) => void): () => void;
  /** 기록기가 구간 시간대의 기분을 요약할 때 쓴다. */
  moodContext(): { reasons: readonly MoodReason[]; markers: readonly MoodMarker[] };
  /**
   * 진행 중인 hook 뒤에(직렬화) 시트를 바꾸고 컨디션 상태를 비워 저장한다.
   * 시트를 만든 쪽이 상태 파일을 먼저 지워도, 앞선 hook이 옛 상태를 다시 쓴 것을 초기 상태로 덮는다.
   */
  setConditionSheet(sheet: ConditionSheet): Promise<void>;
  /** `/condition` 출력. 지금 시각 기준으로 하루를 굴리고(직렬화), 바뀐 상태는 저장한다. */
  conditionReport(): Promise<string>;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** SDK 훅 입력을 하네스 훅 입력으로 바꾼다. 처리하지 않는 지점과 사용자 중단 실패는 undefined. */
function fromSdkInput(input: SdkHookInput): HookInput | undefined {
  const common = { sessionId: input.session_id, cwd: input.cwd };
  switch (input.hook_event_name) {
    case "UserPromptSubmit": {
      const isUser = USER_SOURCES.has(input.source) && !isInjectedPrompt(input.prompt);
      return { ...common, point: "UserPromptSubmit", prompt: input.prompt, source: isUser ? "human" : "injected" };
    }
    case "PostToolUse":
      return {
        ...common,
        point: "PostToolUse",
        toolName: input.tool_name,
        toolInput: isRecord(input.tool_input) ? input.tool_input : {},
        toolUseId: input.tool_use_id,
        toolResult: "",
      };
    case "PostToolUseFailure":
      return input.is_interrupt === true
        ? undefined
        : {
            ...common,
            point: "PostToolUseFailure",
            toolName: input.tool_name,
            toolInput: isRecord(input.tool_input) ? input.tool_input : {},
            toolUseId: input.tool_use_id,
            error: input.error,
          };
    case "Stop":
      return { ...common, point: "Stop" };
    case "PreCompact":
      return { ...common, point: "PreCompact", trigger: input.trigger };
    case "SessionEnd":
      return { ...common, point: "SessionEnd", reason: input.reason };
    default:
      return undefined;
  }
}

/** 하네스 처리기를 SDK hooks로 감싼다. 처리 로직은 처리기에만 있다. */
function toSdkHooks(handlers: HookHandlers): Partial<Record<HookEvent, HookCallbackMatcher[]>> {
  const hooks: Partial<Record<HookEvent, HookCallbackMatcher[]>> = {};
  for (const event of ["UserPromptSubmit", "PostToolUse", "PostToolUseFailure", "Stop", "PreCompact", "SessionEnd"] as const) {
    const handler = handlers[event];
    if (handler === undefined) continue;
    const callback: HookCallback = async (sdkInput, _toolUseId, options) => {
      const input = fromSdkInput(sdkInput);
      if (input === undefined) return {};
      const outcome = await handler.run(input, options.signal);
      return input.point === "UserPromptSubmit" && outcome.additionalContext !== undefined
        ? { hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: outcome.additionalContext } }
        : {};
    };
    hooks[event] = [{ hooks: [callback], timeout: (handler.timeoutMs ?? HOOK_TIMEOUT_MS) / 1000 }];
  }
  return hooks;
}

/**
 * 기분 상태를 들고 SDK hook을 처리한다. 모든 갱신은 한 줄로 세워(직렬화) 병렬 도구 hook이 서로 덮어쓰지 않게 한다.
 * hook 안의 예외는 경고만 하고 삼켜서, 인격 기능 때문에 대화가 멈추지 않게 한다.
 */
export function createPersonaRuntime(deps: PersonaRuntimeDeps): PersonaRuntime {
  const { profile } = deps;
  const listeners = new Set<(snapshot: PersonaSnapshot) => void>();
  let state = deps.initialState;
  let queue: Promise<unknown> = Promise.resolve();
  let sessionStarted = false;
  let turnStartedAt: number | undefined;
  /** 직전 상태 블록 이후 쌓인 변동 이유. */
  let pendingReasons: MoodReason[] = [];
  const { memory } = deps;
  /** 극단 진입·탈출, 부호 전환 시점. 기록기의 "강한 후보"가 된다. */
  let markers: MoodMarker[] = [];
  const registeredSessions = new Set<string>();
  const turnsSinceRecord = new Map<string, number>();
  const startupIds = new Set(memory?.startup.memories.map((item) => item.id) ?? []);
  const lastRecalledTurn = new Map<string, number>();
  let userTurn = 0;
  let strongRecallUsed = false;
  const conditionDeps = deps.condition ?? NO_CONDITION_DEPS;
  let sheet = conditionDeps.sheet;
  let conditionState = conditionDeps.initialState;
  /** 마지막으로 저장한 컨디션 상태. 참조가 다르면 바뀐 것이다. */
  let savedConditionState = conditionState;
  let conditionWarned = false;
  let conditionSaveWarned = false;
  /** 시작 때 컨디션 파일을 읽지 못한 이유. 있는 동안은 읽지 못한 파일을 덮어쓰지 않도록 저장하지 않는다. */
  let disabledReason = conditionDeps.disabledReason;
  /** 반복 체감용 종류별 최근 적용 시각(ms). 메모리에만 두고 재시작하면 비운다. */
  const appliedTimes = new Map<MoodEventKind, number[]>();
  const { relationship } = deps;
  /** 이번 실행에서 함께한 날로 알린 날짜. */
  const notedTogetherDays = new Set<string>();
  let relationshipWarned = false;

  const snapshot = (): PersonaSnapshot => ({ profile, state, reading: readMood(state.stress, state.dopamine) });

  function serialize<T>(task: () => Promise<T>): Promise<T> {
    const run = queue.then(task, task);
    queue = run.catch(() => undefined);
    return run;
  }

  function mark(before: MoodState, after: MoodState, now: Date): void {
    const at = now.toISOString();
    const was = readMood(before.stress, before.dopamine);
    const is = readMood(after.stress, after.dopamine);
    const added: MoodMarker[] = [];
    if (is.intensity === "extreme" && was.intensity !== "extreme" && is.direction !== null) {
      added.push({ at, text: `극단 진입: ${DIRECTION_LABELS[is.direction]}` });
    } else if (was.intensity === "extreme" && is.intensity !== "extreme") {
      added.push({ at, text: "극단 탈출" });
    }
    for (const flip of signFlips(before, after)) {
      added.push({ at, text: `${flip.axis} 부호 전환` });
    }
    if (added.length > 0) {
      markers = [...markers, ...added].slice(-MOOD_MARKERS);
    }
  }

  function warnCondition(error: unknown): void {
    if (!conditionWarned) {
      conditionWarned = true;
      deps.onWarning(`인격 컨디션 계산 오류: ${errorText(error)}`);
    }
  }

  /** 시트가 있으면 하루 굴림 후 컨디션을 계산한다. 굴림·계산 예외는 그대로 던진다. */
  function rollAndCompute(now: Date): Condition {
    if (sheet !== null) {
      conditionState = rollDay(sheet, conditionState, localDateKey(now), conditionDeps.random);
    }
    return computeCondition({ sheet, state: conditionState, now, extraHolidays: conditionDeps.extraHolidays });
  }

  /** hook용. 굴림·계산 예외는 경고(런타임당 한 번)하고 시트 없는 값을 쓴다. */
  function refreshCondition(now: Date): Condition {
    try {
      return rollAndCompute(now);
    } catch (error) {
      warnCondition(error);
      return noCondition(now);
    }
  }

  function warnRelationship(error: unknown): void {
    if (!relationshipWarned) {
      relationshipWarned = true;
      deps.onWarning(`인격 관계 처리 오류: ${errorText(error)}`);
    }
  }

  /** 관계 민감도 대상 이벤트면 컨디션 배율에 관계 배율을 곱한다. 스냅샷 예외는 경고하고 컨디션 배율만 쓴다. */
  function gainsFor(kind: MoodEventKind, condition: Condition): GainPair {
    const conditionGains = { stressGain: condition.stressGain, dopamineGain: condition.dopamineGain };
    if (relationship === undefined) {
      return conditionGains;
    }
    try {
      const current = relationship.snapshot();
      if (!current.rules.sensitivity.events.includes(kind)) {
        return conditionGains;
      }
      return combineGains(conditionGains, relationshipGains(current));
    } catch (error) {
      warnRelationship(error);
      return conditionGains;
    }
  }

  /** 사용자 입력이 들어온 날을 실행당 날짜별 한 번 알린다. 관계 저장이 기분 대기열을 막지 않도록 기다리지 않는다. */
  function noteTogetherDay(now: Date): void {
    const today = localDateKey(now);
    if (relationship === undefined || notedTogetherDays.has(today)) {
      return;
    }
    notedTogetherDays.add(today);
    try {
      void relationship.addTogetherDay(today).catch(warnRelationship);
    } catch (error) {
      warnRelationship(error);
    }
  }

  /** 기분이 바뀐 뒤 오늘 최대 stress를 남긴다. */
  function noteStress(now: Date): void {
    conditionState = recordStress(conditionState, localDateKey(now), state.stress);
  }

  /**
   * 같은 종류 이벤트가 최근 REPEAT_WINDOW_MS 안에 적용된 횟수를 돌려주고, 이번 적용 시각을 남긴다.
   * 체감 대상이 아니면 남기지 않고 0.
   */
  function takeRepeatCount(kind: MoodEventKind, now: Date): number {
    if (!DAMPED_EVENT_KINDS.has(kind)) {
      return 0;
    }
    const recent = (appliedTimes.get(kind) ?? []).filter((at) => now.getTime() - at < REPEAT_WINDOW_MS);
    appliedTimes.set(kind, [...recent, now.getTime()]);
    return recent.length;
  }

  function apply(events: MoodEvent[], now: Date, condition: Condition): void {
    for (const event of events) {
      const repeatCount = takeRepeatCount(event.kind, now);
      const next = applyEvent(state, event, profile, now, { ...gainsFor(event.kind, condition), repeatCount });
      mark(state, next, now);
      // 도구 성공은 너무 잦아 실제 원인을 밀어내므로 상태 블록의 원인에는 넣지 않는다.
      if (next.recentReasons !== state.recentReasons && event.kind !== "toolSuccess") {
        const added = next.recentReasons.at(-1);
        if (added !== undefined) {
          pendingReasons.push(added);
        }
      }
      state = next;
      noteStress(now);
    }
  }

  /** 감쇠는 그 시점 컨디션의 기준점을 향한다. */
  function decayTo(now: Date, condition: Condition): void {
    state = decay(state, now, condition.baseline);
    noteStress(now);
  }

  /** 시트가 있고 컨디션 상태가 바뀌었으면 저장한다. */
  async function saveCondition(): Promise<void> {
    if (sheet === null || disabledReason !== undefined || conditionState === savedConditionState) {
      return;
    }
    const saving = conditionState;
    // 컨디션 저장 실패는 기분 턴을 막지 않는다. 저장본을 갱신하지 않아 다음 commit에서 다시 저장한다.
    try {
      await conditionDeps.saveState(saving);
      savedConditionState = saving;
    } catch (error) {
      if (!conditionSaveWarned) {
        conditionSaveWarned = true;
        deps.onWarning(`인격 컨디션 상태 저장 오류: ${errorText(error)}`);
      }
    }
  }

  async function commit(): Promise<void> {
    await deps.saveMood(state);
    await saveCondition();
    const current = snapshot();
    for (const listener of listeners) {
      listener(current);
    }
  }

  async function onPrompt(prompt: string, isUserPrompt: boolean): Promise<HookOutcome> {
    const now = deps.clock();
    const isFirstPrompt = !sessionStarted;
    sessionStarted = true;
    turnStartedAt = now.getTime();

    const signals = isUserPrompt ? await signalEvents(state, profile, deps.signalSources(now), isFirstPrompt) : [];
    const condition = refreshCondition(now);
    decayTo(now, condition);
    if (isFirstPrompt) {
      state = { ...state, lastSessionStartAt: now.toISOString() };
    }
    const before = { stress: state.stress, dopamine: state.dopamine };
    let actions: { action: string; stress: number; dopamine: number }[] = [];
    let recalled: TurnReport["recalled"] = [];
    if (isUserPrompt) {
      // workHours가 없으면 isWorkTime이 false라, 업무 시간 밖으로 세지 않도록 따로 막는다.
      const afterHours = profile.workHours !== null && !isWorkTime(profile.workHours, now);
      conditionState = recordUserTurn(conditionState, localDateKey(now), afterHours);
      noteTogetherDay(now);
      apply(signals, now, condition);
      apply(promptEvents(prompt, state.recentPrompts), now, condition);
      const recentPrompts = state.recentPrompts;
      state = rememberPrompt(state, normalizePrompt(prompt));
      // 두 판단은 각각 Haiku를 기다리므로 동시에 돌려 hook 시간 제한 안에 끝낸다.
      const [toneEvents, resolved] = await Promise.all([
        resolveTone(prompt, recentPrompts, profile, deps.toneJudge),
        resolveReactions(extractActionLines(prompt), profile, state, deps.judge),
      ]);
      apply(toneEvents, now, condition);
      apply(resolved.events, now, condition);
      state = { ...state, learnedReactions: [...state.learnedReactions, ...resolved.learned] };
      actions = resolved.events.flatMap((event) => (event.kind === "userAction" ? [event] : []));
      recalled = recall(prompt, now, condition);
      state = advanceExtremeTurns(state);
    }
    await commit();

    const additionalContext = buildTurnContext(profile, {
      state,
      reading: readMood(state.stress, state.dopamine),
      reasons: pendingReasons,
      flips: signFlips(before, state),
      actions,
      recalled,
      notable: condition.notable,
      now,
    });
    pendingReasons = [];
    return { additionalContext };
  }

  /** 사용자 입력으로 떠오른 기억을 고르고 회상 이벤트를 적용한다. 강하게 떠오름은 런타임당 한 번. */
  function recall(prompt: string, now: Date, condition: Condition): TurnReport["recalled"] {
    if (memory === undefined) {
      return [];
    }
    userTurn++;
    const picked = recallMemories({
      prompt,
      experiences: memory.experiences(),
      excludeIds: startupIds,
      lastRecalledTurn,
      turn: userTurn,
    });
    return picked.map((experience) => {
      lastRecalledTurn.set(experience.id, userTurn);
      const event = recallEvent(experience);
      if (event !== undefined) {
        apply([event], now, condition);
      }
      const strong = experience.importance === 3 && !strongRecallUsed;
      strongRecallUsed ||= strong;
      return { experience, strong };
    });
  }

  async function onEvents(events: MoodEvent[]): Promise<HookOutcome> {
    const now = deps.clock();
    // 사용자 입력 없이 자정을 넘기는 긴 작업도 여기서 하루를 굴린다.
    const condition = refreshCondition(now);
    // 긴 턴 동안 흐른 시간도 감쇠에 넣는다.
    decayTo(now, condition);
    apply(events, now, condition);
    await commit();
    return {};
  }

  async function onStop(sessionId: string): Promise<HookOutcome> {
    if (turnStartedAt === undefined) {
      return {};
    }
    countTurn(sessionId);
    const durationMs = deps.clock().getTime() - turnStartedAt;
    turnStartedAt = undefined;
    return onEvents(turnDurationEvents(durationMs));
  }

  /** 사용자 턴을 세고 RECORD_EVERY_TURNS마다 기록을 요청한다. 기록은 기다리지 않는다. */
  function countTurn(sessionId: string): void {
    if (memory === undefined) {
      return;
    }
    const turns = (turnsSinceRecord.get(sessionId) ?? 0) + 1;
    if (turns >= RECORD_EVERY_TURNS) {
      turnsSinceRecord.set(sessionId, 0);
      void memory.recorder.request(sessionId);
      return;
    }
    turnsSinceRecord.set(sessionId, turns);
  }

  function register(input: HookInput): void {
    if (memory !== undefined && !registeredSessions.has(input.sessionId)) {
      registeredSessions.add(input.sessionId);
      memory.recorder.register(input.sessionId, input.cwd);
    }
  }

  /** 압축 후에는 원문을 읽을 수 없어 PreCompact는 기록을 PRECOMPACT_WAIT_MS까지 기다린다. SessionEnd는 기다리지 않는다. */
  async function onMemoryHook(input: HookInput): Promise<HookOutcome> {
    if (memory === undefined) {
      return {};
    }
    const sessionId = input.sessionId;
    turnsSinceRecord.set(sessionId, 0);
    const isPreCompact = input.point === "PreCompact";
    // 압축 직전에는 따라잡기 등 기다리던 기록보다 먼저 돌아야 압축 전 원문을 읽을 수 있다.
    const recording = isPreCompact
      ? memory.recorder.request(sessionId, { urgent: true })
      : memory.recorder.request(sessionId);
    if (isPreCompact) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, PRECOMPACT_WAIT_MS);
      });
      await Promise.race([recording, timeout]);
      clearTimeout(timer);
    }
    return {};
  }

  function handle(input: HookInput): Promise<HookOutcome> {
    switch (input.point) {
      case "UserPromptSubmit":
        return onPrompt(input.prompt, input.source === "human");
      case "PostToolUse":
      case "PostToolUseFailure":
        return onEvents(toolEvents(input));
      case "Stop":
        return onStop(input.sessionId);
      default:
        return Promise.resolve({});
    }
  }

  const warnOnError = (error: unknown): HookOutcome => {
    deps.onWarning(`인격 처리 중 오류: ${errorText(error)}`);
    return {};
  };
  const moodHandler = {
    timeoutMs: HOOK_TIMEOUT_MS,
    run: (input: HookInput) => {
      register(input);
      return serialize(() => handle(input)).catch(warnOnError);
    },
  };
  // 기록은 기분 갱신 대기열 밖에서 돈다. 기록이 느려도 대화와 기분 처리를 막지 않는다.
  const memoryHandler = {
    timeoutMs: MEMORY_HOOK_TIMEOUT_MS,
    run: (input: HookInput) => {
      register(input);
      return onMemoryHook(input).catch(warnOnError);
    },
  };
  const hookHandlers: HookHandlers = {
    UserPromptSubmit: moodHandler,
    PostToolUse: moodHandler,
    PostToolUseFailure: moodHandler,
    Stop: moodHandler,
    ...(memory === undefined ? {} : { PreCompact: memoryHandler, SessionEnd: memoryHandler }),
  };

  return {
    systemAppend: buildSystemAppend(profile, memory?.startup, relationship?.stageText ?? null, deps.growth),
    hookHandlers,
    hooks: toSdkHooks(hookHandlers),
    snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    moodContext: () => ({ reasons: state.recentReasons, markers }),
    setConditionSheet: (next) =>
      serialize(async () => {
        sheet = next;
        conditionState = initialConditionState();
        // 새 시트는 옛 상태 파일을 지운 뒤 들어오므로, 읽지 못했던 파일을 덮어쓸 걱정 없이 저장을 켠다.
        disabledReason = undefined;
        await saveCondition();
      }),
    conditionReport: () =>
      serialize(async () => {
        if (disabledReason !== undefined) {
          return conditionDisabledMessage(disabledReason);
        }
        const now = deps.clock();
        let report: string;
        try {
          const condition = rollAndCompute(now);
          report = formatConditionReport({ sheet, state: conditionState, condition, today: localDateKey(now) });
        } catch (error) {
          warnCondition(error);
          report = conditionFailedMessage(errorText(error));
        }
        await saveCondition();
        return report;
      }),
  };
}
