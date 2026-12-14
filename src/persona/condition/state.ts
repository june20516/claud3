import { isRecord } from "../guards.js";
import {
  OVERWORK_AFTER_HOURS_TURNS,
  OVERWORK_STRESS,
  OVERWORK_WINDOW_DAYS,
  RARE_EVENT_COOLDOWN_DAYS,
} from "../tuning.js";
import { addDays, daysBetween, isDateKey } from "./dates.js";
import type { ConditionSheet } from "./sheet.js";

/** 하루 요약. 무리한 날 판정에 쓴다. */
export interface DaySummary {
  date: string;
  afterHoursTurns: number;
  maxStress: number;
}

/** 진행 중인 드문 사건. endOn 포함. */
export interface ActiveEvent {
  id: string;
  startOn: string;
  endOn: string;
}

export interface ConditionState {
  version: 1;
  /** 마지막 하루 굴림 날짜. */
  rolledOn: string | null;
  activeEvent: ActiveEvent | null;
  lastEventEndOn: string | null;
  days: DaySummary[];
}

export function initialConditionState(): ConditionState {
  return { version: 1, rolledOn: null, activeEvent: null, lastEventEndOn: null, days: [] };
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isCount(value: unknown): value is number {
  return isFiniteNumber(value) && Number.isInteger(value) && value >= 0;
}

function isDate(value: unknown): value is string {
  return isString(value) && isDateKey(value);
}

function parseActiveEvent(value: unknown): ActiveEvent | null | undefined {
  if (value === null) return null;
  if (!isRecord(value)) return undefined;
  const { id, startOn, endOn } = value;
  if (!isString(id) || id === "" || !isDate(startOn) || !isDate(endOn) || startOn > endOn) return undefined;
  return { id, startOn, endOn };
}

function parseDays(value: unknown): DaySummary[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const days: DaySummary[] = [];
  for (const item of value) {
    if (!isRecord(item)) return undefined;
    const { date, afterHoursTurns, maxStress } = item;
    if (!isDate(date) || !isCount(afterHoursTurns) || !isFiniteNumber(maxStress)) return undefined;
    days.push({ date, afterHoursTurns, maxStress });
  }
  return days;
}

/** 파일에서 읽은 값을 검증한다. 형식이 맞지 않으면 undefined. */
export function parseConditionState(value: unknown): ConditionState | undefined {
  if (!isRecord(value) || value.version !== 1) return undefined;
  const { rolledOn, lastEventEndOn } = value;
  if (rolledOn !== null && !isDate(rolledOn)) return undefined;
  if (lastEventEndOn !== null && !isDate(lastEventEndOn)) return undefined;
  const activeEvent = parseActiveEvent(value.activeEvent);
  const days = parseDays(value.days);
  if (activeEvent === undefined || days === undefined) return undefined;
  return { version: 1, rolledOn, activeEvent, lastEventEndOn, days };
}

export function isOverworkDay(day: DaySummary): boolean {
  return day.afterHoursTurns >= OVERWORK_AFTER_HOURS_TURNS || day.maxStress >= OVERWORK_STRESS;
}

/** 오늘을 뺀 최근 며칠 중 무리한 날의 비율(0~1). */
export function overworkScore(state: ConditionState, today: string): number {
  const overworked = state.days.filter((day) => {
    const age = daysBetween(day.date, today);
    return age >= 1 && age <= OVERWORK_WINDOW_DAYS && isOverworkDay(day);
  });
  return overworked.length / OVERWORK_WINDOW_DAYS;
}

/** 쿨다운이 지나 새 사건을 굴릴 수 있는지. 마지막 사건 종료 +7일까지는 쉬고 +8일째부터 굴린다. */
function cooledDown(state: ConditionState, today: string): boolean {
  if (state.lastEventEndOn === null) return true;
  return daysBetween(state.lastEventEndOn, today) > RARE_EVENT_COOLDOWN_DAYS;
}

function rollEvent(
  sheet: ConditionSheet,
  state: ConditionState,
  today: string,
  random: () => number,
): ActiveEvent | null {
  const score = overworkScore(state, today);
  for (const spec of sheet.rareEvents) {
    const chance = Math.min(1, spec.dailyChance * (1 + spec.overworkFactor * score));
    if (random() >= chance) continue;
    const [min, max] = spec.durationDays;
    const duration = min + Math.floor(random() * (max - min + 1));
    return { id: spec.id, startOn: today, endOn: addDays(today, duration - 1) };
  }
  return null;
}

/** 하루 한 번 드문 사건을 굴린다. 굴릴 날이 아니면 같은 객체를 돌려준다. 밀린 날은 소급하지 않는다. */
export function rollDay(
  sheet: ConditionSheet,
  state: ConditionState,
  today: string,
  random: () => number,
): ConditionState {
  // 같은 날이거나 시계가 거꾸로 간 경우(rolledOn이 오늘보다 뒤)는 건드리지 않는다.
  if (state.rolledOn !== null && state.rolledOn >= today) return state;

  let activeEvent = state.activeEvent;
  let lastEventEndOn = state.lastEventEndOn;
  if (activeEvent !== null) {
    if (activeEvent.endOn < today) {
      lastEventEndOn = activeEvent.endOn;
      activeEvent = null;
    } else if (!sheet.rareEvents.some((spec) => spec.id === activeEvent?.id)) {
      activeEvent = null;
    }
  }

  const base: ConditionState = { ...state, activeEvent, lastEventEndOn, rolledOn: today };
  if (activeEvent !== null || !cooledDown(base, today)) return base;
  return { ...base, activeEvent: rollEvent(sheet, base, today, random) };
}

/** 오늘 기준 0~8일(창 + 1일) 밖의 요약을 버린다. 오늘보다 뒤 날짜는 시계가 거꾸로 간 흔적이라 버린다. */
function prune(days: DaySummary[], today: string): DaySummary[] {
  return days.filter((day) => {
    const age = daysBetween(day.date, today);
    return age >= 0 && age <= OVERWORK_WINDOW_DAYS + 1;
  });
}

function updateToday(
  state: ConditionState,
  today: string,
  update: (day: DaySummary) => DaySummary,
): ConditionState {
  const current = state.days.find((day) => day.date === today) ?? {
    date: today,
    afterHoursTurns: 0,
    maxStress: 0,
  };
  const others = state.days.filter((day) => day.date !== today);
  return { ...state, days: prune([...others, update(current)], today) };
}

/** 사용자 입력 한 번을 오늘 요약에 반영한다. */
export function recordUserTurn(state: ConditionState, today: string, afterHours: boolean): ConditionState {
  // 오늘 요약이 이미 있고 늘릴 것이 없으면 바뀔 것이 없다.
  if (!afterHours && state.days.some((day) => day.date === today)) return state;
  return updateToday(state, today, (day) => ({
    ...day,
    afterHoursTurns: day.afterHoursTurns + (afterHours ? 1 : 0),
  }));
}

/** 오늘 stress 최댓값을 갱신한다. 더 크지 않으면 같은 객체를 돌려준다. */
export function recordStress(state: ConditionState, today: string, stress: number): ConditionState {
  const existing = state.days.find((day) => day.date === today);
  if (existing && existing.maxStress >= stress) return state;
  return updateToday(state, today, (day) => ({ ...day, maxStress: Math.max(day.maxStress, stress) }));
}
