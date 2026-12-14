const DAY_MS = 24 * 60 * 60 * 1000;

/** `YYYY-MM-DD` 키를 UTC 자정 시각으로 바꾼다. 서머타임 영향을 받지 않는다. */
function keyToUtcMs(key: string): number {
  const [year, month, day] = key.split("-").map(Number);
  return Date.UTC(year, month - 1, day);
}

function pad(value: number, width: number): string {
  return String(value).padStart(width, "0");
}

/** 로컬 시간 기준 `YYYY-MM-DD`. */
export function localDateKey(date: Date): string {
  return `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1, 2)}-${pad(date.getDate(), 2)}`;
}

/** 날짜 키에 일수를 더한다(음수면 뺀다). */
export function addDays(key: string, days: number): string {
  const shifted = new Date(keyToUtcMs(key) + days * DAY_MS);
  return `${pad(shifted.getUTCFullYear(), 4)}-${pad(shifted.getUTCMonth() + 1, 2)}-${pad(shifted.getUTCDate(), 2)}`;
}

/** to − from 일수(정수). */
export function daysBetween(from: string, to: string): number {
  return Math.round((keyToUtcMs(to) - keyToUtcMs(from)) / DAY_MS);
}

/** 요일. 0 일 ~ 6 토(`Date#getDay` 기준). */
export function weekdayOf(key: string): number {
  return new Date(keyToUtcMs(key)).getUTCDay();
}

const DATE_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** `YYYY-MM-DD` 형식이면서 실제로 있는 날짜인지(`2026-02-30` 같은 값은 아니다). */
export function isDateKey(value: string): boolean {
  if (!DATE_KEY_PATTERN.test(value)) {
    return false;
  }
  return addDays(value, 0) === value;
}
