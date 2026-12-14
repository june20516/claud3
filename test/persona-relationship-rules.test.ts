import { describe, expect, it } from "vitest";
import {
  DEFAULT_RELATIONSHIP_RULES,
  applyRulesOverride,
  describeRuleChanges,
  describeRuleOverrides,
  linear,
  parseStoredRules,
  rulesFingerprint,
} from "../src/persona/relationship/rules.js";

const BASE = DEFAULT_RELATIONSHIP_RULES;

describe("applyRulesOverride", () => {
  it("빈 객체면 기본값과 같고 issue가 없다", () => {
    const result = applyRulesOverride(BASE, {});
    expect(result.rules).toEqual(BASE);
    expect(result.issues).toEqual([]);
  });

  it("객체는 깊이 병합하고 배열은 통째로 교체한다", () => {
    const merged = applyRulesOverride(BASE, { experience: { negativeFactor: 0.7 } }).rules;
    expect(merged.experience).toEqual({ ...BASE.experience, negativeFactor: 0.7 });
    expect(applyRulesOverride(BASE, { stages: [30, 60] }).rules.stages).toEqual([30, 60]);
    const events = applyRulesOverride(BASE, { sensitivity: { events: ["praise"] } }).rules;
    expect(events.sensitivity.events).toEqual(["praise"]);
  });

  it("base를 바꾸지 않는다", () => {
    applyRulesOverride(BASE, { stages: [30, 60], start: { intimacy: 50 } });
    expect(BASE.stages).toEqual([20, 45, 75]);
    expect(BASE.start.intimacy).toBe(10);
  });

  it("틀린 항목만 base 값으로 두고 나머지는 반영한다", () => {
    const { rules, issues } = applyRulesOverride(BASE, { start: { intimacy: 101, trust: 20 } });
    expect(rules.start).toEqual({ intimacy: 10, trust: 20 });
    expect(issues).toEqual([{ path: "start.intimacy", message: "0~100 범위의 수가 아닙니다" }]);
  });

  it.each([
    [{ stageDropMargin: 21 }, "stageDropMargin", "0~20"],
    [{ experience: { scale: 2.1 } }, "experience.scale", "0~2"],
    [{ experience: { negativeFactor: 1.1 } }, "experience.negativeFactor", "0~1"],
    [{ experience: { fullNegativeImportance: 0.5 } }, "experience.fullNegativeImportance", "1~4"],
    [{ dailyTogether: { trust: -6 } }, "dailyTogether.trust", "-5~5"],
    [{ dailyGainCap: 101 }, "dailyGainCap", "0~100"],
    [{ sensitivity: { trustToStressGain: { at0: 2.1 } } }, "sensitivity.trustToStressGain.at0", "0.5~2"],
    [{ dailyGainCap: "5" }, "dailyGainCap", "0~100"],
  ])("범위를 벗어난 값을 거부한다 %j", (override, path, range) => {
    const { rules, issues } = applyRulesOverride(BASE, override);
    expect(rules).toEqual(BASE);
    expect(issues).toEqual([{ path, message: `${range} 범위의 수가 아닙니다` }]);
  });

  it.each([[[45, 20]], [[]], [[0, 10]], [[20, 20]], [[1, 2, 3, 4, 5, 6, 7]]])(
    "잘못된 stages %j를 거부한다",
    (stages) => {
      const { rules, issues } = applyRulesOverride(BASE, { stages });
      expect(rules.stages).toEqual([20, 45, 75]);
      expect(issues).toEqual([
        { path: "stages", message: "1~100의 수 1~6개를 엄격히 오름차순으로 써야 합니다" },
      ]);
    },
  );

  it("알려지지 않은 이벤트 종류를 거부한다", () => {
    const { rules, issues } = applyRulesOverride(BASE, { sensitivity: { events: ["praise", "hug"] } });
    expect(rules.sensitivity.events).toEqual(BASE.sensitivity.events);
    expect(issues).toEqual([
      { path: "sensitivity.events", message: "알려진 기분 이벤트 종류가 아닙니다: hug" },
    ]);
  });

  it("같은 이벤트 종류를 두 번 쓰면 거부한다", () => {
    const { rules, issues } = applyRulesOverride(BASE, { sensitivity: { events: ["praise", "insult", "praise"] } });
    expect(rules.sensitivity.events).toEqual(BASE.sensitivity.events);
    expect(issues).toEqual([
      { path: "sensitivity.events", message: "같은 종류를 두 번 쓸 수 없습니다: praise" },
    ]);
  });

  it("빈 events 배열은 허용한다(관계 배율을 끈다)", () => {
    const { rules, issues } = applyRulesOverride(BASE, { sensitivity: { events: [] } });
    expect(issues).toEqual([]);
    expect(rules.sensitivity.events).toEqual([]);
  });

  it("기본 규칙은 배열까지 깊이 동결되어 있다", () => {
    expect(Object.isFrozen(DEFAULT_RELATIONSHIP_RULES)).toBe(true);
    expect(Object.isFrozen(DEFAULT_RELATIONSHIP_RULES.stages)).toBe(true);
    expect(Object.isFrozen(DEFAULT_RELATIONSHIP_RULES.sensitivity.events)).toBe(true);
    expect(Object.isFrozen(DEFAULT_RELATIONSHIP_RULES.sensitivity.trustToStressGain)).toBe(true);
  });

  it("userAction과 recall은 알려진 종류다", () => {
    const { rules, issues } = applyRulesOverride(BASE, { sensitivity: { events: ["userAction", "recall"] } });
    expect(issues).toEqual([]);
    expect(rules.sensitivity.events).toEqual(["userAction", "recall"]);
  });

  it("모르는 키는 알린다", () => {
    const { rules, issues } = applyRulesOverride(BASE, { foo: 1, experience: { bar: 2, scale: 1 } });
    expect(rules.experience.scale).toBe(1);
    expect(issues).toEqual([
      { path: "foo", message: "알 수 없는 항목입니다" },
      { path: "experience.bar", message: "알 수 없는 항목입니다" },
    ]);
  });

  it("중간 객체가 객체가 아니면 그 아래는 base다", () => {
    const { rules, issues } = applyRulesOverride(BASE, { experience: 3 });
    expect(rules).toEqual(BASE);
    expect(issues).toEqual([{ path: "experience", message: "객체가 아닙니다" }]);
  });

  it("루트가 배열이면 base 그대로 두고 알린다", () => {
    const { rules, issues } = applyRulesOverride(BASE, []);
    expect(rules).toEqual(BASE);
    expect(issues).toEqual([{ path: "", message: "객체가 아닙니다" }]);
  });

  it("전역 → 인격별로 층을 쌓으면 틀린 항목만 아래 층 값이 된다", () => {
    const global = applyRulesOverride(BASE, { stages: [10, 30] });
    const persona = applyRulesOverride(global.rules, { stages: [45, 20], experience: { scale: 1 } });
    expect(persona.rules.stages).toEqual([10, 30]);
    expect(persona.rules.experience.scale).toBe(1);
    expect(persona.issues.map((issue) => issue.path)).toEqual(["stages"]);
  });
});

describe("rulesFingerprint", () => {
  it("키 삽입 순서와 무관하다", () => {
    const reordered = {
      dailyGainCap: BASE.dailyGainCap,
      sensitivity: {
        events: BASE.sensitivity.events,
        intimacyToDopamineGain: { at100: 1.3, at0: 1 },
        trustToStressGain: BASE.sensitivity.trustToStressGain,
      },
      dailyTogether: BASE.dailyTogether,
      experience: BASE.experience,
      stageDropMargin: BASE.stageDropMargin,
      stages: BASE.stages,
      start: BASE.start,
    };
    expect(rulesFingerprint(reordered)).toBe(rulesFingerprint(BASE));
  });

  it("값이 다르면 다르다", () => {
    const other = applyRulesOverride(BASE, { dailyGainCap: 4 }).rules;
    expect(rulesFingerprint(other)).not.toBe(rulesFingerprint(BASE));
  });
});

describe("linear", () => {
  it("0과 100에서 끝값, 가운데에서 중간값", () => {
    const line = { at0: 1, at100: 0.7 };
    expect(linear(line, 0)).toBe(1);
    expect(linear(line, 100)).toBeCloseTo(0.7);
    expect(linear(line, 50)).toBeCloseTo(0.85);
  });
});

describe("parseStoredRules", () => {
  it("기본값은 그대로 돌려준다", () => {
    expect(parseStoredRules(JSON.parse(JSON.stringify(BASE)))).toEqual(BASE);
  });

  it("항목이 빠졌거나 범위 밖이면 undefined", () => {
    const { dailyGainCap: _removed, ...missing } = BASE;
    expect(parseStoredRules(missing)).toBeUndefined();
    expect(parseStoredRules({ ...BASE, dailyGainCap: 101 })).toBeUndefined();
    expect(parseStoredRules(3)).toBeUndefined();
  });
});

describe("규칙 문구", () => {
  it("바뀐 항목을 목록 순서대로 쓴다", () => {
    const after = applyRulesOverride(BASE, { stages: [20, 50, 80], experience: { negativeFactor: 0.7 } }).rules;
    expect(describeRuleChanges(BASE, after)).toEqual([
      "stages [20,45,75] → [20,50,80]",
      "experience.negativeFactor 0.5 → 0.7",
    ]);
  });

  it("기본값과 다른 항목만 쓴다", () => {
    expect(describeRuleOverrides(BASE)).toEqual([]);
    const rules = applyRulesOverride(BASE, { experience: { negativeFactor: 0.7 } }).rules;
    expect(describeRuleOverrides(rules)).toEqual(["experience.negativeFactor 0.7"]);
  });
});
