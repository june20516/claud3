import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildRecordPrompt, parseRecordOutput, RECORD_SCHEMA } from "../src/persona/memory/recordPrompt.js";
import type { RecordPromptInput } from "../src/persona/memory/recordPrompt.js";
import type { PersonaProfile } from "../src/persona/profile.js";

const PROFILE = JSON.parse(
  readFileSync(new URL("./fixtures/persona-rapi.json", import.meta.url), "utf8"),
) as PersonaProfile;

function input(overrides: Partial<RecordPromptInput> = {}): RecordPromptInput {
  return {
    profile: PROFILE,
    segment: { lines: ["사용자: 고마워, 잘했어", "⏺ Bash (성공)"], context: [], lastUuid: "m9", userInputs: 1 },
    mood: { moodReasons: ["칭찬"], moodDelta: { stress: -4, dopamine: 8 }, strongHints: [] },
    recentSummaries: [],
    ...overrides,
  };
}

const item = (summary: string, importance: unknown = 2) => ({ summary, feeling: "음.", importance });

describe("buildRecordPrompt", () => {
  it("인격, 구간, 기분 이유, 기준을 담는다", () => {
    const prompt = buildRecordPrompt(input());
    expect(prompt).toContain(PROFILE.displayName);
    expect(prompt).toContain(PROFILE.summary);
    expect(prompt).toContain("사용자: 고마워, 잘했어");
    expect(prompt).toContain("⏺ Bash (성공)");
    expect(prompt).toContain("칭찬");
    expect(prompt).toContain("기본값은 0개");
  });

  it("맥락은 있을 때만 참고용으로", () => {
    expect(buildRecordPrompt(input())).not.toContain("참고용");
    const withContext = buildRecordPrompt(input({ segment: { ...input().segment, context: ["사용자: 이전 얘기"] } }));
    expect(withContext).toContain("참고용");
    expect(withContext).toContain("사용자: 이전 얘기");
  });

  it("최근 요약은 있을 때만", () => {
    expect(buildRecordPrompt(input())).not.toContain("이미 기억하는 일");
    const withRecent = buildRecordPrompt(input({ recentSummaries: ["main이 바뀌어 있었다"] }));
    expect(withRecent).toContain("이미 기억하는 일");
    expect(withRecent).toContain("main이 바뀌어 있었다");
  });

  it("표시점이 있으면 강한 후보", () => {
    expect(buildRecordPrompt(input())).not.toContain("강한 후보");
    const strong = buildRecordPrompt(input({ mood: { ...input().mood, strongHints: ["극단 진입: 뜨거운 과열"] } }));
    expect(strong).toContain("강한 후보");
    expect(strong).toContain("극단 진입: 뜨거운 과열");
  });
});

describe("관계 변화", () => {
  it("프롬프트에 관계 변화 단락이 쓰는 법 뒤에 들어 있다", () => {
    const prompt = buildRecordPrompt(input());
    const block = [
      "## 관계 변화",
      "- intimacy(친밀도, −3~3 정수): 함께 한 일로 편해지거나 멀어진 정도. 예: 밤새 같이 버그를 잡음 +, 농담을 주고받음 +, 차갑게 대함 −.",
      "- trust(신뢰, −3~3 정수): 믿고 맡기거나 믿음이 깨진 정도. 예: 맡긴 일을 끝까지 해냄 +, 실수를 감싸 줌 +, 무시하거나 함부로 대함 −.",
      "- 대부분의 일은 0이다. 큰 값은 드물게.",
    ].join("\n");
    expect(prompt).toContain(block);
    expect(prompt.indexOf("## 관계 변화")).toBeGreaterThan(prompt.indexOf("## 쓰는 법"));
  });

  it("schema 항목에 intimacy·trust가 필수 정수(−3~3)로 있다", () => {
    const itemSchema = RECORD_SCHEMA.properties.experiences.items;
    const axis = { type: "integer", enum: [-3, -2, -1, 0, 1, 2, 3] };
    expect(itemSchema.properties.intimacy).toEqual(axis);
    expect(itemSchema.properties.trust).toEqual(axis);
    expect(itemSchema.required).toEqual(expect.arrayContaining(["intimacy", "trust"]));
  });

  it("축 값이 없거나 범위 밖이거나 정수가 아니면 그 축만 0이고 항목은 남는다", () => {
    const withAxes = (axes: Record<string, unknown>) => ({ experiences: [{ ...item("일"), ...axes }] });
    const relationshipOf = (axes: Record<string, unknown>) => parseRecordOutput(withAxes(axes))?.[0]?.relationship;
    expect(relationshipOf({})).toEqual({ intimacy: 0, trust: 0 });
    expect(relationshipOf({ intimacy: 4, trust: 1.5 })).toEqual({ intimacy: 0, trust: 0 });
    expect(relationshipOf({ intimacy: "2", trust: -3 })).toEqual({ intimacy: 0, trust: -3 });
    expect(relationshipOf({ intimacy: 3, trust: 2 })).toEqual({ intimacy: 3, trust: 2 });
  });
});

describe("parseRecordOutput", () => {
  it("빈 배열은 정상 결과", () => {
    expect(parseRecordOutput({ experiences: [] })).toEqual([]);
  });

  it("유효한 항목만 앞에서 3개", () => {
    const output = { experiences: [item("하나"), item("깨짐", 2.5), item("둘", 1), item("셋", 3), item("넷")] };
    expect(parseRecordOutput(output)?.map((entry) => entry.summary)).toEqual(["하나", "둘", "셋"]);
  });

  it("중요도가 정수 1~3이 아니거나 summary가 비면 버린다", () => {
    const output = { experiences: [item("영", 0), item("문자", "3"), item("  "), item("정상", 1)] };
    expect(parseRecordOutput(output)?.map((entry) => entry.summary)).toEqual(["정상"]);
  });

  it("긴 글은 자른다", () => {
    const [entry] = parseRecordOutput({ experiences: [{ summary: "가".repeat(150), feeling: "나".repeat(80), importance: 2 }] }) ?? [];
    expect(entry?.summary).toHaveLength(120);
    expect(entry?.feeling).toHaveLength(60);
  });

  it("자를 때 이모지를 반으로 자르지 않는다", () => {
    const [entry] = parseRecordOutput({ experiences: [{ summary: `${"가".repeat(119)}😀끝`, feeling: "음.", importance: 2 }] }) ?? [];
    expect(entry?.summary).toBe(`${"가".repeat(119)}😀`);
  });

  it("형식이 아예 틀리면 undefined", () => {
    expect(parseRecordOutput(null)).toBeUndefined();
    expect(parseRecordOutput({})).toBeUndefined();
    expect(parseRecordOutput({ experiences: "x" })).toBeUndefined();
  });

  it("schema는 최대 3개", () => {
    expect(JSON.stringify(RECORD_SCHEMA)).toContain('"maxItems":3');
  });
});
