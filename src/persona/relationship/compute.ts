import { addDays, localDateKey } from "../condition/dates.js";
import { CONDITION_GAIN_RANGE, RELATIONSHIP_GAIN_DAYS } from "../tuning.js";
import { pushHistory } from "./ledger.js";
import type { DayGain, RelationshipEntry, RelationshipFile, RelationshipSnapshot } from "./ledger.js";
import { describeRuleChanges, linear, rulesFingerprint } from "./rules.js";
import type { RelationshipRules } from "./rules.js";

export interface AxisValues {
  intimacy: number;
  trust: number;
}

type Axis = keyof AxisValues;

/** 반영할 항목 하나. 같은 날짜에서는 함께한 날이 경험보다 먼저다. */
interface PendingItem {
  date: string;
  /** 0 = 함께한 날, 1 = 경험. */
  order: 0 | 1;
  delta: AxisValues;
}

function axisDelta(value: number, entry: RelationshipEntry, rules: RelationshipRules): number {
  const delta = value * entry.importance * rules.experience.scale;
  const isMinor = entry.importance < rules.experience.fullNegativeImportance;
  return delta < 0 && isMinor ? delta * rules.experience.negativeFactor : delta;
}

/** 경험 하나가 두 축에 주는 반영량(하루 상한·0~100 자르기 전). */
export function entryDelta(entry: RelationshipEntry, rules: RelationshipRules): AxisValues {
  return {
    intimacy: axisDelta(entry.intimacy, entry, rules),
    trust: axisDelta(entry.trust, entry, rules),
  };
}

/** 현재 단계에서 시작해 경계를 넘으면 오르고, 경계 − 하향 여유 아래면 내려간다. */
export function stageFor(
  intimacy: number,
  current: number,
  rules: Pick<RelationshipRules, "stages" | "stageDropMargin">,
): number {
  const { stages, stageDropMargin } = rules;
  let stage = Math.min(current, stages.length);
  while (stage < stages.length && intimacy >= (stages[stage] as number)) stage += 1;
  while (stage > 0 && intimacy < (stages[stage - 1] as number) - stageDropMargin) stage -= 1;
  return stage;
}

function clampGauge(value: number): number {
  return Math.min(100, Math.max(0, value));
}

function pendingItems(file: RelationshipFile, rules: RelationshipRules): PendingItem[] {
  const { snapshot } = file;
  const entries = file.entries.slice(snapshot.appliedEntries).map(
    (entry): PendingItem => ({
      date: localDateKey(new Date(entry.at)),
      order: 1,
      delta: entryDelta(entry, rules),
    }),
  );
  const days = file.togetherDays.slice(snapshot.appliedDays).map(
    (date): PendingItem => ({ date, order: 0, delta: { ...rules.dailyTogether } }),
  );
  // Array.prototype.sort는 안정 정렬이라 같은 종류는 원장 순서가 유지된다.
  return [...days, ...entries].sort((a, b) => a.date.localeCompare(b.date) || a.order - b.order);
}

/** 오른 양만 하루 상한에 센다. 상한을 넘는 만큼은 잘라 낸다. */
function applyAxis(current: number, delta: number, alreadyGained: number, cap: number): { value: number; gained: number } {
  const allowed = delta > 0 ? Math.min(delta, Math.max(0, cap - alreadyGained)) : delta;
  return { value: clampGauge(current + allowed), gained: Math.max(0, allowed) };
}

/** 새 항목(`appliedEntries`·`appliedDays` 뒤)만 스냅샷에 반영한다. 새 항목이 없으면 같은 객체. */
export function advanceSnapshot(file: RelationshipFile): RelationshipFile {
  const { snapshot } = file;
  const { rules } = snapshot;
  const items = pendingItems(file, rules);
  if (items.length === 0) return file;

  const gains = new Map<string, DayGain>(snapshot.gainsByDay.map((gain) => [gain.date, { ...gain }]));
  let { intimacy, trust, stage } = snapshot;
  let proposalFailures = file.stages.proposalFailures;
  // 8일 창보다 오래된 날짜의 항목이 늦게 들어오면 그날 상한은 0부터 센다(spec이 8일만 보관).

  for (const item of items) {
    const gain = gains.get(item.date) ?? { date: item.date, intimacy: 0, trust: 0 };
    const nextIntimacy = applyAxis(intimacy, item.delta.intimacy, gain.intimacy, rules.dailyGainCap);
    const nextTrust = applyAxis(trust, item.delta.trust, gain.trust, rules.dailyGainCap);
    intimacy = nextIntimacy.value;
    trust = nextTrust.value;
    gains.set(item.date, {
      date: item.date,
      intimacy: gain.intimacy + nextIntimacy.gained,
      trust: gain.trust + nextTrust.gained,
    });
    const nextStage = stageFor(intimacy, stage, rules);
    if (nextStage > stage) proposalFailures = 0;
    stage = nextStage;
  }

  const latest = items.reduce((max, item) => (item.date > max ? item.date : max), "");
  const oldestKept = addDays(latest, -(RELATIONSHIP_GAIN_DAYS - 1));
  const gainsByDay = [...gains.values()]
    .filter((gain) => gain.date >= oldestKept)
    .sort((a, b) => a.date.localeCompare(b.date));

  const next: RelationshipSnapshot = {
    ...snapshot,
    intimacy,
    trust,
    stage,
    appliedEntries: file.entries.length,
    appliedDays: file.togetherDays.length,
    gainsByDay,
  };
  return { ...file, snapshot: next, stages: { ...file.stages, proposalFailures } };
}

/** 시작값·0단계에서 원장 전체를 규칙대로 다시 반영한 스냅샷. */
export function recomputeSnapshot(file: RelationshipFile, rules: RelationshipRules): RelationshipSnapshot {
  const fresh: RelationshipFile = {
    ...file,
    snapshot: {
      intimacy: rules.start.intimacy,
      trust: rules.start.trust,
      stage: 0,
      appliedEntries: 0,
      appliedDays: 0,
      gainsByDay: [],
      rules: structuredClone(rules),
    },
  };
  return advanceSnapshot(fresh).snapshot;
}

/**
 * 규칙이 바뀌었으면 snapshot.rules를 새 규칙으로 바꾸고, 지금 친밀도와 새 경계로 단계를 다시 정해 이력을 남긴다.
 * 규칙 변경은 수치 흔들림이 아니므로 하향 여유 없이 0단계에서 다시 오른다. 수치는 그대로이고,
 * 단계가 오르면 제안 실패 횟수를 0으로 되돌린다. 같으면 같은 객체.
 */
export function applyRulesChange(file: RelationshipFile, rules: RelationshipRules, now: Date): RelationshipFile {
  const before = file.snapshot.rules;
  if (rulesFingerprint(before) === rulesFingerprint(rules)) return file;
  const previousStage = file.snapshot.stage;
  const stage = stageFor(file.snapshot.intimacy, 0, { stages: rules.stages, stageDropMargin: 0 });
  const changed: RelationshipFile = {
    ...file,
    snapshot: { ...file.snapshot, stage, rules: structuredClone(rules) },
    stages: stage > previousStage ? { ...file.stages, proposalFailures: 0 } : file.stages,
  };
  const details = describeRuleChanges(before, rules);
  if (stage !== previousStage) details.push(`단계 ${previousStage} → ${stage}`);
  return pushHistory(changed, { at: now.toISOString(), kind: "rulesChanged", detail: details.join(", ") });
}

/** `"친밀도 52 → 47, 신뢰 38 → 38, 단계 2 → 2"`. 수치는 내림 정수. */
export function formatValueChange(before: RelationshipSnapshot, after: RelationshipSnapshot): string {
  return [
    `친밀도 ${Math.floor(before.intimacy)} → ${Math.floor(after.intimacy)}`,
    `신뢰 ${Math.floor(before.trust)} → ${Math.floor(after.trust)}`,
    `단계 ${before.stage} → ${after.stage}`,
  ].join(", ");
}

/** 스냅샷만 원장 전체로 다시 계산해 바꾸고 이력을 남긴다. 단계가 오르면 제안 실패 횟수를 0으로 되돌린다. */
export function recomputeFile(file: RelationshipFile, rules: RelationshipRules, now: Date): RelationshipFile {
  const snapshot = recomputeSnapshot(file, rules);
  const risen = snapshot.stage > file.snapshot.stage;
  const next: RelationshipFile = {
    ...file,
    snapshot,
    stages: risen ? { ...file.stages, proposalFailures: 0 } : file.stages,
  };
  return pushHistory(next, {
    at: now.toISOString(),
    kind: "recomputed",
    detail: formatValueChange(file.snapshot, snapshot),
  });
}

export interface GainPair {
  stressGain: number;
  dopamineGain: number;
}

/** 신뢰는 stress, 친밀도는 dopamine 증가 배율을 기울인다. */
export function relationshipGains(snapshot: RelationshipSnapshot): GainPair {
  const { trustToStressGain, intimacyToDopamineGain } = snapshot.rules.sensitivity;
  return {
    stressGain: linear(trustToStressGain, snapshot.trust),
    dopamineGain: linear(intimacyToDopamineGain, snapshot.intimacy),
  };
}

function clampGain(value: number): number {
  const [min, max] = CONDITION_GAIN_RANGE;
  return Math.min(max, Math.max(min, value));
}

/** 컨디션 배율과 관계 배율을 축별로 곱해 허용 범위로 자른다. */
export function combineGains(condition: GainPair, relationship: GainPair): GainPair {
  return {
    stressGain: clampGain(condition.stressGain * relationship.stressGain),
    dopamineGain: clampGain(condition.dopamineGain * relationship.dopamineGain),
  };
}
