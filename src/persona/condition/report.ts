import { signed } from "../prompt.js";
import { OVERWORK_WINDOW_DAYS } from "../tuning.js";
import { activeRareEvent } from "./compute.js";
import type { Condition } from "./compute.js";
import { daysBetween } from "./dates.js";
import type { ConditionSheet } from "./sheet.js";
import { overworkScore } from "./state.js";
import type { ConditionState } from "./state.js";

export const NO_SHEET_MESSAGE = "컨디션 시트가 없어요. /condition-create로 만들 수 있어요.";
export const NO_PERSONA_MESSAGE = "인격을 켜고(--persona) 실행했을 때만 쓸 수 있어요.";

export interface ConditionReportInput {
  sheet: ConditionSheet | null;
  state: ConditionState;
  condition: Condition;
  today: string;
}

/** 배율은 소수 둘째 자리까지, 뒤의 0은 뺀다. */
function formatGain(gain: number): string {
  return `×${Number(gain.toFixed(2))}`;
}

/** `/condition`이 출력할 오늘의 컨디션 설명. */
export function formatConditionReport(input: ConditionReportInput): string {
  const { sheet, state, condition, today } = input;
  if (!sheet) return NO_SHEET_MESSAGE;

  const lines = ["오늘 컨디션"];
  const rareEvent = activeRareEvent(sheet, state, today);
  // 사건 문구는 notable의 첫 항목이라, 사건 줄을 썼다면 나머지(연휴)만 따로 적는다.
  const holidayNotes = rareEvent ? condition.notable.slice(1) : condition.notable;
  if (rareEvent) {
    const total = daysBetween(rareEvent.startOn, rareEvent.endOn) + 1;
    const nth = daysBetween(rareEvent.startOn, today) + 1;
    lines.push(`  ${rareEvent.spec.label} ${total}일 중 ${nth}일째 (${rareEvent.endOn.slice(5)}까지)`);
  }
  for (const note of holidayNotes) lines.push(`  ${note}`);

  const { baseline } = condition;
  lines.push(
    `  기준점 stress ${signed(baseline.stress)}, dopamine ${signed(baseline.dopamine)}` +
      ` · 증가 배율 stress ${formatGain(condition.stressGain)}, dopamine ${formatGain(condition.dopamineGain)}`,
  );
  lines.push(`  반영: ${condition.sources.length > 0 ? condition.sources.join(", ") : "없음"}`);
  lines.push(`  최근 7일 무리한 날 ${Math.round(overworkScore(state, today) * OVERWORK_WINDOW_DAYS)}일`);
  return lines.join("\n");
}
