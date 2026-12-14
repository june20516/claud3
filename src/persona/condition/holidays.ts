import { addDays, weekdayOf } from "./dates.js";

export interface Holiday {
  date: string;
  name: string;
}

export type HolidayPhase = { phase: "eve" | "day" | "after"; name: string };

/**
 * 묶음 하나가 가질 수 있는 최대 길이(일). 상한에 걸린 묶음은 기준일에 따라 start·end가 달라지지만,
 * eve·after는 쉬는 날이 아닌 오늘과 맞닿은 쪽 끝만 보고(그 끝은 항상 진짜 끝이다)
 * 쉬는 날 묶음에는 이름이 있는 날(휴가·공휴일)이 반드시 들어 있어 안쪽은 늘 day로 판정된다.
 */
const MAX_BUNDLE_DAYS = 14;
const PERSONAL_LEAVE_NAME = "휴가";
const PRIORITY_NAMES = ["설날", "추석"];

/** 연도 하나의 `[시작 월-일, 이름, 끝 월-일?]` 목록을 Holiday로 펼친다. 세 번째 요소(끝 날짜)가 있으면 시작~끝을 양끝 포함해 같은 이름으로 펼친다. */
function year(
  y: number,
  entries: ReadonlyArray<readonly [string, string] | readonly [string, string, string]>,
): Holiday[] {
  const result: Holiday[] = [];
  for (const [start, name, end] of entries) {
    const first = `${y}-${start}`;
    const last = end ? `${y}-${end}` : first;
    for (let date = first; date <= last; date = addDays(date, 1)) {
      result.push({ date, name });
    }
  }
  return result;
}

/** 2026~2030 내장 공휴일. 대체공휴일은 원래 이름으로 넣는다(2028~2030은 잠정). */
export const BUILTIN_HOLIDAYS: readonly Holiday[] = [
  ...year(2026, [
    ["01-01", "신정"], ["02-16", "설날", "02-18"], ["03-01", "삼일절"], ["03-02", "삼일절"],
    ["05-01", "노동절"], ["05-05", "어린이날"], ["05-24", "부처님오신날"], ["05-25", "부처님오신날"],
    ["06-06", "현충일"], ["07-17", "제헌절"], ["08-15", "광복절"], ["08-17", "광복절"],
    ["09-24", "추석", "09-26"], ["10-03", "개천절"], ["10-05", "개천절"], ["10-09", "한글날"],
    ["12-25", "크리스마스"],
  ]),
  ...year(2027, [
    ["01-01", "신정"], ["02-06", "설날", "02-08"], ["02-09", "설날"], ["03-01", "삼일절"],
    ["05-01", "노동절"], ["05-03", "노동절"], ["05-05", "어린이날"], ["05-13", "부처님오신날"],
    ["06-06", "현충일"], ["07-17", "제헌절"], ["07-19", "제헌절"], ["08-15", "광복절"],
    ["08-16", "광복절"], ["09-14", "추석", "09-16"], ["10-03", "개천절"], ["10-04", "개천절"],
    ["10-09", "한글날"], ["10-11", "한글날"], ["12-25", "크리스마스"], ["12-27", "크리스마스"],
  ]),
  ...year(2028, [
    ["01-01", "신정"], ["01-26", "설날", "01-28"], ["03-01", "삼일절"], ["05-01", "노동절"],
    ["05-02", "부처님오신날"], ["05-05", "어린이날"], ["06-06", "현충일"], ["07-17", "제헌절"],
    ["08-15", "광복절"], ["10-02", "추석", "10-04"], ["10-03", "개천절"], ["10-05", "개천절"],
    ["10-05", "추석"], ["10-09", "한글날"], ["12-25", "크리스마스"],
  ]),
  ...year(2029, [
    ["01-01", "신정"], ["02-12", "설날", "02-14"], ["03-01", "삼일절"], ["05-01", "노동절"],
    ["05-05", "어린이날"], ["05-07", "어린이날"], ["05-20", "부처님오신날"], ["05-21", "부처님오신날"],
    ["06-06", "현충일"], ["07-17", "제헌절"], ["08-15", "광복절"], ["09-21", "추석", "09-23"],
    ["09-24", "추석"], ["10-03", "개천절"], ["10-09", "한글날"], ["12-25", "크리스마스"],
  ]),
  ...year(2030, [
    ["01-01", "신정"], ["02-02", "설날", "02-04"], ["02-05", "설날"], ["03-01", "삼일절"],
    ["05-01", "노동절"], ["05-05", "어린이날"], ["05-06", "어린이날"], ["05-09", "부처님오신날"],
    ["06-06", "현충일"], ["07-17", "제헌절"], ["08-15", "광복절"], ["09-11", "추석", "09-13"],
    ["10-03", "개천절"], ["10-09", "한글날"], ["12-25", "크리스마스"],
  ]),
];

/** 내장 표 밖의 해에 쓰는 양력 고정 공휴일. */
export const FIXED_HOLIDAYS: readonly { monthDay: string; name: string }[] = [
  { monthDay: "01-01", name: "신정" },
  { monthDay: "03-01", name: "삼일절" },
  { monthDay: "05-01", name: "노동절" },
  { monthDay: "05-05", name: "어린이날" },
  { monthDay: "06-06", name: "현충일" },
  { monthDay: "07-17", name: "제헌절" },
  { monthDay: "08-15", name: "광복절" },
  { monthDay: "10-03", name: "개천절" },
  { monthDay: "10-09", name: "한글날" },
  { monthDay: "12-25", name: "크리스마스" },
];

const BUILTIN_YEARS = new Set(BUILTIN_HOLIDAYS.map((holiday) => holiday.date.slice(0, 4)));

/** 그 날의 공휴일 이름들(내장 표 또는 고정일, `extra`에 있으면 "휴가" 추가). */
export function holidayNames(date: string, extra: readonly string[]): string[] {
  const names = BUILTIN_YEARS.has(date.slice(0, 4))
    ? BUILTIN_HOLIDAYS.filter((holiday) => holiday.date === date).map((holiday) => holiday.name)
    : FIXED_HOLIDAYS.filter((holiday) => holiday.monthDay === date.slice(5)).map(
        (holiday) => holiday.name,
      );
  if (extra.includes(date)) names.push(PERSONAL_LEAVE_NAME);
  return names;
}

function isOffDay(date: string, extra: readonly string[]): boolean {
  const weekday = weekdayOf(date);
  return weekday === 0 || weekday === 6 || holidayNames(date, extra).length > 0;
}

interface Bundle {
  start: string;
  end: string;
  name: string;
}

/** `date`가 속한 연휴 묶음. 쉬는 날이 아니거나 묶음에 공휴일이 없으면 null. */
function bundleOf(date: string, extra: readonly string[]): Bundle | null {
  if (!isOffDay(date, extra)) return null;
  let start = date;
  let end = date;
  let length = 1;
  while (length < MAX_BUNDLE_DAYS && isOffDay(addDays(start, -1), extra)) {
    start = addDays(start, -1);
    length += 1;
  }
  while (length < MAX_BUNDLE_DAYS && isOffDay(addDays(end, 1), extra)) {
    end = addDays(end, 1);
    length += 1;
  }
  const names: string[] = [];
  for (let day = start; day <= end; day = addDays(day, 1)) {
    names.push(...holidayNames(day, extra));
  }
  if (names.length === 0) return null;
  const name = PRIORITY_NAMES.find((priority) => names.includes(priority)) ?? names[0];
  return { start, end, name };
}

/** 오늘이 연휴 묶음 안(day)·시작 전날(eve)·끝난 다음 날(after)인지. 우선순위는 day > eve > after. */
export function holidayPhase(today: string, extra: readonly string[]): HolidayPhase | null {
  const current = bundleOf(today, extra);
  if (current) return { phase: "day", name: current.name };

  const tomorrow = bundleOf(addDays(today, 1), extra);
  if (tomorrow && tomorrow.start === addDays(today, 1)) return { phase: "eve", name: tomorrow.name };

  const yesterday = bundleOf(addDays(today, -1), extra);
  if (yesterday && yesterday.end === addDays(today, -1)) return { phase: "after", name: yesterday.name };

  return null;
}
