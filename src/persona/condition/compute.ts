import { CONDITION_BASELINE_LIMIT, CONDITION_GAIN_RANGE, WEEKDAY_STRESS_MULTIPLIERS } from "../tuning.js";
import { daysBetween, localDateKey, weekdayOf } from "./dates.js";
import { holidayPhase } from "./holidays.js";
import type { ConditionEffect, ConditionSheet, RareEventSpec, WeekdayKey } from "./sheet.js";
import type { ConditionState } from "./state.js";

export interface Condition {
  baseline: { stress: number; dopamine: number };
  stressGain: number;
  dopamineGain: number;
  /** 드문 사건·연휴 문구. 평범한 날은 []. */
  notable: string[];
  /** `/condition` 표시용 출처. */
  sources: string[];
}

export interface ConditionInput {
  sheet: ConditionSheet | null;
  state: ConditionState;
  now: Date;
  extraHolidays: readonly string[];
}

const WEEKDAY_NAMES = ["일요일", "월요일", "화요일", "수요일", "목요일", "금요일", "토요일"] as const;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** 유한하지 않은 값(NaN·Infinity)은 효과에서 빼고, 유한한 값만 돌려준다. 없으면 `fallback`. */
function finiteOr(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) ? value : fallback;
}

function minutesOf(time: string): number {
  const [hour, minute] = time.split(":").map(Number);
  return hour * 60 + minute;
}

/** start 이상 end 미만. end < start면 자정을 넘긴다. */
function inWindow(minute: number, start: string, end: string): boolean {
  const from = minutesOf(start);
  const to = minutesOf(end);
  return from <= to ? minute >= from && minute < to : minute >= from || minute < to;
}

/** 시트가 없을 때의 컨디션. 요일 stress 배율만 지금 동작과 같게 둔다. */
export function noCondition(now: Date): Condition {
  return {
    baseline: { stress: 0, dopamine: 0 },
    stressGain: WEEKDAY_STRESS_MULTIPLIERS[weekdayOf(localDateKey(now))] ?? 1,
    dopamineGain: 1,
    notable: [],
    sources: [],
  };
}

/** 오늘 진행 중인 드문 사건. startOn <= today <= endOn이고 시트에 id가 있을 때만. */
export function activeRareEvent(
  sheet: ConditionSheet,
  state: ConditionState,
  today: string,
): { spec: RareEventSpec; startOn: string; endOn: string } | null {
  const active = state.activeEvent;
  if (!active || active.startOn > today || today > active.endOn) return null;
  const spec = sheet.rareEvents.find((candidate) => candidate.id === active.id);
  return spec ? { spec, startOn: active.startOn, endOn: active.endOn } : null;
}

/** 진행 중인 드문 사건의 `notable` 문구("<label> <n>일째"). */
export function rareEventNote(event: { spec: RareEventSpec; startOn: string }, today: string): string {
  return `${event.spec.label} ${daysBetween(event.startOn, today) + 1}일째`;
}

export function computeCondition(input: ConditionInput): Condition {
  const { sheet, state, now, extraHolidays } = input;
  if (!sheet) return noCondition(now);

  const today = localDateKey(now);
  const minute = now.getHours() * 60 + now.getMinutes();
  const weekday = weekdayOf(today);
  const effects: ConditionEffect[] = [];
  const sources: string[] = [];
  const notable: string[] = [];
  let cycleStress = 0;
  let cycleDopamine = 0;

  for (const window of sheet.daily) {
    if (!inWindow(minute, window.start, window.end)) continue;
    effects.push(window.effect);
    sources.push(`${window.start}~${window.end} 시간대`);
  }

  const weekdayEffect = sheet.weekdays[String(weekday) as WeekdayKey];
  if (weekdayEffect) {
    effects.push(weekdayEffect);
    sources.push(WEEKDAY_NAMES[weekday]);
  }

  const month = now.getMonth() + 1;
  for (const season of sheet.seasons) {
    if (!season.months.includes(month)) continue;
    effects.push(season.effect);
    sources.push(`${season.months.join("·")}월`);
  }

  const phase = holidayPhase(today, extraHolidays);
  const holidayEffect = phase ? sheet.holidays[phase.phase] : undefined;
  if (holidayEffect) effects.push(holidayEffect);

  const elapsedDays = daysBetween(localDateKey(new Date(sheet.createdAt)), today);
  for (const cycle of sheet.cycles) {
    const angle = (2 * Math.PI * elapsedDays) / cycle.periodDays;
    const stressPart = cycle.amplitude.stress * Math.sin(angle);
    const dopaminePart = cycle.amplitude.dopamine * Math.sin(angle);
    // 두 축 모두 유한하지 않으면 기준점에 반영되지 않으므로 출처에도 넣지 않는다.
    if (!Number.isFinite(stressPart) && !Number.isFinite(dopaminePart)) continue;
    cycleStress += finiteOr(stressPart, 0);
    cycleDopamine += finiteOr(dopaminePart, 0);
    sources.push(`주기 ${cycle.periodDays}일 ${Math.cos(angle) >= 0 ? "상승" : "하강"} 구간`);
  }

  const rareEvent = activeRareEvent(sheet, state, today);
  if (rareEvent) {
    effects.push(rareEvent.spec.effect);
    notable.push(rareEventNote(rareEvent, today));
  }

  if (phase) {
    const label = { eve: `내일부터 ${phase.name} 연휴`, day: `${phase.name} 연휴`, after: `${phase.name} 연휴 끝` };
    notable.push(label[phase.phase]);
  }

  let stress = cycleStress;
  let dopamine = cycleDopamine;
  let stressGain = 1;
  let dopamineGain = 1;
  for (const effect of effects) {
    stress += finiteOr(effect.baseline?.stress, 0);
    dopamine += finiteOr(effect.baseline?.dopamine, 0);
    stressGain *= finiteOr(effect.stressGain, 1);
    dopamineGain *= finiteOr(effect.dopamineGain, 1);
  }

  const limit = CONDITION_BASELINE_LIMIT;
  const [minGain, maxGain] = CONDITION_GAIN_RANGE;
  return {
    baseline: { stress: clamp(stress, -limit, limit), dopamine: clamp(dopamine, -limit, limit) },
    stressGain: clamp(stressGain, minGain, maxGain),
    dopamineGain: clamp(dopamineGain, minGain, maxGain),
    notable,
    sources,
  };
}
