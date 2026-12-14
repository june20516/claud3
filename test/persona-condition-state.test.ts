import { describe, expect, it } from "vitest";
import type { ConditionSheet } from "../src/persona/condition/sheet.js";
import {
  initialConditionState,
  isOverworkDay,
  overworkScore,
  parseConditionState,
  recordStress,
  recordUserTurn,
  rollDay,
  type ConditionState,
  type DaySummary,
} from "../src/persona/condition/state.js";

const TODAY = "2026-12-14";

function sheetWith(...events: Array<{ id: string; dailyChance?: number }>): ConditionSheet {
  return {
    version: 1,
    persona: "yuri",
    createdAt: "2026-01-01T00:00:00.000Z",
    weekdays: {},
    seasons: {},
    dayParts: {},
    holidays: {},
    cycles: [],
    rareEvents: events.map(({ id, dailyChance }) => ({
      id,
      label: id,
      dailyChance: dailyChance ?? 0.1,
      overworkFactor: 2,
      durationDays: [2, 4],
      effect: {},
    })),
  } as unknown as ConditionSheet;
}

const cold = sheetWith({ id: "cold" });

function stateWith(partial: Partial<ConditionState> = {}): ConditionState {
  return { ...initialConditionState(), ...partial };
}

function sequence(...values: number[]): () => number {
  let index = 0;
  return () => values[index++] ?? 0.999;
}

function overworkedDays(count: number): DaySummary[] {
  return Array.from({ length: count }, (_, i) => ({
    date: `2026-12-${String(13 - i).padStart(2, "0")}`,
    afterHoursTurns: 10,
    maxStress: 0,
  }));
}

describe("rollDay", () => {
  it("처음 굴림에서 걸리면 사건을 시작하고 기간은 min + floor(random × 범위)다", () => {
    const next = rollDay(cold, initialConditionState(), TODAY, sequence(0.05, 0.5));
    expect(next.activeEvent).toEqual({ id: "cold", startOn: TODAY, endOn: "2026-12-16" });
    expect(next.rolledOn).toBe(TODAY);
  });

  it("random이 확률과 같으면 안 걸린다", () => {
    const next = rollDay(cold, initialConditionState(), TODAY, () => 0.1);
    expect(next.activeEvent).toBeNull();
    expect(next.rolledOn).toBe(TODAY);
  });

  it("무리한 날이 많으면 확률이 오른다", () => {
    const state = stateWith({ days: overworkedDays(7) });
    expect(rollDay(cold, state, TODAY, sequence(0.29, 0)).activeEvent?.id).toBe("cold");
    expect(rollDay(cold, state, TODAY, sequence(0.31, 0)).activeEvent).toBeNull();
  });

  it("같은 날 두 번째 호출은 같은 객체를 돌려준다", () => {
    const once = rollDay(cold, initialConditionState(), TODAY, () => 0.5);
    expect(rollDay(cold, once, TODAY, () => 0)).toBe(once);
  });

  it("시계가 거꾸로 가면 굴리지 않는다", () => {
    const state = stateWith({ rolledOn: "2026-12-15" });
    expect(rollDay(cold, state, TODAY, () => 0)).toBe(state);
  });

  it("기간이 끝난 사건은 지우고 lastEventEndOn에 기록하며 같은 날 새로 굴리지 않는다", () => {
    const state = stateWith({
      rolledOn: "2026-12-13",
      activeEvent: { id: "cold", startOn: "2026-12-11", endOn: "2026-12-13" },
    });
    const next = rollDay(cold, state, TODAY, () => 0);
    expect(next.activeEvent).toBeNull();
    expect(next.lastEventEndOn).toBe("2026-12-13");
    expect(next.rolledOn).toBe(TODAY);
  });

  it("쿨다운은 +7일까지 굴리지 않고 +8일째부터 굴린다", () => {
    const at = (daysAgo: number) =>
      rollDay(cold, stateWith({ rolledOn: "2026-12-01", lastEventEndOn: `2026-12-${14 - daysAgo}` }), TODAY, () => 0);
    expect(at(7).activeEvent).toBeNull();
    expect(at(8).activeEvent?.id).toBe("cold");
  });

  it("시트에 없는 id의 활성 사건은 지운다", () => {
    const state = stateWith({
      rolledOn: "2026-12-13",
      activeEvent: { id: "gone", startOn: "2026-12-13", endOn: "2026-12-20" },
    });
    const next = rollDay(cold, state, TODAY, () => 0.5);
    expect(next.activeEvent).toBeNull();
  });

  it("시트에 없는 id의 활성 사건을 지울 때는 lastEventEndOn을 갱신하지 않는다", () => {
    const state = stateWith({
      rolledOn: "2026-12-13",
      activeEvent: { id: "gone", startOn: "2026-12-13", endOn: "2026-12-20" },
    });
    // random 1은 어떤 확률에도 걸리지 않아, 새로 굴린 사건과 섞이지 않는다.
    const next = rollDay(cold, state, TODAY, () => 1);
    expect(next.activeEvent).toBeNull();
    expect(next.lastEventEndOn).toBeNull();
  });

  it("진행 중인 사건이 있으면 굴리지 않고 날짜만 갱신한다", () => {
    const active = { id: "cold", startOn: "2026-12-13", endOn: "2026-12-16" };
    const random = () => {
      throw new Error("굴리면 안 됩니다");
    };
    const next = rollDay(cold, stateWith({ rolledOn: "2026-12-13", activeEvent: active }), TODAY, random);
    expect(next.activeEvent).toEqual(active);
    expect(next.rolledOn).toBe(TODAY);
  });

  it("밀린 날을 소급하지 않고 사건마다 오늘 몫만 굴린다", () => {
    const two = sheetWith({ id: "a" }, { id: "b" });
    let calls = 0;
    const next = rollDay(two, stateWith({ rolledOn: "2026-12-04" }), TODAY, () => {
      calls += 1;
      return 0.9;
    });
    expect(calls).toBe(2);
    expect(next.activeEvent).toBeNull();
  });

  it("둘 다 걸릴 값이어도 시트 순서상 첫 사건만 시작한다", () => {
    const two = sheetWith({ id: "a" }, { id: "b" });
    const next = rollDay(two, initialConditionState(), TODAY, () => 0);
    expect(next.activeEvent?.id).toBe("a");
  });
});

describe("isOverworkDay / overworkScore", () => {
  it("업무 시간 밖 턴 10 이상 또는 stress 60 이상이면 무리한 날이다", () => {
    expect(isOverworkDay({ date: TODAY, afterHoursTurns: 10, maxStress: 0 })).toBe(true);
    expect(isOverworkDay({ date: TODAY, afterHoursTurns: 9, maxStress: 59 })).toBe(false);
    expect(isOverworkDay({ date: TODAY, afterHoursTurns: 0, maxStress: 60 })).toBe(true);
  });

  it("오늘 요약은 세지 않는다", () => {
    const state = stateWith({
      days: [{ date: TODAY, afterHoursTurns: 10, maxStress: 0 }, ...overworkedDays(2)],
    });
    expect(overworkScore(state, TODAY)).toBeCloseTo(2 / 7);
  });
});

describe("recordUserTurn / recordStress", () => {
  it("오늘 요약을 만들고 업무 시간 밖이면 늘린다", () => {
    const first = recordUserTurn(initialConditionState(), TODAY, true);
    expect(first.days).toEqual([{ date: TODAY, afterHoursTurns: 1, maxStress: 0 }]);
    const second = recordUserTurn(first, TODAY, true);
    expect(second.days[0].afterHoursTurns).toBe(2);
    expect(recordUserTurn(second, TODAY, false).days[0].afterHoursTurns).toBe(2);
    expect(recordUserTurn(initialConditionState(), TODAY, false).days[0].afterHoursTurns).toBe(0);
  });

  it("바뀔 것이 없으면(오늘 요약이 있고 업무 시간 안) 같은 객체를 돌려준다", () => {
    const first = recordUserTurn(initialConditionState(), TODAY, true);
    expect(recordUserTurn(first, TODAY, false)).toBe(first);
  });

  it("8일을 넘은 요약은 버린다", () => {
    const state = stateWith({
      days: [
        { date: "2026-12-05", afterHoursTurns: 1, maxStress: 0 },
        { date: "2026-12-06", afterHoursTurns: 1, maxStress: 0 },
      ],
    });
    const next = recordUserTurn(state, TODAY, false);
    expect(next.days.map((day) => day.date)).toEqual(["2026-12-06", TODAY]);
  });

  it("오늘보다 뒤 날짜 요약(시계 역행)은 버린다", () => {
    const state = stateWith({
      days: [
        { date: "2026-12-15", afterHoursTurns: 1, maxStress: 0 },
        { date: "2026-12-13", afterHoursTurns: 1, maxStress: 0 },
      ],
    });
    const next = recordUserTurn(state, TODAY, false);
    expect(next.days.map((day) => day.date)).toEqual(["2026-12-13", TODAY]);
  });

  it("stress는 더 큰 값만 반영한다", () => {
    const first = recordStress(initialConditionState(), TODAY, 40);
    expect(first.days[0].maxStress).toBe(40);
    expect(recordStress(first, TODAY, 30)).toBe(first);
    expect(recordStress(first, TODAY, 70).days[0].maxStress).toBe(70);
  });
});

describe("parseConditionState", () => {
  it("정상 값은 그대로 읽는다", () => {
    const value = stateWith({
      rolledOn: TODAY,
      activeEvent: { id: "cold", startOn: TODAY, endOn: "2026-12-16" },
      lastEventEndOn: "2026-12-01",
      days: [{ date: TODAY, afterHoursTurns: 2, maxStress: 30 }],
    });
    expect(parseConditionState(JSON.parse(JSON.stringify(value)))).toEqual(value);
  });

  it.each<[string, Partial<Record<string, unknown>>]>([
    ["rolledOn 날짜 형식 아님", { rolledOn: "어제" }],
    ["rolledOn 없는 날짜", { rolledOn: "2026-02-30" }],
    ["lastEventEndOn 날짜 형식 아님", { lastEventEndOn: "2026-1-5" }],
    ["activeEvent.startOn 날짜 형식 아님", { activeEvent: { id: "cold", startOn: "x", endOn: TODAY } }],
    ["activeEvent.endOn 없는 날짜", { activeEvent: { id: "cold", startOn: TODAY, endOn: "2026-13-01" } }],
    ["activeEvent 시작이 끝보다 뒤", { activeEvent: { id: "cold", startOn: "2026-12-16", endOn: "2026-12-14" } }],
    ["activeEvent id 빈 문자열", { activeEvent: { id: "", startOn: TODAY, endOn: TODAY } }],
    ["days[].date 날짜 형식 아님", { days: [{ date: "오늘", afterHoursTurns: 0, maxStress: 0 }] }],
    ["afterHoursTurns 음수", { days: [{ date: TODAY, afterHoursTurns: -1, maxStress: 0 }] }],
    ["afterHoursTurns 소수", { days: [{ date: TODAY, afterHoursTurns: 1.5, maxStress: 0 }] }],
  ])("거부: %s", (_name, override) => {
    expect(parseConditionState({ ...initialConditionState(), ...override })).toBeUndefined();
  });

  it("maxStress는 유한수면 음수·소수도 받고 NaN·Infinity는 거부한다", () => {
    const withStress = (maxStress: unknown) => ({
      ...initialConditionState(),
      days: [{ date: TODAY, afterHoursTurns: 0, maxStress }],
    });
    expect(parseConditionState(withStress(-3.5))?.days[0].maxStress).toBe(-3.5);
    expect(parseConditionState(withStress(Number.POSITIVE_INFINITY))).toBeUndefined();
    expect(parseConditionState(JSON.parse(JSON.stringify(withStress(Number.NaN))))).toBeUndefined();
  });

  it("필드 누락이나 타입 오류는 undefined다", () => {
    const base = initialConditionState();
    expect(parseConditionState(null)).toBeUndefined();
    expect(parseConditionState({ ...base, version: 2 })).toBeUndefined();
    expect(parseConditionState({ ...base, rolledOn: 5 })).toBeUndefined();
    expect(parseConditionState({ ...base, activeEvent: { id: "x" } })).toBeUndefined();
    expect(parseConditionState({ ...base, days: [{ date: TODAY }] })).toBeUndefined();
    expect(parseConditionState({ version: 1, rolledOn: null })).toBeUndefined();
  });
});
