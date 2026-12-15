import { isRecord } from "../guards.js";

/** 성장 초안을 만들지 정하는 기준. 파일로 바꿀 수 있다. */
export interface GrowthRules {
  /** 초안을 만들려면 필요한 기억 중요도 합 */
  minWeight: number;
  /** 한 번 확인한 뒤 다시 확인하기까지 최소 일수 */
  minDays: number;
  /** 초안 하나에 담을 수 있는 연산 수 */
  maxOps: number;
}

export interface GrowthRuleIssue {
  path: string;
  message: string;
}

export const DEFAULT_GROWTH_RULES: GrowthRules = Object.freeze({ minWeight: 12, minDays: 7, maxOps: 3 });

const RANGES: Record<keyof GrowthRules, { min: number; max: number }> = {
  minWeight: { min: 1, max: 200 },
  minDays: { min: 0, max: 365 },
  maxOps: { min: 1, max: 10 },
};

function isRuleKey(key: string): key is keyof GrowthRules {
  return Object.hasOwn(RANGES, key);
}

/** base 위에 override를 항목별로 얹는다. 틀린 항목은 base 값을 두고 issue로 알린다. */
export function applyGrowthRulesOverride(
  base: GrowthRules,
  override: unknown,
): { rules: GrowthRules; issues: GrowthRuleIssue[] } {
  const rules: GrowthRules = { ...base };
  const issues: GrowthRuleIssue[] = [];
  if (!isRecord(override)) {
    issues.push({ path: "", message: "객체가 아닙니다" });
    return { rules, issues };
  }
  for (const [key, value] of Object.entries(override)) {
    if (!isRuleKey(key)) {
      issues.push({ path: key, message: "알 수 없는 항목입니다" });
      continue;
    }
    const { min, max } = RANGES[key];
    if (typeof value === "number" && Number.isInteger(value) && value >= min && value <= max) {
      rules[key] = value;
    } else {
      issues.push({ path: key, message: `${min}~${max} 정수여야 합니다` });
    }
  }
  return { rules, issues };
}
