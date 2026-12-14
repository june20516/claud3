import { describe, expect, it } from "vitest";
import { computeCondition } from "../src/persona/condition/compute.js";
import type { Condition } from "../src/persona/condition/compute.js";
import { formatConditionReport, NO_PERSONA_MESSAGE, NO_SHEET_MESSAGE } from "../src/persona/condition/report.js";
import type { ConditionSheet } from "../src/persona/condition/sheet.js";
import { initialConditionState } from "../src/persona/condition/state.js";
import type { ConditionState } from "../src/persona/condition/state.js";

const SHEET: ConditionSheet = {
  version: 1,
  persona: "yuri",
  createdAt: "2026-12-01T00:00:00.000Z",
  daily: [],
  weekdays: {},
  seasons: [],
  cycles: [],
  holidays: {},
  rareEvents: [
    {
      id: "cold",
      label: "감기",
      dailyChance: 0.1,
      overworkFactor: 1,
      durationDays: [2, 4],
      effect: { stressGain: 1.2 },
    },
  ],
} as unknown as ConditionSheet;

const TODAY = "2026-12-14";

function condition(overrides: Partial<Condition> = {}): Condition {
  return {
    baseline: { stress: 18.4, dopamine: -21.6 },
    stressGain: 1.5,
    dopamineGain: 0.8,
    notable: ["감기 2일째"],
    sources: ["월요일", "겨울", "아침 시간대", "주기 상승 구간"],
    ...overrides,
  };
}

function stateWith(overrides: Partial<ConditionState> = {}): ConditionState {
  return {
    ...initialConditionState(),
    activeEvent: { id: "cold", startOn: "2026-12-13", endOn: "2026-12-16" },
    days: [
      { date: "2026-12-12", afterHoursTurns: 99, maxStress: 0 },
      { date: "2026-12-11", afterHoursTurns: 0, maxStress: 99 },
      { date: "2026-12-10", afterHoursTurns: 0, maxStress: 0 },
    ],
    ...overrides,
  };
}

describe("formatConditionReport", () => {
  it("시트가 없으면 안내 문구", () => {
    const text = formatConditionReport({ sheet: null, state: stateWith(), condition: condition(), today: TODAY });
    expect(text).toBe(NO_SHEET_MESSAGE);
  });

  it("인격 없음 문구", () => {
    expect(NO_PERSONA_MESSAGE).toBe("인격을 켜고(--persona) 실행했을 때만 쓸 수 있어요.");
  });

  it("활성 사건이 있으면 사건 줄을 포함한 보고를 만든다", () => {
    const text = formatConditionReport({ sheet: SHEET, state: stateWith(), condition: condition(), today: TODAY });
    expect(text).toBe(
      [
        "오늘 컨디션",
        "  감기 4일 중 2일째 (12-16까지)",
        "  기준점 stress +18, dopamine −22 · 증가 배율 stress ×1.5, dopamine ×0.8",
        "  반영: 월요일, 겨울, 아침 시간대, 주기 상승 구간",
        "  최근 7일 무리한 날 2일",
      ].join("\n"),
    );
  });

  it("활성 사건이 없으면 사건 줄이 없고 연휴는 한 줄씩 나온다", () => {
    const text = formatConditionReport({
      sheet: SHEET,
      state: stateWith({ activeEvent: null }),
      condition: condition({ notable: ["추석 연휴"], sources: [], stressGain: 2, dopamineGain: 1.25 }),
      today: TODAY,
    });
    expect(text.split("\n")).toEqual([
      "오늘 컨디션",
      "  추석 연휴",
      "  기준점 stress +18, dopamine −22 · 증가 배율 stress ×2, dopamine ×1.25",
      "  반영: 없음",
      "  최근 7일 무리한 날 2일",
    ]);
  });

  it("사건과 연휴가 함께면 사건 문구는 연휴 줄에서 빠진다", () => {
    const text = formatConditionReport({
      sheet: SHEET,
      state: stateWith(),
      condition: condition({ notable: ["감기 2일째", "추석 연휴"] }),
      today: TODAY,
    });
    expect(text.split("\n").slice(1, 3)).toEqual(["  감기 4일 중 2일째 (12-16까지)", "  추석 연휴"]);
    expect(text).not.toContain("감기 2일째");
  });

  it("notable의 순서와 상관없이 사건 문구만 연휴 줄에서 빠진다", () => {
    const text = formatConditionReport({
      sheet: SHEET,
      state: stateWith(),
      condition: condition({ notable: ["추석 연휴", "감기 2일째"] }),
      today: TODAY,
    });
    expect(text.split("\n").slice(1, 3)).toEqual(["  감기 4일 중 2일째 (12-16까지)", "  추석 연휴"]);
  });

  it("computeCondition과 함께 쓰면 notable 첫 항목이 사건 문구다", () => {
    const now = new Date(2026, 11, 14, 9, 0);
    const result = computeCondition({ sheet: SHEET, state: stateWith(), now, extraHolidays: [] });
    expect(result.notable[0]).toBe("감기 2일째");
  });
});
