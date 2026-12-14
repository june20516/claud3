import { describe, expect, it } from "vitest";
import { computeCondition, noCondition } from "../src/persona/condition/compute.js";
import type { ConditionSheet } from "../src/persona/condition/sheet.js";
import { initialConditionState } from "../src/persona/condition/state.js";
import type { ConditionState } from "../src/persona/condition/state.js";

function sheetOf(overrides: Partial<ConditionSheet> = {}): ConditionSheet {
  return {
    version: 1,
    persona: "yuri",
    createdAt: new Date(2026, 11, 1, 9, 0).toISOString(),
    daily: [],
    weekdays: {},
    seasons: [],
    holidays: {},
    cycles: [],
    rareEvents: [],
    ...overrides,
  };
}

function compute(sheet: ConditionSheet | null, now: Date, state: ConditionState = initialConditionState()) {
  return computeCondition({ sheet, state, now, extraHolidays: [] });
}

const MONDAY_8 = new Date(2026, 11, 14, 8, 0);

describe("computeCondition 시트 없음", () => {
  it("월요일은 stress 1.2, 금요일은 0.8, 수요일은 1이다", () => {
    expect(compute(null, MONDAY_8)).toEqual({
      baseline: { stress: 0, dopamine: 0 },
      stressGain: 1.2,
      dopamineGain: 1,
      notable: [],
      sources: [],
    });
    expect(compute(null, new Date(2026, 11, 18, 8, 0)).stressGain).toBe(0.8);
    expect(compute(null, new Date(2026, 11, 16, 8, 0)).stressGain).toBe(1);
  });

  it("시트가 없으면 연휴여도 notable은 비고 요일 배율만 쓴다", () => {
    // 2026-09-25(금)은 추석 연휴
    expect(compute(null, new Date(2026, 8, 25, 12, 0))).toEqual({
      baseline: { stress: 0, dopamine: 0 },
      stressGain: 0.8,
      dopamineGain: 1,
      notable: [],
      sources: [],
    });
  });

  it("noCondition은 시트 없음과 같다", () => {
    expect(noCondition(MONDAY_8)).toEqual(compute(null, MONDAY_8));
  });
});

describe("computeCondition 시트 있음", () => {
  it("시트에 weekdays가 없으면 요일 기본 배율을 쓰지 않는다", () => {
    expect(compute(sheetOf(), MONDAY_8).stressGain).toBe(1);
    expect(compute(sheetOf(), new Date(2026, 11, 16, 8, 0)).stressGain).toBe(1);
  });

  it("효과를 합치고 배율을 자른다", () => {
    const sheet = sheetOf({
      daily: [{ start: "06:00", end: "10:00", effect: { baseline: { stress: 5, dopamine: -10 }, stressGain: 1.5 } }],
      weekdays: { "1": { baseline: { stress: 10, dopamine: 0 }, stressGain: 1.5 } },
    });
    const result = compute(sheet, MONDAY_8);
    expect(result.baseline).toEqual({ stress: 15, dopamine: -10 });
    expect(result.stressGain).toBe(2);
  });

  it("기준점은 ±40, 배율은 0.5~2로 자른다", () => {
    const high = sheetOf({
      weekdays: { "1": { baseline: { stress: 30, dopamine: -30 } } },
      seasons: [{ months: [12], effect: { baseline: { stress: 20, dopamine: -20 }, stressGain: 0.3 } }],
    });
    const result = compute(high, MONDAY_8);
    expect(result.baseline).toEqual({ stress: 40, dopamine: -40 });
    expect(result.stressGain).toBe(0.5);
  });

  it("자정을 넘는 daily 구간을 처리한다", () => {
    const sheet = sheetOf({
      daily: [{ start: "22:00", end: "02:00", effect: { stressGain: 1.5 } }],
    });
    const gainAt = (hour: number, minute: number) => compute(sheet, new Date(2026, 11, 16, hour, minute)).stressGain;
    expect(gainAt(23, 30)).toBe(1.5);
    expect(gainAt(1, 0)).toBe(1.5);
    expect(gainAt(2, 0)).toBe(1);
    expect(gainAt(21, 59)).toBe(1);
  });

  it("seasons는 이번 달이 months에 있으면 적용한다", () => {
    const sheet = sheetOf({ seasons: [{ months: [12, 1, 2], effect: { dopamineGain: 1.5 } }] });
    expect(compute(sheet, MONDAY_8).dopamineGain).toBe(1.5);
    expect(compute(sheet, new Date(2026, 5, 15, 8, 0)).dopamineGain).toBe(1);
  });

  it("주기는 amplitude × sin(2π × d / periodDays)를 기준점에 더한다", () => {
    const sheet = sheetOf({ cycles: [{ periodDays: 28, amplitude: { stress: 10, dopamine: 0 } }] });
    expect(compute(sheet, new Date(2026, 11, 8, 8, 0)).baseline.stress).toBeCloseTo(10);
    expect(compute(sheet, new Date(2026, 11, 15, 8, 0)).baseline.stress).toBeCloseTo(0);
  });

  it("활성 사건은 오늘을 포함하고 시트에 있을 때만 적용한다", () => {
    const sheet = sheetOf({
      rareEvents: [
        {
          id: "cold",
          label: "감기",
          dailyChance: 0.05,
          overworkFactor: 1,
          durationDays: [1, 3],
          effect: { baseline: { stress: 5, dopamine: -5 } },
        },
      ],
    });
    const active = { ...initialConditionState(), activeEvent: { id: "cold", startOn: "2026-12-13", endOn: "2026-12-15" } };
    const result = compute(sheet, MONDAY_8, active);
    expect(result.notable).toEqual(["감기 2일째"]);
    expect(result.baseline).toEqual({ stress: 5, dopamine: -5 });

    const unknown = { ...initialConditionState(), activeEvent: { id: "flu", startOn: "2026-12-13", endOn: "2026-12-15" } };
    expect(compute(sheet, MONDAY_8, unknown)).toEqual(compute(sheetOf(), MONDAY_8));

    const ended = { ...initialConditionState(), activeEvent: { id: "cold", startOn: "2026-12-10", endOn: "2026-12-13" } };
    expect(compute(sheet, MONDAY_8, ended).notable).toEqual([]);
  });

  it("연휴 문구는 시트에 holidays가 없어도 붙고, 효과는 있을 때만 적용한다", () => {
    expect(compute(sheetOf(), new Date(2026, 8, 23, 12, 0)).notable).toEqual(["내일부터 추석 연휴"]);
    expect(compute(sheetOf(), new Date(2026, 8, 25, 12, 0)).notable).toEqual(["추석 연휴"]);
    expect(compute(sheetOf(), new Date(2026, 8, 28, 12, 0)).notable).toEqual(["추석 연휴 끝"]);
    const withEffect = sheetOf({ holidays: { day: { baseline: { stress: -10, dopamine: 10 } } } });
    expect(compute(withEffect, new Date(2026, 8, 25, 12, 0)).baseline).toEqual({ stress: -10, dopamine: 10 });
    expect(compute(withEffect, new Date(2026, 8, 23, 12, 0)).baseline).toEqual({ stress: 0, dopamine: 0 });
  });

  it("notable은 드문 사건, 연휴 순이다", () => {
    const sheet = sheetOf({
      rareEvents: [
        { id: "cold", label: "감기", dailyChance: 0.05, overworkFactor: 1, durationDays: [1, 3], effect: {} },
      ],
    });
    const state = { ...initialConditionState(), activeEvent: { id: "cold", startOn: "2026-09-24", endOn: "2026-09-26" } };
    expect(compute(sheet, new Date(2026, 8, 25, 12, 0), state).notable).toEqual(["감기 2일째", "추석 연휴"]);
  });

  it("sources는 시간대, 요일, 계절, 주기 순이다", () => {
    const sheet = sheetOf({
      createdAt: new Date(2026, 11, 12, 9, 0).toISOString(),
      daily: [{ start: "06:00", end: "10:00", effect: { stressGain: 1.1 } }],
      weekdays: { "1": { stressGain: 1.1 } },
      seasons: [{ months: [12, 1, 2], effect: { stressGain: 1.1 } }],
      cycles: [{ periodDays: 28, amplitude: { stress: 5, dopamine: 0 } }],
    });
    expect(compute(sheet, MONDAY_8).sources).toEqual(["06:00~10:00 시간대", "월요일", "12·1·2월", "주기 28일 상승 구간"]);
    // 12-12 기준 d=14, cos(π) < 0
    expect(compute(sheet, new Date(2026, 11, 26, 8, 0)).sources.at(-1)).toBe("주기 28일 하강 구간");
  });

  it("주기가 둘이면 기준점을 합치고 출처는 주기마다 따로 적는다", () => {
    const sheet = sheetOf({
      createdAt: new Date(2026, 11, 8, 9, 0).toISOString(),
      cycles: [
        { periodDays: 28, amplitude: { stress: 10, dopamine: 0 } },
        { periodDays: 7, amplitude: { stress: 4, dopamine: 6 } },
      ],
    });
    // 12-08 기준 d=7: 28일 주기는 sin(π/2)=1, 7일 주기는 sin(2π)≈0이고 cos(2π)=1
    const result = compute(sheet, new Date(2026, 11, 15, 8, 0));
    expect(result.baseline.stress).toBeCloseTo(10);
    expect(result.baseline.dopamine).toBeCloseTo(0);
    expect(result.sources).toEqual(["주기 28일 상승 구간", "주기 7일 상승 구간"]);
    // d=14: 28일 주기 하강(cos π < 0), 7일 주기 상승(cos 4π = 1)
    expect(compute(sheet, new Date(2026, 11, 22, 8, 0)).sources).toEqual(["주기 28일 하강 구간", "주기 7일 상승 구간"]);
  });

  it("유한하지 않은 효과 하나만 건너뛰고 나머지는 그대로 쓴다", () => {
    // 검증을 통과한 시트에서는 생기지 않는 값을 일부러 넣어 방어를 확인한다.
    const broken = sheetOf({
      weekdays: { "1": { baseline: { stress: Number.NaN, dopamine: 7 }, stressGain: Number.NaN, dopamineGain: 1.5 } },
      seasons: [{ months: [12], effect: { baseline: { stress: 6, dopamine: 0 }, stressGain: 1.25 } }],
    });
    const result = compute(broken, MONDAY_8);
    expect(result.baseline).toEqual({ stress: 6, dopamine: 7 });
    expect(result.stressGain).toBe(1.25);
    expect(result.dopamineGain).toBe(1.5);
  });

  it("주기 하나가 NaN이어도 요일 기준점과 다른 주기는 유지한다", () => {
    const sheet = sheetOf({
      createdAt: new Date(2026, 11, 8, 9, 0).toISOString(),
      weekdays: { "1": { baseline: { stress: 3, dopamine: 2 } } },
      cycles: [
        { periodDays: 0, amplitude: { stress: 5, dopamine: 5 } },
        { periodDays: 28, amplitude: { stress: 10, dopamine: 0 } },
      ],
    });
    // 12-08 기준 d=6 → 28일 주기 sin(2π·6/28)
    const result = compute(sheet, MONDAY_8);
    expect(result.baseline.stress).toBeCloseTo(3 + 10 * Math.sin((2 * Math.PI * 6) / 28));
    expect(result.baseline.dopamine).toBeCloseTo(2);
  });

  it("값이 깨져 기준점에 반영하지 못한 주기는 출처에도 넣지 않는다", () => {
    const sheet = sheetOf({
      createdAt: new Date(2026, 11, 8, 9, 0).toISOString(),
      cycles: [
        { periodDays: 0, amplitude: { stress: 5, dopamine: 5 } },
        { periodDays: 28, amplitude: { stress: Number.NaN, dopamine: Number.NaN } },
        { periodDays: 14, amplitude: { stress: Number.NaN, dopamine: 4 } },
      ],
    });
    // 한 축이라도 반영된 주기는 출처에 남는다(d=6, 14일 주기는 cos(2π·6/14) < 0).
    expect(compute(sheet, MONDAY_8).sources).toEqual(["주기 14일 하강 구간"]);
  });
});
