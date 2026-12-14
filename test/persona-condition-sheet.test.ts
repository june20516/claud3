import { describe, expect, it } from "vitest";
import {
  CONDITION_SHEET_DRAFT_SCHEMA,
  validateConditionSheet,
  validateConditionSheetDraft,
} from "../src/persona/condition/sheet.js";

interface EffectShape {
  baseline?: { stress: number; dopamine: number };
  stressGain?: number;
  dopamineGain?: number;
}

interface DraftShape {
  daily: Array<{ start: string; end: string; effect: EffectShape }>;
  weekdays: Record<string, EffectShape>;
  seasons: Array<{ months: number[]; effect: EffectShape }>;
  holidays: { eve?: EffectShape; day?: EffectShape; after?: EffectShape };
  cycles: Array<{ periodDays: number; amplitude: { stress: number; dopamine: number } }>;
  rareEvents: Array<{
    id: string;
    label: string;
    dailyChance: number;
    overworkFactor: number;
    durationDays: number[];
    effect: EffectShape;
  }>;
}

const makeEffect = (): EffectShape => ({ baseline: { stress: 5, dopamine: -5 }, stressGain: 1.2, dopamineGain: 0.8 });

function draft(): DraftShape {
  // 테스트가 값을 바꿔도 서로 영향이 없도록 효과 객체를 항목마다 새로 만든다.
  return {
    daily: [{ start: "07:00", end: "10:00", effect: makeEffect() }, { start: "22:00", end: "02:00", effect: { stressGain: 1.5 } }],
    weekdays: { "1": makeEffect(), "5": { dopamineGain: 1.3 } },
    seasons: [{ months: [12, 1, 2], effect: makeEffect() }],
    holidays: { eve: makeEffect(), day: makeEffect(), after: makeEffect() },
    cycles: [{ periodDays: 28, amplitude: { stress: 10, dopamine: 8 } }],
    rareEvents: [
      { id: "cold", label: "감기 기운", dailyChance: 0.05, overworkFactor: 2, durationDays: [1, 3], effect: makeEffect() },
    ],
  };
}

function sheet(): DraftShape & { version: number; persona: string; createdAt: string } {
  return { version: 1, persona: "yuri", createdAt: "2026-12-14T09:00:00.000Z", ...draft() };
}

function issuesOf(result: { ok: boolean; issues?: string[] }): string {
  return result.ok ? "" : (result.issues ?? []).join("\n");
}

describe("validateConditionSheetDraft", () => {
  it("정상 초안을 그대로 돌려준다", () => {
    const result = validateConditionSheetDraft(draft());
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value).toEqual(draft());
  });

  it("빈 배열·빈 객체만 있어도 통과한다", () => {
    const empty = { daily: [], weekdays: {}, seasons: [], holidays: {}, cycles: [], rareEvents: [] };
    const result = validateConditionSheetDraft(empty);
    expect(result.ok).toBe(true);
  });

  const cases: Array<[string, (d: DraftShape) => void, string]> = [
    ["기준점 축 41", (d) => { d.daily[0].effect.baseline = { stress: 41, dopamine: 0 }; }, "daily[0].effect.baseline.stress"],
    ["stressGain 2.1", (d) => { d.weekdays["1"] = { stressGain: 2.1 }; }, "weekdays.1.stressGain"],
    ["dailyChance 0.25", (d) => { d.rareEvents[0].dailyChance = 0.25; }, "rareEvents[0].dailyChance"],
    ["durationDays [3, 2]", (d) => { d.rareEvents[0].durationDays = [3, 2]; }, "rareEvents[0].durationDays"],
    ["durationDays [0, 1]", (d) => { d.rareEvents[0].durationDays = [0, 1]; }, "rareEvents[0].durationDays"],
    ["durationDays [1, 8]", (d) => { d.rareEvents[0].durationDays = [1, 8]; }, "rareEvents[0].durationDays"],
    ["rareEvents 6개", (d) => { d.rareEvents = Array.from({ length: 6 }, () => d.rareEvents[0]); }, "rareEvents"],
    ["cycles 3개", (d) => { d.cycles = Array.from({ length: 3 }, () => d.cycles[0]); }, "cycles"],
    ["daily 7개", (d) => { d.daily = Array.from({ length: 7 }, () => d.daily[0]); }, "daily"],
    ["seasons 5개", (d) => { d.seasons = Array.from({ length: 5 }, () => d.seasons[0]); }, "seasons"],
    ["months 13", (d) => { d.seasons[0].months = [13]; }, "seasons[0].months"],
    ["periodDays 1", (d) => { d.cycles[0].periodDays = 1; }, "cycles[0].periodDays"],
    ["진폭 21", (d) => { d.cycles[0].amplitude.stress = 21; }, "cycles[0].amplitude.stress"],
    ["label 21자", (d) => { d.rareEvents[0].label = "가".repeat(21); }, "rareEvents[0].label"],
    ["id Cold", (d) => { d.rareEvents[0].id = "Cold"; }, "rareEvents[0].id"],
    ["start 25:00", (d) => { d.daily[0].start = "25:00"; }, "daily[0].start"],
    ["start === end", (d) => { d.daily[0].end = d.daily[0].start; }, "daily[0]"],
    ["weekdays 키 7", (d) => { d.weekdays["7"] = makeEffect(); }, "weekdays.7"],
  ];

  it.each(cases)("거부: %s", (_name, mutate, path) => {
    const value = draft();
    mutate(value);
    const result = validateConditionSheetDraft(value);
    expect(result.ok).toBe(false);
    expect(issuesOf(result)).toContain(path);
  });

  it("rareEvents의 id가 중복되면 거부한다", () => {
    const value = draft();
    value.rareEvents = [value.rareEvents[0], { ...value.rareEvents[0] }];
    const result = validateConditionSheetDraft(value);
    expect(result.ok).toBe(false);
    expect(issuesOf(result)).toContain(`rareEvents[1].id: id가 중복됩니다: ${value.rareEvents[0].id}`);
  });

  it("루트가 배열이면 거부한다", () => {
    expect(validateConditionSheetDraft([]).ok).toBe(false);
  });

  it("모든 문제를 모아 돌려준다", () => {
    const value = draft();
    value.daily[0].start = "25:00";
    value.rareEvents[0].id = "Cold";
    const result = validateConditionSheetDraft(value);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues.length).toBeGreaterThanOrEqual(2);
  });
});

describe("validateConditionSheet", () => {
  it("정상 시트를 통과시킨다", () => {
    const result = validateConditionSheet(sheet());
    expect(issuesOf(result)).toBe("");
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value).toEqual(sheet());
  });

  it("version 2를 거부한다", () => {
    const result = validateConditionSheet({ ...sheet(), version: 2 });
    expect(result.ok).toBe(false);
    expect(issuesOf(result)).toContain("version");
  });

  it("createdAt이 날짜가 아니면 거부한다", () => {
    const result = validateConditionSheet({ ...sheet(), createdAt: "어제" });
    expect(result.ok).toBe(false);
    expect(issuesOf(result)).toContain("createdAt");
  });

  it("persona가 비어 있으면 거부한다", () => {
    expect(validateConditionSheet({ ...sheet(), persona: "" }).ok).toBe(false);
  });

  it("본문 문제도 경로와 함께 돌려준다", () => {
    const value = sheet();
    value.daily[0].effect.baseline = { stress: 41, dopamine: 0 };
    const result = validateConditionSheet(value);
    expect(result.ok).toBe(false);
    expect(issuesOf(result)).toContain("daily[0].effect.baseline.stress");
  });

  it("루트가 배열이면 거부한다", () => {
    expect(validateConditionSheet([]).ok).toBe(false);
  });
});

describe("CONDITION_SHEET_DRAFT_SCHEMA", () => {
  it("weekdays는 0~6 속성을 가진다", () => {
    const properties = CONDITION_SHEET_DRAFT_SCHEMA.properties as Record<string, { properties: Record<string, unknown> }>;
    expect(Object.keys(properties.weekdays.properties)).toEqual(["0", "1", "2", "3", "4", "5", "6"]);
    expect(Object.keys(properties)).not.toContain("version");
  });
});
