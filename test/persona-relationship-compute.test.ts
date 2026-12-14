import { describe, expect, it } from "vitest";
import {
  advanceSnapshot,
  applyRulesChange,
  combineGains,
  entryDelta,
  formatValueChange,
  recomputeFile,
  recomputeSnapshot,
  relationshipGains,
  stageFor,
} from "../src/persona/relationship/compute.js";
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

const NOW = new Date(2026, 11, 14, 12, 0);

function withNegative(factor: number): RelationshipRules {
  return { ...RULES, experience: { ...RULES.experience, negativeFactor: factor } };
}

describe("applyRulesChange", () => {
  const base = advanced([
    entry("a", { importance: 3, intimacy: 3 }),
    entry("b", { importance: 2, intimacy: -3, trust: -2 }),
  ]);

  it("snapshot.rules를 바꾸고 수치는 그대로 두며 이력을 남긴다", () => {
    const changed = applyRulesChange(base, withNegative(0.7), NOW);
    expect(changed.snapshot.rules).toEqual(withNegative(0.7));
    expect(changed.snapshot.intimacy).toBe(base.snapshot.intimacy);
    expect(changed.snapshot.trust).toBe(base.snapshot.trust);
    expect(changed.snapshot.appliedEntries).toBe(base.snapshot.appliedEntries);
    expect(changed.snapshot.appliedDays).toBe(base.snapshot.appliedDays);
    expect(changed.history.at(-1)).toEqual({
      at: NOW.toISOString(),
      kind: "rulesChanged",
      detail: "experience.negativeFactor 0.5 → 0.7",
    });
  });

  it("바뀐 항목이 여럿이면 쉼표로 잇는다", () => {
    const rules = { ...withNegative(0.7), dailyGainCap: 4 };
    expect(applyRulesChange(base, rules, NOW).history.at(-1)?.detail).toBe(
      "experience.negativeFactor 0.5 → 0.7, dailyGainCap 5 → 4",
    );
  });

  it("같은 규칙이면 같은 객체이고 이력도 없다", () => {
    const same = applyRulesChange(base, structuredClone(RULES), NOW);
    expect(same).toBe(base);
    expect(same.history).toEqual([]);
  });

  function withStages(stages: number[], rules: RelationshipRules = RULES): RelationshipRules {
    return { ...structuredClone(rules), stages };
  }

  function fileAt(intimacy: number, stage: number, rules: RelationshipRules = RULES, proposalFailures = 0): RelationshipFile {
    const file = emptyRelationshipFile(rules);
    return {
      ...file,
      snapshot: { ...file.snapshot, intimacy, trust: 30, stage },
      stages: { ...file.stages, proposalFailures },
    };
  }

  it("단계와 무관한 규칙만 바뀌면 하향 여유 구간 안의 단계도 그대로다", () => {
    // 42는 경계 45 아래지만 45 − 여유 5 = 40 이상이라 2단계에 머문다.
    const changed = applyRulesChange(fileAt(42, 2), withNegative(0.7), NOW);
    expect(changed.snapshot.stage).toBe(2);
    expect(changed.history.at(-1)?.detail).toBe("experience.negativeFactor 0.5 → 0.7");
  });

  it("단계 수가 줄면 새 경계로 단계를 다시 정하고 수치는 그대로 둔다", () => {
    const changed = applyRulesChange(fileAt(80, 3), withStages([20, 45]), NOW);
    expect(changed.snapshot.stage).toBe(2);
    expect(changed.snapshot.intimacy).toBe(80);
    expect(changed.snapshot.trust).toBe(30);
  });

  it("경계가 옮겨 가면 지금 친밀도로 단계를 다시 정한다", () => {
    const before = withStages([12, 45, 75]);
    const changed = applyRulesChange(fileAt(40, 2, before), withStages([30, 60, 90]), NOW);
    expect(changed.snapshot.stage).toBe(1);
  });

  it("새 경계에도 하향 여유를 적용한다", () => {
    // 58은 새 경계 60 아래지만 60 − 여유 5 = 55 이상이라 2단계에 머문다.
    const changed = applyRulesChange(fileAt(58, 2), withStages([20, 60, 90]), NOW);
    expect(changed.snapshot.stage).toBe(2);
  });

  it("경계를 낮춰 단계가 오르면 제안 실패 횟수를 0으로 되돌린다", () => {
    const changed = applyRulesChange(fileAt(40, 1, RULES, 3), withStages([20, 30, 75]), NOW);
    expect(changed.snapshot.stage).toBe(2);
    expect(changed.stages.proposalFailures).toBe(0);
  });

  it("단계가 오르지 않으면 제안 실패 횟수를 그대로 둔다", () => {
    const changed = applyRulesChange(fileAt(40, 1, RULES, 3), withNegative(0.7), NOW);
    expect(changed.snapshot.stage).toBe(1);
    expect(changed.stages.proposalFailures).toBe(3);
  });

  it("단계가 바뀌면 이력 detail에 단계 변화를 덧붙인다", () => {
    const changed = applyRulesChange(fileAt(80, 3), withStages([20, 45]), NOW);
    expect(changed.history.at(-1)?.detail).toBe("stages [20,45,75] → [20,45], 단계 3 → 2");
  });
});

describe("formatValueChange", () => {
  it("내림한 정수로 전후를 보인다", () => {
    const before = { ...advanced([]).snapshot, intimacy: 52.7, trust: 38, stage: 2 };
    const after = { ...before, intimacy: 47.2, trust: 38.9 };
    expect(formatValueChange(before, after)).toBe("친밀도 52 → 47, 신뢰 38 → 38, 단계 2 → 2");
  });
});

describe("recomputeFile", () => {
  const entries = [
    entry("a", { at: at(12), importance: 3, intimacy: 3 }),
    entry("b", { at: at(13), importance: 2, intimacy: -3, trust: -2 }),
  ];
  const changed = applyRulesChange(advanced(entries), withNegative(0.7), NOW);

  it("현재 규칙으로 원장 전체를 다시 계산해 스냅샷을 바꾸고 이력을 남긴다", () => {
    const rules = withNegative(0.7);
    const result = recomputeFile(changed, rules, NOW);
    expect(result.snapshot).toEqual(recomputeSnapshot(changed, rules));
    expect(result.snapshot.intimacy).not.toBe(changed.snapshot.intimacy);
    expect(result.history.at(-1)).toEqual({
      at: NOW.toISOString(),
      kind: "recomputed",
      detail: formatValueChange(changed.snapshot, result.snapshot),
    });
    expect(result.entries).toBe(changed.entries);
  });

  it("확정·대기 서술은 그대로 둔다", () => {
    const approvedStages = [{ stage: 1, text: "t", approvedAt: "2026-12-02T00:00:00.000Z", evidence: ["m1"] }];
    const pending = { stage: 2, text: "p", evidence: ["m2"], createdAt: "2026-12-03T00:00:00.000Z", request: null };
    const withStages = { ...changed, stages: { ...changed.stages, approved: approvedStages, pending } };
    const result = recomputeFile(withStages, withNegative(0.7), NOW);
    expect(result.stages.approved).toBe(approvedStages);
    expect(result.stages.pending).toBe(pending);
  });

  it("단계가 오르면 proposalFailures를 0으로 되돌린다", () => {
    const stuck = { ...changed, stages: { ...changed.stages, proposalFailures: 2 } };
    const rules = { ...withNegative(0.7), start: { intimacy: 30, trust: 30 } };
    expect(recomputeFile(stuck, rules, NOW).stages.proposalFailures).toBe(0);
  });

  it("단계가 오르지 않으면 proposalFailures를 그대로 둔다", () => {
    const stuck = { ...changed, stages: { ...changed.stages, proposalFailures: 2 } };
    expect(recomputeFile(stuck, withNegative(0.7), NOW).stages.proposalFailures).toBe(2);
  });
});

describe("relationshipGains", () => {
  const snapshotWith = (intimacy: number, trust: number) => ({ ...advanced([]).snapshot, intimacy, trust });

  it("신뢰로 stress, 친밀도로 dopamine 배율을 정한다", () => {
    expect(relationshipGains(snapshotWith(0, 0))).toEqual({ stressGain: 1, dopamineGain: 1 });
    expect(relationshipGains(snapshotWith(0, 100)).stressGain).toBeCloseTo(0.7);
    expect(relationshipGains(snapshotWith(100, 0)).dopamineGain).toBeCloseTo(1.3);
  });
});

describe("combineGains", () => {
  it("축별로 곱해 CONDITION_GAIN_RANGE로 자른다", () => {
    expect(
      combineGains({ stressGain: 1.8, dopamineGain: 0.5 }, { stressGain: 1.2, dopamineGain: 0.7 }),
    ).toEqual({ stressGain: 2, dopamineGain: 0.5 });
  });

  it("범위 안이면 곱한 값 그대로다", () => {
    const result = combineGains({ stressGain: 1.2, dopamineGain: 1 }, { stressGain: 0.7, dopamineGain: 1.3 });
    expect(result.stressGain).toBeCloseTo(0.84);
    expect(result.dopamineGain).toBeCloseTo(1.3);
  });
});
