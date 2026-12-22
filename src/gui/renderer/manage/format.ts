// 관리 창이 쓰는 날짜·금액 모양(I/O 없음)
import { dateLocale, t } from "../messages.js";

const DATE_KEY = /^\d{4}-(\d{2})-(\d{2})$/;

/** "2026-12-03" → "12월 3일"(영어는 "12/3"). 모양이 다르면 그대로 */
export function formatDateKey(dateKey: string): string {
  const match = DATE_KEY.exec(dateKey);
  if (match === null) return dateKey;
  return t("manageDate", { month: Number(match[1]), day: Number(match[2]) });
}

/** "2026-12-01" → "12월 1일부터". 모양이 다르면 undefined */
export function sinceDateKey(dateKey: string): string | undefined {
  const match = DATE_KEY.exec(dateKey);
  if (match === null) return undefined;
  return t("costSince", { month: Number(match[1]), day: Number(match[2]) });
}

/** ISO 시각 → 지금 언어의 "월 일 시:분". 읽을 수 없으면 그대로 */
export function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(dateLocale(), { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function formatUsd(usd: number): string {
  return `$${usd.toFixed(2)}`;
}
