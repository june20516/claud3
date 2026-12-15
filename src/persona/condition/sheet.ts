import { isRecord } from "../guards.js";
import type { UnknownRecord } from "../guards.js";
import { charCount } from "../text.js";
import { CONDITION_BASELINE_LIMIT, CONDITION_GAIN_RANGE } from "../tuning.js";
import { isDateKey } from "./dates.js";

export interface ConditionEffect {
  /** 감쇠 기준점에 더한다. 축마다 −40~40. */
  baseline?: { stress: number; dopamine: number };
  /** stress 증가분 배율. 0.5~2. */
  stressGain?: number;
  /** dopamine 증가분 배율. 0.5~2. */
  dopamineGain?: number;
}

/** "HH:MM". end < start면 자정을 넘긴다. */
export interface DailyWindow {
  start: string;
  end: string;
  effect: ConditionEffect;
}

export interface SeasonSpec {
  months: number[];
  effect: ConditionEffect;
}

export interface CycleSpec {
  periodDays: number;
  amplitude: { stress: number; dopamine: number };
}

export interface RareEventSpec {
  id: string;
  label: string;
  dailyChance: number;
  overworkFactor: number;
  durationDays: [number, number];
  effect: ConditionEffect;
}

export type WeekdayKey = "0" | "1" | "2" | "3" | "4" | "5" | "6";

/** 시트에서 파일 래퍼 필드(`version`·`persona`·`createdAt`)를 뺀 본문. Haiku가 만드는 초안이다. */
export interface ConditionSheetDraft {
  daily: DailyWindow[];
  weekdays: Partial<Record<WeekdayKey, ConditionEffect>>;
  seasons: SeasonSpec[];
  holidays: { eve?: ConditionEffect; day?: ConditionEffect; after?: ConditionEffect };
  cycles: CycleSpec[];
  rareEvents: RareEventSpec[];
}

export interface ConditionSheet extends ConditionSheetDraft {
  version: 1;
  /** 파일 이름의 <이름>과 같아야 한다. */
  persona: string;
  /** ISO. 주기의 기준일. */
  createdAt: string;
}

export type SheetValidation<T> = { ok: true; value: T } | { ok: false; issues: string[] };

const MAX_DAILY = 6;
const MAX_SEASONS = 4;
const MAX_CYCLES = 2;
const MAX_RARE_EVENTS = 5;
const MAX_LABEL_CHARS = 20;
const PERIOD_DAYS_RANGE = [2, 365] as const;
const AMPLITUDE_MAX = 20;
const DAILY_CHANCE_MAX = 0.2;
const OVERWORK_FACTOR_MAX = 5;
const DURATION_DAYS_RANGE = [1, 7] as const;
const WEEKDAY_KEYS: readonly WeekdayKey[] = ["0", "1", "2", "3", "4", "5", "6"];
const HOLIDAY_KEYS = ["eve", "day", "after"] as const;

const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
const ID_PATTERN = /^[a-z0-9-]{1,32}$/;
const ISO_DATE_TIME_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

type Issues = string[];

function isNumberInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
}

function isIntegerInRange(value: unknown, min: number, max: number): value is number {
  return isNumberInRange(value, min, max) && Number.isInteger(value);
}

/** 객체가 아니면 issue를 남기고 undefined를 돌려준다. */
function readRecord(value: unknown, path: string, issues: Issues): UnknownRecord | undefined {
  if (isRecord(value)) return value;
  issues.push(`${path}: 객체여야 합니다`);
  return undefined;
}

/** 길이 제한이 있는 배열을 읽는다. 배열이 아니거나 너무 길면 issue를 남기고 undefined. */
function readArray(value: unknown, path: string, maxLength: number, issues: Issues): unknown[] | undefined {
  if (!Array.isArray(value)) {
    issues.push(`${path}: 배열이어야 합니다`);
    return undefined;
  }
  if (value.length > maxLength) {
    issues.push(`${path}: 최대 ${maxLength}개입니다(${value.length}개)`);
    return undefined;
  }
  return value;
}

function readAxes(value: unknown, path: string, min: number, max: number, issues: Issues): { stress: number; dopamine: number } | undefined {
  const record = readRecord(value, path, issues);
  if (!record) return undefined;
  const { stress, dopamine } = record;
  const stressOk = isNumberInRange(stress, min, max);
  const dopamineOk = isNumberInRange(dopamine, min, max);
  if (!stressOk) issues.push(`${path}.stress: ${min}~${max} 사이 숫자여야 합니다`);
  if (!dopamineOk) issues.push(`${path}.dopamine: ${min}~${max} 사이 숫자여야 합니다`);
  return stressOk && dopamineOk ? { stress, dopamine } : undefined;
}

function readEffect(value: unknown, path: string, issues: Issues): ConditionEffect | undefined {
  const record = readRecord(value, path, issues);
  if (!record) return undefined;
  const before = issues.length;
  const effect: ConditionEffect = {};
  if (record.baseline !== undefined) {
    const baseline = readAxes(record.baseline, `${path}.baseline`, -CONDITION_BASELINE_LIMIT, CONDITION_BASELINE_LIMIT, issues);
    if (baseline) effect.baseline = baseline;
  }
  const [gainMin, gainMax] = CONDITION_GAIN_RANGE;
  for (const key of ["stressGain", "dopamineGain"] as const) {
    const gain = record[key];
    if (gain === undefined) continue;
    if (isNumberInRange(gain, gainMin, gainMax)) effect[key] = gain;
    else issues.push(`${path}.${key}: ${gainMin}~${gainMax} 사이 숫자여야 합니다`);
  }
  return issues.length === before ? effect : undefined;
}

function readDaily(value: unknown, issues: Issues): DailyWindow[] {
  const items = readArray(value, "daily", MAX_DAILY, issues) ?? [];
  const result: DailyWindow[] = [];
  items.forEach((item, index) => {
    const path = `daily[${index}]`;
    const record = readRecord(item, path, issues);
    if (!record) return;
    const before = issues.length;
    const { start, end } = record;
    const startOk = typeof start === "string" && TIME_PATTERN.test(start);
    const endOk = typeof end === "string" && TIME_PATTERN.test(end);
    if (!startOk) issues.push(`${path}.start: "HH:MM" 형식이어야 합니다`);
    if (!endOk) issues.push(`${path}.end: "HH:MM" 형식이어야 합니다`);
    // 시작과 끝이 같으면 하루 종일인지 빈 구간인지 모호하다.
    if (startOk && endOk && start === end) issues.push(`${path}: start와 end가 같을 수 없습니다`);
    const effect = readEffect(record.effect, `${path}.effect`, issues);
    if (issues.length === before && effect) result.push({ start: start as string, end: end as string, effect });
  });
  return result;
}

function readWeekdays(value: unknown, issues: Issues): ConditionSheetDraft["weekdays"] {
  const record = readRecord(value, "weekdays", issues);
  const result: ConditionSheetDraft["weekdays"] = {};
  if (!record) return result;
  for (const [key, item] of Object.entries(record)) {
    if (!(WEEKDAY_KEYS as readonly string[]).includes(key)) {
      issues.push(`weekdays.${key}: 키는 "0"~"6"이어야 합니다`);
      continue;
    }
    const effect = readEffect(item, `weekdays.${key}`, issues);
    if (effect) result[key as WeekdayKey] = effect;
  }
  return result;
}

function readSeasons(value: unknown, issues: Issues): SeasonSpec[] {
  const items = readArray(value, "seasons", MAX_SEASONS, issues) ?? [];
  const result: SeasonSpec[] = [];
  items.forEach((item, index) => {
    const path = `seasons[${index}]`;
    const record = readRecord(item, path, issues);
    if (!record) return;
    const before = issues.length;
    const months = record.months;
    const monthsOk =
      Array.isArray(months) && months.length > 0 && months.every((month) => isIntegerInRange(month, 1, 12));
    if (!monthsOk) issues.push(`${path}.months: 1~12 정수가 하나 이상 있어야 합니다`);
    const effect = readEffect(record.effect, `${path}.effect`, issues);
    if (issues.length === before && effect) result.push({ months: months as number[], effect });
  });
  return result;
}

function readHolidays(value: unknown, issues: Issues): ConditionSheetDraft["holidays"] {
  const record = readRecord(value, "holidays", issues);
  const result: ConditionSheetDraft["holidays"] = {};
  if (!record) return result;
  for (const key of HOLIDAY_KEYS) {
    if (record[key] === undefined) continue;
    const effect = readEffect(record[key], `holidays.${key}`, issues);
    if (effect) result[key] = effect;
  }
  return result;
}

function readCycles(value: unknown, issues: Issues): CycleSpec[] {
  const items = readArray(value, "cycles", MAX_CYCLES, issues) ?? [];
  const result: CycleSpec[] = [];
  items.forEach((item, index) => {
    const path = `cycles[${index}]`;
    const record = readRecord(item, path, issues);
    if (!record) return;
    const before = issues.length;
    const [periodMin, periodMax] = PERIOD_DAYS_RANGE;
    const periodDays = record.periodDays;
    if (!isIntegerInRange(periodDays, periodMin, periodMax)) {
      issues.push(`${path}.periodDays: ${periodMin}~${periodMax} 정수여야 합니다`);
    }
    const amplitude = readAxes(record.amplitude, `${path}.amplitude`, 0, AMPLITUDE_MAX, issues);
    if (issues.length === before && amplitude) result.push({ periodDays: periodDays as number, amplitude });
  });
  return result;
}

function readRareEvents(value: unknown, issues: Issues): RareEventSpec[] {
  const items = readArray(value, "rareEvents", MAX_RARE_EVENTS, issues) ?? [];
  const result: RareEventSpec[] = [];
  const seenIds = new Set<string>();
  items.forEach((item, index) => {
    const path = `rareEvents[${index}]`;
    const record = readRecord(item, path, issues);
    if (!record) return;
    const before = issues.length;
    const { id, label, dailyChance, overworkFactor, durationDays } = record;
    if (typeof id !== "string" || !ID_PATTERN.test(id)) {
      issues.push(`${path}.id: 영문 소문자·숫자·-로 1~32자여야 합니다`);
    } else if (seenIds.has(id)) {
      issues.push(`${path}.id: id가 중복됩니다: ${id}`);
    } else {
      seenIds.add(id);
    }
    if (typeof label !== "string" || label.trim() === "" || charCount(label) > MAX_LABEL_CHARS) {
      issues.push(`${path}.label: 1~${MAX_LABEL_CHARS}자여야 합니다`);
    }
    if (!isNumberInRange(dailyChance, 0, DAILY_CHANCE_MAX)) {
      issues.push(`${path}.dailyChance: 0~${DAILY_CHANCE_MAX} 사이 숫자여야 합니다`);
    }
    if (!isNumberInRange(overworkFactor, 0, OVERWORK_FACTOR_MAX)) {
      issues.push(`${path}.overworkFactor: 0~${OVERWORK_FACTOR_MAX} 사이 숫자여야 합니다`);
    }
    const [durationMin, durationMax] = DURATION_DAYS_RANGE;
    const durationOk =
      Array.isArray(durationDays) &&
      durationDays.length === 2 &&
      isIntegerInRange(durationDays[0], durationMin, durationMax) &&
      isIntegerInRange(durationDays[1], durationMin, durationMax) &&
      durationDays[0] <= durationDays[1];
    if (!durationOk) {
      issues.push(`${path}.durationDays: ${durationMin}~${durationMax} 정수 [최소, 최대]이고 최소 ≤ 최대여야 합니다`);
    }
    const effect = readEffect(record.effect, `${path}.effect`, issues);
    if (issues.length === before && effect) {
      result.push({
        id: id as string,
        label: label as string,
        dailyChance: dailyChance as number,
        overworkFactor: overworkFactor as number,
        durationDays: [(durationDays as number[])[0], (durationDays as number[])[1]],
        effect,
      });
    }
  });
  return result;
}

function readDraft(record: UnknownRecord, issues: Issues): ConditionSheetDraft {
  return {
    daily: readDaily(record.daily, issues),
    weekdays: readWeekdays(record.weekdays, issues),
    seasons: readSeasons(record.seasons, issues),
    holidays: readHolidays(record.holidays, issues),
    cycles: readCycles(record.cycles, issues),
    rareEvents: readRareEvents(record.rareEvents, issues),
  };
}

/** 시트 본문(초안)을 검증한다. 범위를 벗어나면 부분 적용 없이 모든 문제를 모아 돌려준다. */
export function validateConditionSheetDraft(value: unknown): SheetValidation<ConditionSheetDraft> {
  const issues: Issues = [];
  const record = readRecord(value, "(루트)", issues);
  if (!record) return { ok: false, issues };
  const draft = readDraft(record, issues);
  return issues.length === 0 ? { ok: true, value: draft } : { ok: false, issues };
}

/** 확정된 시트 파일을 검증한다. 래퍼 필드를 확인한 뒤 본문은 초안 검증과 같다. */
export function validateConditionSheet(value: unknown): SheetValidation<ConditionSheet> {
  const issues: Issues = [];
  const record = readRecord(value, "(루트)", issues);
  if (!record) return { ok: false, issues };
  if (record.version !== 1) issues.push("version: 1이어야 합니다");
  if (typeof record.persona !== "string" || record.persona.trim() === "") issues.push("persona: 비어 있지 않은 문자열이어야 합니다");
  const createdAt = record.createdAt;
  // 정규식·Date.parse는 `02-30` 같은 없는 날도 통과시키므로 날짜 부분을 따로 확인한다.
  if (
    typeof createdAt !== "string" ||
    !ISO_DATE_TIME_PATTERN.test(createdAt) ||
    !isDateKey(createdAt.slice(0, 10)) ||
    Number.isNaN(Date.parse(createdAt))
  ) {
    issues.push("createdAt: ISO 날짜·시각 문자열이어야 합니다");
  }
  const draft = readDraft(record, issues);
  if (issues.length > 0) return { ok: false, issues };
  return { ok: true, value: { version: 1, persona: record.persona as string, createdAt: createdAt as string, ...draft } };
}

const EFFECT_SCHEMA = {
  type: "object",
  properties: {
    baseline: {
      type: "object",
      properties: {
        stress: { type: "number", minimum: -CONDITION_BASELINE_LIMIT, maximum: CONDITION_BASELINE_LIMIT },
        dopamine: { type: "number", minimum: -CONDITION_BASELINE_LIMIT, maximum: CONDITION_BASELINE_LIMIT },
      },
      required: ["stress", "dopamine"],
    },
    stressGain: { type: "number", minimum: CONDITION_GAIN_RANGE[0], maximum: CONDITION_GAIN_RANGE[1] },
    dopamineGain: { type: "number", minimum: CONDITION_GAIN_RANGE[0], maximum: CONDITION_GAIN_RANGE[1] },
  },
  // 효과가 13곳에 들어가 선택 속성이 24개를 넘으면 API가 거부하므로 전부 필수로 두고, 영향 없는 값은 중립값(기준점 0·배율 1)으로 받는다.
  required: ["baseline", "stressGain", "dopamineGain"],
} as const;

const AXES_SCHEMA = {
  type: "object",
  properties: {
    stress: { type: "number", minimum: 0, maximum: AMPLITUDE_MAX },
    dopamine: { type: "number", minimum: 0, maximum: AMPLITUDE_MAX },
  },
  required: ["stress", "dopamine"],
} as const;

/**
 * 시트 초안의 구조화 출력 schema. `weekdays`는 "0"~"6" 속성을 가진다.
 * 한 schema로 묻기에는 API가 "컴파일된 문법이 너무 크다"며 거부해(probe 확인) 두 부분으로 나눠 묻는다.
 * 부분들의 속성을 합치면 `ConditionSheetDraft` 전체다.
 */
const FULL_SHEET_SCHEMA = {
  type: "object",
  properties: {
    daily: {
      type: "array",
      maxItems: MAX_DAILY,
      items: {
        type: "object",
        properties: {
          start: { type: "string", pattern: TIME_PATTERN.source },
          end: { type: "string", pattern: TIME_PATTERN.source },
          effect: EFFECT_SCHEMA,
        },
        required: ["start", "end", "effect"],
      },
    },
    weekdays: {
      type: "object",
      properties: Object.fromEntries(WEEKDAY_KEYS.map((key) => [key, EFFECT_SCHEMA])),
    },
    seasons: {
      type: "array",
      maxItems: MAX_SEASONS,
      items: {
        type: "object",
        properties: {
          months: { type: "array", minItems: 1, items: { type: "integer", minimum: 1, maximum: 12 } },
          effect: EFFECT_SCHEMA,
        },
        required: ["months", "effect"],
      },
    },
    holidays: {
      type: "object",
      properties: { eve: EFFECT_SCHEMA, day: EFFECT_SCHEMA, after: EFFECT_SCHEMA },
    },
    cycles: {
      type: "array",
      maxItems: MAX_CYCLES,
      items: {
        type: "object",
        properties: {
          periodDays: { type: "integer", minimum: PERIOD_DAYS_RANGE[0], maximum: PERIOD_DAYS_RANGE[1] },
          amplitude: AXES_SCHEMA,
        },
        required: ["periodDays", "amplitude"],
      },
    },
    rareEvents: {
      type: "array",
      maxItems: MAX_RARE_EVENTS,
      items: {
        type: "object",
        properties: {
          id: { type: "string", pattern: ID_PATTERN.source },
          label: { type: "string", maxLength: MAX_LABEL_CHARS },
          dailyChance: { type: "number", minimum: 0, maximum: DAILY_CHANCE_MAX },
          overworkFactor: { type: "number", minimum: 0, maximum: OVERWORK_FACTOR_MAX },
          durationDays: {
            type: "array",
            minItems: 2,
            maxItems: 2,
            items: { type: "integer", minimum: DURATION_DAYS_RANGE[0], maximum: DURATION_DAYS_RANGE[1] },
          },
          effect: EFFECT_SCHEMA,
        },
        required: ["id", "label", "dailyChance", "overworkFactor", "durationDays", "effect"],
      },
    },
  },
  required: ["daily", "weekdays", "seasons", "holidays", "cycles", "rareEvents"],
} as const;

type SheetField = keyof typeof FULL_SHEET_SCHEMA.properties;

function partSchema(fields: readonly SheetField[]): { properties: Record<string, unknown>; required: string[]; type: "object" } {
  return {
    type: "object",
    properties: Object.fromEntries(fields.map((field) => [field, FULL_SHEET_SCHEMA.properties[field]])),
    required: [...fields],
  };
}

/** 시트 초안을 만들 때 차례로 묻는 두 부분 schema. 두 응답의 필드를 합치면 초안이 된다. */
export const CONDITION_SHEET_PART_SCHEMAS = [
  { label: "daily·weekdays·seasons만", schema: partSchema(["daily", "weekdays", "seasons"]) },
  { label: "holidays·cycles·rareEvents만", schema: partSchema(["holidays", "cycles", "rareEvents"]) },
] as const;
