import { isRecord } from "../guards.js";
import type { UnknownRecord } from "../guards.js";
import type { MoodEventKind } from "../mood.js";
import { EVENT_DELTAS } from "../tuning.js";

export interface GainLine {
  at0: number;
  at100: number;
}

export interface RelationshipRules {
  start: { intimacy: number; trust: number };
  /** 단계 경계(친밀도). 1~100, 엄격히 오름차순, 1~6개. */
  stages: number[];
  stageDropMargin: number;
  experience: { scale: number; negativeFactor: number; fullNegativeImportance: number };
  dailyTogether: { intimacy: number; trust: number };
  dailyGainCap: number;
  sensitivity: {
    trustToStressGain: GainLine;
    intimacyToDopamineGain: GainLine;
    events: MoodEventKind[];
  };
}

export interface RuleIssue {
  path: string;
  message: string;
}

/** 객체·배열 안쪽까지 얼려, 기본 규칙을 실수로 바꾸지 못하게 한다. */
function deepFreeze<T extends object>(value: T): T {
  for (const child of Object.values(value)) {
    if (typeof child === "object" && child !== null) deepFreeze(child);
  }
  return Object.freeze(value);
}

export const DEFAULT_RELATIONSHIP_RULES: RelationshipRules = deepFreeze({
  start: { intimacy: 10, trust: 10 },
  stages: [20, 45, 75],
  stageDropMargin: 5,
  experience: { scale: 0.5, negativeFactor: 0.5, fullNegativeImportance: 3 },
  dailyTogether: { intimacy: 1, trust: 0 },
  dailyGainCap: 5,
  sensitivity: {
    trustToStressGain: { at0: 1, at100: 0.7 },
    intimacyToDopamineGain: { at0: 1, at100: 1.3 },
    events: ["praise", "insult", "repeatedPrompt", "userAction"],
  },
});

const KNOWN_EVENT_KINDS: readonly string[] = [...Object.keys(EVENT_DELTAS), "userAction", "recall"];
const STAGES_MESSAGE = "1~100의 수 1~6개를 엄격히 오름차순으로 써야 합니다";

/** 잎 항목 하나. 덮어쓰기·저장 검증·문구가 모두 이 목록을 돈다. */
interface Leaf {
  path: string;
  /** 값이 유효하면 정리한 값을, 아니면 거부 이유를 돌려준다. */
  check(value: unknown): { value: unknown } | { message: string };
  get(rules: RelationshipRules): unknown;
  set(rules: RelationshipRules, value: unknown): void;
}

function numberLeaf(
  path: string,
  min: number,
  max: number,
  get: (rules: RelationshipRules) => number,
  set: (rules: RelationshipRules, value: number) => void,
): Leaf {
  return {
    path,
    check: (value) =>
      typeof value === "number" && Number.isFinite(value) && value >= min && value <= max
        ? { value }
        : { message: `${min}~${max} 범위의 수가 아닙니다` },
    get,
    set: (rules, value) => set(rules, value as number),
  };
}

function isValidStages(value: unknown): value is number[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 6) return false;
  return value.every(
    (item, index) =>
      typeof item === "number" &&
      Number.isFinite(item) &&
      item >= 1 &&
      item <= 100 &&
      (index === 0 || item > (value[index - 1] as number)),
  );
}

const stagesLeaf: Leaf = {
  path: "stages",
  check: (value) => (isValidStages(value) ? { value: [...value] } : { message: STAGES_MESSAGE }),
  get: (rules) => rules.stages,
  set: (rules, value) => {
    rules.stages = value as number[];
  },
};

const eventsLeaf: Leaf = {
  path: "sensitivity.events",
  check: (value) => {
    if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
      return { message: "문자열 배열이 아닙니다" };
    }
    const kinds = value as string[];
    const unknownKind = kinds.find((item) => !KNOWN_EVENT_KINDS.includes(item));
    if (unknownKind !== undefined) return { message: `알려진 기분 이벤트 종류가 아닙니다: ${unknownKind}` };
    const repeated = kinds.find((item, index) => kinds.indexOf(item) !== index);
    if (repeated !== undefined) return { message: `같은 종류를 두 번 쓸 수 없습니다: ${repeated}` };
    return { value: [...value] };
  },
  get: (rules) => rules.sensitivity.events,
  set: (rules, value) => {
    rules.sensitivity.events = value as MoodEventKind[];
  },
};

const LEAVES: readonly Leaf[] = [
  numberLeaf("start.intimacy", 0, 100, (r) => r.start.intimacy, (r, v) => { r.start.intimacy = v; }),
  numberLeaf("start.trust", 0, 100, (r) => r.start.trust, (r, v) => { r.start.trust = v; }),
  stagesLeaf,
  numberLeaf("stageDropMargin", 0, 20, (r) => r.stageDropMargin, (r, v) => { r.stageDropMargin = v; }),
  numberLeaf("experience.scale", 0, 2, (r) => r.experience.scale, (r, v) => { r.experience.scale = v; }),
  numberLeaf("experience.negativeFactor", 0, 1, (r) => r.experience.negativeFactor, (r, v) => { r.experience.negativeFactor = v; }),
  numberLeaf("experience.fullNegativeImportance", 1, 4, (r) => r.experience.fullNegativeImportance, (r, v) => { r.experience.fullNegativeImportance = v; }),
  numberLeaf("dailyTogether.intimacy", -5, 5, (r) => r.dailyTogether.intimacy, (r, v) => { r.dailyTogether.intimacy = v; }),
  numberLeaf("dailyTogether.trust", -5, 5, (r) => r.dailyTogether.trust, (r, v) => { r.dailyTogether.trust = v; }),
  numberLeaf("dailyGainCap", 0, 100, (r) => r.dailyGainCap, (r, v) => { r.dailyGainCap = v; }),
  numberLeaf("sensitivity.trustToStressGain.at0", 0.5, 2, (r) => r.sensitivity.trustToStressGain.at0, (r, v) => { r.sensitivity.trustToStressGain.at0 = v; }),
  numberLeaf("sensitivity.trustToStressGain.at100", 0.5, 2, (r) => r.sensitivity.trustToStressGain.at100, (r, v) => { r.sensitivity.trustToStressGain.at100 = v; }),
  numberLeaf("sensitivity.intimacyToDopamineGain.at0", 0.5, 2, (r) => r.sensitivity.intimacyToDopamineGain.at0, (r, v) => { r.sensitivity.intimacyToDopamineGain.at0 = v; }),
  numberLeaf("sensitivity.intimacyToDopamineGain.at100", 0.5, 2, (r) => r.sensitivity.intimacyToDopamineGain.at100, (r, v) => { r.sensitivity.intimacyToDopamineGain.at100 = v; }),
  eventsLeaf,
];

const LEAF_PATHS = new Set(LEAVES.map((leaf) => leaf.path));
const GROUP_PATHS = new Set(
  LEAVES.flatMap((leaf) => {
    const parts = leaf.path.split(".");
    return parts.slice(1).map((_, index) => parts.slice(0, index + 1).join("."));
  }),
);

function cloneRules(rules: RelationshipRules): RelationshipRules {
  return structuredClone(rules);
}

/** 덮어쓰기 객체를 돌며 잎 값을 모으고, 모르는 키·객체가 아닌 중간 값은 issue로 남긴다. */
function collectOverrides(
  node: UnknownRecord,
  prefix: string,
  found: Map<string, unknown>,
  issues: RuleIssue[],
): void {
  for (const [key, value] of Object.entries(node)) {
    const path = prefix === "" ? key : `${prefix}.${key}`;
    if (LEAF_PATHS.has(path)) {
      found.set(path, value);
    } else if (GROUP_PATHS.has(path)) {
      if (isRecord(value)) collectOverrides(value, path, found, issues);
      else issues.push({ path, message: "객체가 아닙니다" });
    } else {
      issues.push({ path, message: "알 수 없는 항목입니다" });
    }
  }
}

/** base 위에 override를 항목별로 얹는다. 틀린 항목은 base 값을 두고 issue로 알린다. */
export function applyRulesOverride(
  base: RelationshipRules,
  override: unknown,
): { rules: RelationshipRules; issues: RuleIssue[] } {
  const rules = cloneRules(base);
  const issues: RuleIssue[] = [];
  if (!isRecord(override)) {
    issues.push({ path: "", message: "객체가 아닙니다" });
    return { rules, issues };
  }
  const found = new Map<string, unknown>();
  collectOverrides(override, "", found, issues);
  for (const leaf of LEAVES) {
    if (!found.has(leaf.path)) continue;
    const checked = leaf.check(found.get(leaf.path));
    if ("message" in checked) issues.push({ path: leaf.path, message: checked.message });
    else leaf.set(rules, checked.value);
  }
  return { rules, issues };
}

function hasLeaf(value: UnknownRecord, path: string): boolean {
  let node: unknown = value;
  for (const key of path.split(".")) {
    if (!isRecord(node) || !(key in node)) return false;
    node = node[key];
  }
  return true;
}

/** 저장된 규칙. 모든 항목이 있고 모두 유효할 때만 돌려준다. */
export function parseStoredRules(value: unknown): RelationshipRules | undefined {
  if (!isRecord(value)) return undefined;
  if (!LEAVES.every((leaf) => hasLeaf(value, leaf.path))) return undefined;
  const { rules, issues } = applyRulesOverride(DEFAULT_RELATIONSHIP_RULES, value);
  return issues.length === 0 ? rules : undefined;
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, sortKeys(value[key])]),
  );
}

/** 키를 정렬한 JSON. 스냅샷에 적힌 규칙과 비교한다. */
export function rulesFingerprint(rules: RelationshipRules): string {
  return JSON.stringify(sortKeys(rules));
}

/** `at0 + (at100 − at0) × value / 100`. */
export function linear(line: GainLine, value: number): number {
  return line.at0 + ((line.at100 - line.at0) * value) / 100;
}

function formatValue(value: unknown): string {
  return Array.isArray(value) ? JSON.stringify(value) : String(value);
}

/** 바뀐 항목을 `"experience.negativeFactor 0.5 → 0.7"` 꼴로 쓴다. */
export function describeRuleChanges(before: RelationshipRules, after: RelationshipRules): string[] {
  return LEAVES.filter((leaf) => formatValue(leaf.get(before)) !== formatValue(leaf.get(after))).map(
    (leaf) => `${leaf.path} ${formatValue(leaf.get(before))} → ${formatValue(leaf.get(after))}`,
  );
}

/** 기본값과 다른 항목을 `"experience.negativeFactor 0.7"` 꼴로 쓴다. */
export function describeRuleOverrides(rules: RelationshipRules): string[] {
  return LEAVES.filter(
    (leaf) => formatValue(leaf.get(rules)) !== formatValue(leaf.get(DEFAULT_RELATIONSHIP_RULES)),
  ).map((leaf) => `${leaf.path} ${formatValue(leaf.get(rules))}`);
}
