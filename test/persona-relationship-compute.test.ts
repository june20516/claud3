import { describe, expect, it } from "vitest";
import { advanceSnapshot, entryDelta, recomputeSnapshot, stageFor } from "../src/persona/relationship/compute.js";
import { appendLedger, emptyRelationshipFile } from "../src/persona/relationship/ledger.js";
import type { RelationshipEntry, RelationshipFile } from "../src/persona/relationship/ledger.js";
import { DEFAULT_RELATIONSHIP_RULES } from "../src/persona/relationship/rules.js";
import type { RelationshipRules } from "../src/persona/relationship/rules.js";

const RULES = DEFAULT_RELATIONSHIP_RULES;

function at(day: number, hour = 10, minute = 0): string {
  return new Date(2026, 11, day, hour, minute).toISOString();
}

function entry(id: string, patch: Partial<RelationshipEntry> = {}): RelationshipEntry {
  return { id, at: at(14), importance: 2, intimacy: 0, trust: 0, ...patch };
}

function fileWith(
  entries: RelationshipEntry[],
  togetherDays: string[] = [],
  rules: RelationshipRules = RULES,
): RelationshipFile {
  return { ...emptyRelationshipFile(rules), entries, togetherDays };
}

function advanced(entries: RelationshipEntry[], togetherDays: string[] = [], rules: RelationshipRules = RULES) {
  return advanceSnapshot(fileWith(entries, togetherDays, rules));
}

describe("entryDelta", () => {
  it("중요도와 scale을 곱한다", () => {
    expect(entryDelta(entry("a", { intimacy: 3 }), RULES)).toEqual({ intimacy: 3, trust: 0 });
  });

  it("중요도가 낮은 음수는 negativeFactor를 곱한다", () => {
    expect(entryDelta(entry("a", { intimacy: -2 }), RULES).intimacy).toBe(-1);
  });

  it("fullNegativeImportance 이상이면 음수도 그대로다", () => {
    expect(entryDelta(entry("a", { importance: 3, trust: -2 }), RULES).trust).toBe(-3);
  });

  it("fullNegativeImportance가 4면 중요도 3의 음수도 줄어든다", () => {
    const rules = { ...RULES, experience: { ...RULES.experience, fullNegativeImportance: 4 } };
    expect(entryDelta(entry("a", { importance: 3, trust: -2 }), rules).trust).toBe(-1.5);
  });
});

describe("stageFor", () => {
  it("경계 이상이면 여러 단계를 한 번에 오른다", () => {
    expect(stageFor(50, 0, RULES)).toBe(2);
  });

  it("하향 여유 안에서는 단계를 유지한다", () => {
    expect(stageFor(19.9, 1, RULES)).toBe(1);
    expect(stageFor(14.9, 1, RULES)).toBe(0);
    expect(stageFor(19, 0, RULES)).toBe(0);
    expect(stageFor(20, 0, RULES)).toBe(1);
  });

  it("단계 수가 줄어든 규칙에서는 현재 단계를 줄여 계산한다", () => {
    const rules = { stages: [20, 45], stageDropMargin: 5 };
    expect(stageFor(80, 3, rules)).toBe(2);
    expect(stageFor(30, 3, rules)).toBe(1);
  });
});

describe("advanceSnapshot", () => {
  it("새 항목이 없으면 같은 객체를 돌려준다", () => {
    const file = fileWith([]);
    expect(advanceSnapshot(file)).toBe(file);
  });

  it("하루 상한을 넘는 양은 자르고, 음수는 자르지 않는다", () => {
    const gains = ["a", "b", "c"].map((id) => entry(id, { importance: 3, intimacy: 3 }));
    const first = advanced(gains);
    expect(first.snapshot.intimacy).toBe(15);
    expect(first.snapshot.gainsByDay).toEqual([{ date: "2026-12-14", intimacy: 5, trust: 0 }]);

    const second = advanceSnapshot(appendLedger(first, { entries: [entry("d", { intimacy: -2 })] }));
    expect(second.snapshot.intimacy).toBe(14);

    const third = advanceSnapshot(appendLedger(second, { days: ["2026-12-14"] }));
    expect(third.snapshot.intimacy).toBe(14);
  });

  it("23:59와 다음 날 00:01 항목은 각자 상한을 받는다", () => {
    const big = { importance: 3 as const, intimacy: 3 };
    const result = advanced([
      entry("a", { ...big, at: at(14, 23, 59) }),
      entry("b", { ...big, at: at(15, 0, 1) }),
    ]);
    expect(result.snapshot.intimacy).toBe(19);
  });

  it("신뢰 상한은 친밀도와 따로 센다", () => {
    const result = advanced([
      entry("a", { importance: 3, intimacy: 3, trust: 3 }),
      entry("b", { importance: 3, intimacy: 3, trust: 0 }),
      entry("c", { importance: 3, intimacy: 0, trust: 3 }),
    ]);
    expect(result.snapshot.intimacy).toBe(15);
    expect(result.snapshot.trust).toBe(15);
  });

  it("함께한 날은 dailyTogether를 더한다", () => {
    const result = advanced([], ["2026-12-14"]);
    expect(result.snapshot.intimacy).toBe(11);
    expect(result.snapshot.trust).toBe(10);
  });

  it("날짜 오름차순, 같은 날이면 함께한 날 먼저 반영하고 원장 길이만큼 센다", () => {
    const rules = { ...RULES, dailyGainCap: 1.5 };
    const result = advanced([entry("a", { intimacy: 3 })], ["2026-12-14"], rules);
    // 함께한 날 +1 먼저, 그다음 경험은 남은 0.5만 반영된다.
    expect(result.snapshot.intimacy).toBe(11.5);
    expect(result.snapshot.appliedEntries).toBe(1);
    expect(result.snapshot.appliedDays).toBe(1);

    const earlier = advanced([entry("b", { intimacy: 3, at: at(15) })], ["2026-12-10"]);
    expect(earlier.snapshot.gainsByDay.map((gain) => gain.date)).toEqual(["2026-12-10", "2026-12-15"]);
  });

  it("0~100으로 자른다", () => {
    const high = emptyRelationshipFile(RULES);
    const top = advanceSnapshot({
      ...high,
      snapshot: { ...high.snapshot, intimacy: 99 },
      entries: [entry("a", { importance: 3, intimacy: 3 })],
    });
    expect(top.snapshot.intimacy).toBe(100);

    const low = advanceSnapshot({
      ...high,
      snapshot: { ...high.snapshot, trust: 1 },
      entries: [entry("a", { importance: 3, trust: -2 })],
    });
    expect(low.snapshot.trust).toBe(0);
  });

  it("한 번에 여러 단계를 오른다", () => {
    const rules = { ...RULES, dailyGainCap: 100 };
    const entries = Array.from({ length: 9 }, (_, index) => entry(`e${index}`, { importance: 3, intimacy: 3 }));
    const result = advanced(entries, [], rules);
    expect(result.snapshot.intimacy).toBe(50.5);
    expect(result.snapshot.stage).toBe(2);
  });

  it("한 번에 올랐다 내려가도 항목마다 단계를 다시 정하고 제안 실패를 0으로 둔다", () => {
    const base = emptyRelationshipFile(RULES);
    const down = { importance: 3 as const, intimacy: -3 };
    const result = advanceSnapshot({
      ...base,
      stages: { ...base.stages, proposalFailures: 2 },
      snapshot: { ...base.snapshot, intimacy: 19 },
      entries: [entry("a", { importance: 3, intimacy: 3 }), entry("b", down), entry("c", down)],
    });
    expect(result.snapshot.intimacy).toBe(14.5);
    expect(result.snapshot.stage).toBe(0);
    expect(result.stages.proposalFailures).toBe(0);
  });

  it("원장 순서가 아니라 날짜 순서로 반영한다", () => {
    const base = emptyRelationshipFile(RULES);
    const result = advanceSnapshot({
      ...base,
      snapshot: { ...base.snapshot, intimacy: 99 },
      entries: [
        entry("late", { at: at(15), importance: 3, intimacy: 3 }),
        entry("early", { at: at(14), importance: 3, intimacy: -2 }),
      ],
    });
    // 날짜순: 99 → 96 → 100. 원장 순서였다면 99 → 100 → 97.
    expect(result.snapshot.intimacy).toBe(100);
  });

  it("같은 날짜·같은 종류는 원장 순서를 지킨다", () => {
    const base = emptyRelationshipFile(RULES);
    const result = advanceSnapshot({
      ...base,
      snapshot: { ...base.snapshot, intimacy: 99 },
      entries: [
        entry("up", { importance: 3, intimacy: 3 }),
        entry("down", { importance: 3, intimacy: -2 }),
      ],
    });
    // 원장 순서: 99 → 100(자름) → 97. 뒤집으면 96 → 100.
    expect(result.snapshot.intimacy).toBe(97);
  });

  it("단계가 오르면 제안 실패 횟수를 0으로 되돌린다", () => {
    const base = emptyRelationshipFile(RULES);
    const file = {
      ...base,
      stages: { ...base.stages, proposalFailures: 2 },
      snapshot: { ...base.snapshot, intimacy: 19 },
      entries: [entry("a", { intimacy: 3 })],
    };
    const risen = advanceSnapshot(file);
    expect(risen.snapshot.stage).toBe(1);
    expect(risen.stages.proposalFailures).toBe(0);

    const same = advanceSnapshot({ ...file, entries: [entry("a", { intimacy: 0 })] });
    expect(same.stages.proposalFailures).toBe(2);
  });

  it("gainsByDay는 가장 늦은 날짜에서 8일만 남긴다", () => {
    const days = Array.from({ length: 10 }, (_, index) => `2026-12-${String(index + 1).padStart(2, "0")}`);
    const result = advanced([], days);
    expect(result.snapshot.gainsByDay.map((gain) => gain.date)).toEqual(days.slice(2));
  });

  it("두 번에 나눠 반영한 결과는 처음부터 계산한 결과와 같다", () => {
    const entries = [
      entry("a", { at: at(10), importance: 3, intimacy: 3, trust: 1 }),
      entry("b", { at: at(10, 11), importance: 2, intimacy: -2, trust: 2 }),
      entry("c", { at: at(12), importance: 3, intimacy: 3, trust: -2 }),
      entry("d", { at: at(12, 12), importance: 3, intimacy: 3 }),
      entry("e", { at: at(14), importance: 1, intimacy: 3, trust: 3 }),
      entry("f", { at: at(14, 15), importance: 2, intimacy: -3, trust: -3 }),
    ];
    const days = ["2026-12-10", "2026-12-12", "2026-12-14"];

    const firstHalf = advanceSnapshot(
      appendLedger(emptyRelationshipFile(RULES), { entries: entries.slice(0, 3), days: days.slice(0, 2) }),
    );
    const incremental = advanceSnapshot(appendLedger(firstHalf, { entries: entries.slice(3), days: days.slice(2) }));

    const full = appendLedger(emptyRelationshipFile(RULES), { entries, days });
    expect(incremental.snapshot).toEqual(recomputeSnapshot(full, RULES));
  });
});

describe("recomputeSnapshot", () => {
  it("새 규칙으로 시작값·0단계에서 원장 전체를 다시 반영한다", () => {
    const file = advanced([entry("a", { importance: 3, intimacy: 3 })]);
    const rules = { ...RULES, start: { intimacy: 30, trust: 30 } };
    const snapshot = recomputeSnapshot(file, rules);
    expect(snapshot.intimacy).toBe(34.5);
    expect(snapshot.stage).toBe(1);
    expect(snapshot.rules).toEqual(rules);
  });
});
