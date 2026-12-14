import { charCount, sliceChars } from "./text.js";
import type { Direction, PersonaProfile, WorkHours } from "./profile.js";
import {
  COUPLING,
  EVENT_DELTAS,
  FAILURE_EVENT_MAX,
  FAILURE_STREAK_BONUS,
  HALF_LIFE_MS,
  INTENSITY_THRESHOLDS,
  MOOD_MAX,
  RECENT_PROMPTS,
  RECENT_REASONS,
  REPEAT_DAMPING,
  SENSITIVITY_MULTIPLIERS,
  WORK_HOURS_CAP,
} from "./tuning.js";

export interface MoodReason {
  at: string;
  text: string;
  stress: number;
  dopamine: number;
}

/** 실행 중 판단한 사용자 행동 반응의 기억. action은 정규화한 행동 문장이다. */
export interface LearnedReaction {
  action: string;
  stress: number;
  dopamine: number;
  note: string;
}

export interface MoodState {
  version: 1;
  stress: number;
  dopamine: number;
  updatedAt: string;
  lastSessionStartAt: string | null;
  extremeTurns: number;
  failureStreak: number;
  recentPrompts: string[];
  recentReasons: MoodReason[];
  learnedReactions: LearnedReaction[];
}

export type MoodEventKind = keyof typeof EVENT_DELTAS | "userAction" | "recall";

/** 기본 변화량이 표에 없는 이벤트. 값을 이벤트가 직접 들고 온다. */
type CustomEventKind = "userAction" | "recall";

export type MoodEvent =
  | { kind: Exclude<MoodEventKind, CustomEventKind> }
  | { kind: "userAction"; action: string; stress: number; dopamine: number }
  /** 기억이 떠오름. stress·dopamine은 민감도 적용 전 기본 변화량이다. */
  | { kind: "recall"; summary: string; stress: number; dopamine: number };

export type Intensity = "calm" | "normal" | "strong" | "extreme";

export interface MoodReading {
  direction: Direction | null;
  intensity: Intensity;
}

export interface SignFlip {
  axis: "stress" | "dopamine";
  to: "positive" | "negative";
}

const RECALL_LABEL_CHARS = 20;

/** 변동 이유 문구. userAction은 행동 문장을 그대로, recall은 "기억: <요약 앞 20자>…"로 쓴다. */
export const EVENT_LABELS: Record<Exclude<MoodEventKind, CustomEventKind>, string> = {
  toolFailure: "도구 실패",
  toolSuccess: "도구 성공",
  testPassed: "테스트 통과",
  repeatedPrompt: "같은 요청 반복",
  slowTurn: "응답 지연",
  praise: "칭찬",
  insult: "욕설",
  afterHours: "퇴근 시간 이후",
  weekendStart: "주말 출근",
  memoryPressure: "메모리 부족",
  cpuBusy: "CPU 과부하",
  returnAfterBreak: "오랜만의 재회",
};

export function initialMood(now: Date): MoodState {
  return {
    version: 1,
    stress: 0,
    dopamine: 0,
    updatedAt: now.toISOString(),
    lastSessionStartAt: null,
    extremeTurns: 0,
    failureStreak: 0,
    recentPrompts: [],
    recentReasons: [],
    learnedReactions: [],
  };
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function isReason(value: unknown): value is MoodReason {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const { at, text, stress, dopamine } = value as Record<string, unknown>;
  return typeof at === "string" && typeof text === "string" && isFiniteNumber(stress) && isFiniteNumber(dopamine);
}

function isLearnedReaction(value: unknown): value is LearnedReaction {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const { action, stress, dopamine, note } = value as Record<string, unknown>;
  return typeof action === "string" && typeof note === "string" && isFiniteNumber(stress) && isFiniteNumber(dopamine);
}

/** 기분 파일 내용을 검사한다. 하나라도 형식이 틀리면 undefined. */
export function parseMoodState(value: unknown): MoodState | undefined {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  const valid =
    record.version === 1 &&
    isFiniteNumber(record.stress) &&
    isFiniteNumber(record.dopamine) &&
    typeof record.updatedAt === "string" &&
    !Number.isNaN(Date.parse(record.updatedAt)) &&
    (record.lastSessionStartAt === null || typeof record.lastSessionStartAt === "string") &&
    isFiniteNumber(record.extremeTurns) &&
    isFiniteNumber(record.failureStreak) &&
    isStringArray(record.recentPrompts) &&
    Array.isArray(record.recentReasons) &&
    record.recentReasons.every(isReason) &&
    Array.isArray(record.learnedReactions) &&
    record.learnedReactions.every(isLearnedReaction);
  return valid ? (record as unknown as MoodState) : undefined;
}

function minutesOfDay(time: string): number {
  const [hours = 0, minutes = 0] = time.split(":").map(Number);
  return hours * 60 + minutes;
}

/** 업무 요일이고 start 이상 end 미만이면 업무 시간이다. */
export function isWorkTime(workHours: WorkHours | null, now: Date): boolean {
  if (workHours === null || !workHours.days.includes(now.getDay())) {
    return false;
  }
  const current = now.getHours() * 60 + now.getMinutes();
  return current >= minutesOfDay(workHours.start) && current < minutesOfDay(workHours.end);
}

/** 감쇠가 향하는 기준점. 컨디션이 없으면 0이다. */
export interface MoodBaseline {
  stress: number;
  dopamine: number;
}

export const ZERO_BASELINE: MoodBaseline = { stress: 0, dopamine: 0 };

/** 이벤트 변화량에 곱하는 값. Gain은 증가분에만, repeatCount는 반복 체감에 쓴다. */
export interface EventModifiers {
  stressGain: number;
  dopamineGain: number;
  repeatCount: number;
}

export const NO_MODIFIERS: EventModifiers = { stressGain: 1, dopamineGain: 1, repeatCount: 0 };

/** 같은 종류가 이어질 때 반복 체감을 적용하는 이벤트. 실패·욕설·행동 반응 등은 뺀다. */
export const DAMPED_EVENT_KINDS: ReadonlySet<MoodEventKind> = new Set<MoodEventKind>([
  "toolSuccess",
  "testPassed",
  "praise",
  "slowTurn",
  "memoryPressure",
  "cpuBusy",
]);

/** 반복 횟수가 늘수록 변화량을 1 / (1 + 계수 × 횟수)배로 줄인다. */
export function repeatFactor(repeatCount: number): number {
  return 1 / (1 + REPEAT_DAMPING * repeatCount);
}

/** 축 하나를 반감기 halfLifeMs로 기준점을 향해 감쇠한다. */
function decayAxis(value: number, target: number, elapsedMs: number, halfLifeMs: number): number {
  return target + (value - target) * 0.5 ** (elapsedMs / halfLifeMs);
}

/** 마지막 갱신 이후 흐른 시간만큼 기준점으로 지수 감쇠한다. 시계가 거꾸로 가면 감쇠하지 않는다. */
export function decay(state: MoodState, now: Date, baseline: MoodBaseline = ZERO_BASELINE): MoodState {
  const elapsedMs = Math.max(0, now.getTime() - Date.parse(state.updatedAt));
  return {
    ...state,
    stress: decayAxis(state.stress, baseline.stress, elapsedMs, HALF_LIFE_MS.stress),
    dopamine: decayAxis(state.dopamine, baseline.dopamine, elapsedMs, HALF_LIFE_MS.dopamine),
    updatedAt: now.toISOString(),
  };
}

function sensitivityMultiplier(level: number): number {
  return SENSITIVITY_MULTIPLIERS[level - 1] ?? 1;
}

/** limit은 MOOD_MAX(100) 이하다. 업무 시간이면 WORK_HOURS_CAP. */
function clamp(value: number, limit: number): number {
  return Math.min(limit, Math.max(-limit, value));
}

/** 민감도·배율·반복 체감과 연속 실패 가산을 적용한 이벤트 자체의 변화량(커플링 전). */
function eventDelta(
  state: MoodState,
  event: MoodEvent,
  profile: PersonaProfile,
  modifiers: EventModifiers,
): { stress: number; dopamine: number } {
  if (event.kind === "userAction") {
    return { stress: event.stress, dopamine: event.dopamine };
  }
  const base = event.kind === "recall" ? { stress: event.stress, dopamine: event.dopamine } : EVENT_DELTAS[event.kind];
  const baseStress =
    event.kind === "toolFailure"
      ? Math.min(base.stress + FAILURE_STREAK_BONUS * state.failureStreak, FAILURE_EVENT_MAX)
      : base.stress;
  let stress = baseStress * sensitivityMultiplier(profile.sensitivity.stress);
  let dopamine = base.dopamine * sensitivityMultiplier(profile.sensitivity.dopamine);
  if (stress > 0) {
    stress *= modifiers.stressGain;
  }
  if (dopamine > 0) {
    dopamine *= modifiers.dopamineGain;
  }
  const damping = repeatFactor(modifiers.repeatCount);
  return { stress: stress * damping, dopamine: dopamine * damping };
}

function nextFailureStreak(state: MoodState, event: MoodEvent): number {
  if (event.kind === "toolFailure") {
    return state.failureStreak + 1;
  }
  if (event.kind === "toolSuccess" || event.kind === "testPassed") {
    return 0;
  }
  return state.failureStreak;
}

function reasonText(event: MoodEvent): string {
  if (event.kind === "userAction") {
    return event.action;
  }
  if (event.kind === "recall") {
    const summary =
      charCount(event.summary) > RECALL_LABEL_CHARS ? `${sliceChars(event.summary, RECALL_LABEL_CHARS)}…` : event.summary;
    return `기억: ${summary}`;
  }
  return EVENT_LABELS[event.kind];
}

/** spec 4.5·4.6 순서: 민감도 → 증가분 배율 → 반복 체감 → 커플링 → 범위·업무 시간 상한. */
export function applyEvent(
  state: MoodState,
  event: MoodEvent,
  profile: PersonaProfile,
  now: Date,
  modifiers: EventModifiers = NO_MODIFIERS,
): MoodState {
  const delta = eventDelta(state, event, profile, modifiers);
  const coupledDopamine = delta.dopamine - COUPLING * delta.stress;
  const limit = isWorkTime(profile.workHours, now) ? WORK_HOURS_CAP : MOOD_MAX;
  const stress = clamp(state.stress + delta.stress, limit);
  const dopamine = clamp(state.dopamine + coupledDopamine, limit);

  const appliedStress = stress - state.stress;
  const appliedDopamine = dopamine - state.dopamine;
  const reason: MoodReason = {
    at: now.toISOString(),
    text: reasonText(event),
    stress: appliedStress,
    dopamine: appliedDopamine,
  };
  const changed = appliedStress !== 0 || appliedDopamine !== 0 || event.kind === "userAction";
  return {
    ...state,
    stress,
    dopamine,
    updatedAt: now.toISOString(),
    failureStreak: nextFailureStreak(state, event),
    recentReasons: changed ? [...state.recentReasons, reason].slice(-RECENT_REASONS) : state.recentReasons,
  };
}

export function readMood(stress: number, dopamine: number): MoodReading {
  const magnitude = Math.max(Math.abs(stress), Math.abs(dopamine));
  if (magnitude < INTENSITY_THRESHOLDS.normal) {
    return { direction: null, intensity: "calm" };
  }
  const intensity: Intensity =
    magnitude < INTENSITY_THRESHOLDS.strong ? "normal" : magnitude < INTENSITY_THRESHOLDS.extreme ? "strong" : "extreme";
  const direction: Direction =
    stress >= 0 ? (dopamine >= 0 ? "hot" : "cold") : dopamine >= 0 ? "elated" : "sunken";
  return { direction, intensity };
}

type MoodValues = Pick<MoodState, "stress" | "dopamine">;

/** 0을 지나 부호가 바뀐 축. 0에서 출발하거나 0에 도착한 것은 전환이 아니다. */
export function signFlips(before: MoodValues, after: MoodValues): SignFlip[] {
  const flips: SignFlip[] = [];
  for (const axis of ["stress", "dopamine"] as const) {
    if (Math.sign(before[axis]) * Math.sign(after[axis]) < 0) {
      flips.push({ axis, to: after[axis] > 0 ? "positive" : "negative" });
    }
  }
  return flips;
}

export function advanceExtremeTurns(state: MoodState): MoodState {
  const isExtreme = readMood(state.stress, state.dopamine).intensity === "extreme";
  return { ...state, extremeTurns: isExtreme ? state.extremeTurns + 1 : 0 };
}

export function rememberPrompt(state: MoodState, normalizedPrompt: string): MoodState {
  return { ...state, recentPrompts: [...state.recentPrompts, normalizedPrompt].slice(-RECENT_PROMPTS) };
}
