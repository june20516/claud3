import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  applyOps,
  canonicalJson,
  describeOp,
  pathLabel,
  readList,
  readText,
  sameItem,
  validateProposedOps,
} from "../src/persona/growth/changes.js";
import type { ChangeOp, ListPath, TextPath } from "../src/persona/growth/changes.js";
import { validateProfile } from "../src/persona/profile.js";
import type { PersonaProfile } from "../src/persona/profile.js";

function loadProfile(): PersonaProfile {
  const raw: unknown = JSON.parse(readFileSync(new URL("./fixtures/persona-rapi.json", import.meta.url), "utf8"));
  const result = validateProfile(raw);
  if (!result.ok) {
    throw new Error("fixture invalid");
  }
  return result.profile;
}

function withSummary(profile: PersonaProfile, summary: string): PersonaProfile {
  return { ...profile, summary };
}

function errorsOf(raw: unknown, profile = loadProfile()): string[] {
  const result = validateProposedOps([raw], profile, profile, 3);
  expect(result.ops).toEqual([]);
  return result.errors;
}

describe("pathLabel", () => {
  it("경로를 한국어 이름으로 바꾼다", () => {
    expect(pathLabel("summary")).toBe("소개");
    expect(pathLabel("directions.calm.normal.tendency")).toBe("평온 성향");
    expect(pathLabel("directions.hot.extreme.tendency")).toBe("뜨거운 과열 극단 성향");
    expect(pathLabel("speechExamples")).toBe("말투 예시");
    expect(pathLabel("catchphrases")).toBe("말버릇");
    expect(pathLabel("avoid")).toBe("피할 표현");
    expect(pathLabel("reactions")).toBe("반응");
    expect(pathLabel("directions.sunken.normal.examples")).toBe("가라앉음 보통 예시");
    expect(pathLabel("directions.calm.normal.examples")).toBe("평온 예시");
  });
});

describe("describeOp", () => {
  it("set·add·remove 문장을 만든다", () => {
    expect(describeOp({ op: "set", path: "summary", before: "A", after: "B", base: "A" })).toBe('소개: "A" → "B"');
    expect(describeOp({ op: "add", path: "catchphrases", item: "…그러니까요." })).toBe('말버릇 추가: "…그러니까요."');
    expect(describeOp({ op: "remove", path: "avoid", item: "욕설" })).toBe('피할 표현 삭제: "욕설"');
  });

  it("예시 항목은 행동과 대사를 붙인다", () => {
    const op: ChangeOp = { op: "add", path: "directions.calm.normal.examples", item: { line: "네.", action: "(끄덕)" } };
    expect(describeOp(op)).toBe('평온 예시 추가: "(끄덕) 네."');
  });

  it("반응 항목은 키워드와 수치를 보인다", () => {
    const op: ChangeOp = {
      op: "add",
      path: "reactions",
      item: { keywords: ["츄르", "간식"], stress: -20, dopamine: 25, note: "말은 안 해도 좋아함" },
    };
    expect(describeOp(op)).toBe("반응 추가: [츄르, 간식] stress −20, dopamine +25 — 말은 안 해도 좋아함");
  });
});

describe("canonicalJson·sameItem", () => {
  it("키 순서를 무시한다", () => {
    expect(canonicalJson({ b: 1, a: [{ d: 1, c: 2 }] })).toBe(canonicalJson({ a: [{ c: 2, d: 1 }], b: 1 }));
    expect(sameItem({ action: "x", line: "y" }, { line: "y", action: "x" })).toBe(true);
    expect(sameItem({ line: "y" }, { line: "z" })).toBe(false);
    expect(sameItem("a", "a")).toBe(true);
  });
});

describe("validateProposedOps 거부", () => {
  it.each(["name", "directions.calm.extreme.tendency", "__proto__", "speechLevel", "directions.calm.normal"])(
    "바꿀 수 없는 경로 %s",
    (path) => {
      expect(errorsOf({ op: "set", path, after: "x" })).toEqual(["ops[0].path: 바꿀 수 없는 경로입니다"]);
    },
  );

  it("알 수 없는 op", () => {
    expect(errorsOf({ op: "move", path: "summary" })).toEqual(["ops[0].op: set·add·remove 중 하나여야 합니다"]);
  });

  it.each([undefined, 3, "", "   "])("set after가 비어 있거나 문자열 아님 %j", (after) => {
    expect(errorsOf({ op: "set", path: "summary", after })).toEqual([
      "ops[0].after: 비어 있지 않은 문자열이어야 합니다",
    ]);
  });

  it("글자 수 제한", () => {
    expect(errorsOf({ op: "set", path: "summary", after: "가".repeat(201) })).toEqual([
      "ops[0].after: 200자를 넘습니다",
    ]);
    expect(errorsOf({ op: "set", path: "directions.hot.normal.tendency", after: "가".repeat(101) })).toEqual([
      "ops[0].after: 100자를 넘습니다",
    ]);
  });

  it("경계 글자 수는 통과한다", () => {
    const profile = loadProfile();
    const result = validateProposedOps(
      [
        { op: "set", path: "summary", after: "😀".repeat(200) },
        { op: "set", path: "directions.hot.normal.tendency", after: "가".repeat(100) },
      ],
      profile,
      profile,
      3,
    );
    expect(result.errors).toEqual([]);
    expect(result.ops).toHaveLength(2);
  });

  it("항목 형식", () => {
    expect(errorsOf({ op: "add", path: "catchphrases", item: { a: 1 } })).toEqual(["ops[0].item: 문자열이어야 합니다"]);
    expect(errorsOf({ op: "add", path: "catchphrases", item: "가".repeat(101) })).toEqual([
      "ops[0].item: 100자를 넘습니다",
    ]);
    expect(errorsOf({ op: "add", path: "directions.calm.normal.examples", item: { action: "(웃음)" } })).toEqual([
      "ops[0].item: { line, action } 형식이어야 합니다",
    ]);
    expect(
      errorsOf({ op: "add", path: "directions.calm.normal.examples", item: { line: "가".repeat(101), action: "" } }),
    ).toEqual(["ops[0].item: 100자를 넘습니다"]);
  });

  it("반응 형식", () => {
    const item = { keywords: ["a"], stress: 999, dopamine: 0, note: "" };
    expect(errorsOf({ op: "add", path: "reactions", item })).toEqual(["ops[0].item: 반응 형식이 맞지 않습니다"]);
    expect(errorsOf({ op: "add", path: "reactions", item: { ...item, stress: 0, keywords: [] } })).toEqual([
      "ops[0].item: 반응 형식이 맞지 않습니다",
    ]);
    expect(errorsOf({ op: "add", path: "reactions", item: { ...item, stress: 0, note: "가".repeat(101) } })).toEqual([
      "ops[0].item: 100자를 넘습니다",
    ]);
  });

  it("중복 add·없는 remove·같은 값 set", () => {
    const profile = loadProfile();
    const existing = profile.catchphrases[0] as string;
    expect(errorsOf({ op: "add", path: "catchphrases", item: existing }, profile)).toEqual([
      "ops[0].item: 이미 있는 항목입니다",
    ]);
    expect(errorsOf({ op: "remove", path: "catchphrases", item: "없는말버릇" }, profile)).toEqual([
      "ops[0].item: 없는 항목입니다",
    ]);
    expect(errorsOf({ op: "set", path: "summary", after: `  ${profile.summary} ` }, profile)).toEqual([
      "ops[0].after: 지금 값과 같습니다",
    ]);
  });

  it("객체가 아닌 연산", () => {
    expect(errorsOf("x")).toEqual(["ops[0]: 객체여야 합니다"]);
    expect(errorsOf(null)).toEqual(["ops[0]: 객체여야 합니다"]);
    expect(errorsOf([1])).toEqual(["ops[0]: 객체여야 합니다"]);
  });

  it("같은 경로 set 두 개", () => {
    const profile = loadProfile();
    const result = validateProposedOps(
      [
        { op: "set", path: "summary", after: "하나" },
        { op: "set", path: "summary", after: "둘" },
      ],
      profile,
      profile,
      3,
    );
    expect(result.ops).toHaveLength(1);
    expect(result.errors).toEqual(["ops[1].path: 같은 경로를 두 번 바꿀 수 없습니다"]);
  });

  it("maxOps를 넘는 유효한 연산은 오류", () => {
    const profile = loadProfile();
    const raw = ["a", "b", "c", "d"].map((item) => ({ op: "add", path: "catchphrases", item: `새-${item}` }));
    const result = validateProposedOps(raw, profile, profile, 3);
    expect(result.ops).toHaveLength(3);
    expect(result.errors).toEqual(["ops[3]: 한 번에 3개까지 바꿀 수 있습니다"]);
  });

  it("유효한 연산만 입력 순서대로 남기고 나머지는 오류로 모은다", () => {
    const profile = loadProfile();
    const result = validateProposedOps(
      [
        { op: "add", path: "catchphrases", item: "새말" },
        { op: "set", path: "name", after: "x" },
        { op: "add", path: "avoid", item: "새금지" },
      ],
      profile,
      profile,
      3,
    );
    expect(result.ops.map((op) => op.path)).toEqual(["catchphrases", "avoid"]);
    expect(result.errors).toEqual(["ops[1].path: 바꿀 수 없는 경로입니다"]);
  });
});

describe("validateProposedOps 묶음 안 누적", () => {
  it("add로 생긴 항목을 같은 묶음의 remove가 찾는다", () => {
    const profile = loadProfile();
    const result = validateProposedOps(
      [
        { op: "add", path: "catchphrases", item: "새말-X" },
        { op: "remove", path: "catchphrases", item: "새말-X" },
      ],
      profile,
      profile,
      3,
    );
    expect(result.errors).toEqual([]);
    expect(result.ops.map((op) => op.op)).toEqual(["add", "remove"]);
  });

  it("같은 항목 add 두 번이면 둘째가 거부된다", () => {
    const profile = loadProfile();
    const result = validateProposedOps(
      [
        { op: "add", path: "catchphrases", item: "새말-X" },
        { op: "add", path: "catchphrases", item: "새말-X" },
      ],
      profile,
      profile,
      3,
    );
    expect(result.ops).toHaveLength(1);
    expect(result.errors).toEqual(["ops[1].item: 이미 있는 항목입니다"]);
  });
});

describe("validateProposedOps 채우기", () => {
  it("set에 before(current)와 base(원본)를 채우고 앞뒤 공백을 자른다", () => {
    const original = withSummary(loadProfile(), "A");
    const current = withSummary(original, "B");
    const result = validateProposedOps([{ op: "set", path: "summary", after: "  C \n" }], current, original, 3);
    expect(result.errors).toEqual([]);
    expect(result.ops).toEqual([{ op: "set", path: "summary", before: "B", after: "C", base: "A" }]);
  });

  it("인격이 낸 before·base는 무시한다", () => {
    const original = withSummary(loadProfile(), "A");
    const result = validateProposedOps(
      [{ op: "set", path: "summary", after: "C", before: "가짜", base: "가짜" }],
      original,
      original,
      3,
    );
    expect(result.ops).toEqual([{ op: "set", path: "summary", before: "A", after: "C", base: "A" }]);
  });

  it("키 순서가 다른 항목도 remove가 찾는다", () => {
    const profile = loadProfile();
    const example = profile.directions.calm.normal.examples[0];
    if (!example) {
      throw new Error("fixture에 평온 예시가 필요합니다");
    }
    const reordered = { action: example.action, line: example.line };
    const result = validateProposedOps(
      [{ op: "remove", path: "directions.calm.normal.examples", item: reordered }],
      profile,
      profile,
      3,
    );
    expect(result.errors).toEqual([]);
    expect(result.ops).toHaveLength(1);
  });

  it("문자열 항목은 앞뒤 공백을 자른다", () => {
    const profile = loadProfile();
    const result = validateProposedOps([{ op: "add", path: "catchphrases", item: "  새말 " }], profile, profile, 3);
    expect(result.ops).toEqual([{ op: "add", path: "catchphrases", item: "새말" }]);
  });
});

describe("applyOps", () => {
  it("입력을 바꾸지 않고 validateProfile을 통과한다", () => {
    const profile = loadProfile();
    const snapshot = JSON.stringify(profile);
    const ops: ChangeOp[] = [
      { op: "set", path: "summary", before: profile.summary, after: "새 소개", base: profile.summary },
      { op: "set", path: "directions.hot.extreme.tendency", before: "", after: "새 성향", base: "" },
      { op: "add", path: "catchphrases", item: "새말" },
      { op: "add", path: "directions.calm.normal.examples", item: { line: "새", action: "(웃음)" } },
      { op: "add", path: "reactions", item: { keywords: ["츄르"], stress: -5, dopamine: 5, note: "좋음" } },
    ];
    const next = applyOps(profile, ops);
    expect(JSON.stringify(profile)).toBe(snapshot);
    expect(next).not.toBe(profile);
    expect(validateProfile(next).ok).toBe(true);
    expect(readText(next, "summary")).toBe("새 소개");
    expect(readText(next, "directions.hot.extreme.tendency")).toBe("새 성향");
    expect(readList(next, "catchphrases")).toContain("새말");
    expect(readList(next, "directions.calm.normal.examples")).toContainEqual({ line: "새", action: "(웃음)" });
    expect(readList(next, "reactions")).toHaveLength(readList(profile, "reactions").length + 1);
  });

  it("add 중복·remove 없음은 건너뛴다", () => {
    const profile = loadProfile();
    const existing = profile.catchphrases[0] as string;
    const next = applyOps(profile, [
      { op: "add", path: "catchphrases", item: existing },
      { op: "remove", path: "avoid", item: "없는항목-xyz" },
    ]);
    expect(next.catchphrases).toEqual(profile.catchphrases);
    expect(next.avoid).toEqual(profile.avoid);
  });

  it("remove는 키 순서가 다른 항목도 지운다", () => {
    const profile = loadProfile();
    const example = profile.directions.calm.normal.examples[0];
    if (!example) {
      throw new Error("fixture에 평온 예시가 필요합니다");
    }
    const next = applyOps(profile, [
      { op: "remove", path: "directions.calm.normal.examples", item: { action: example.action, line: example.line } },
    ]);
    expect(next.directions.calm.normal.examples).toHaveLength(profile.directions.calm.normal.examples.length - 1);
  });

  it("모든 허용 경로를 읽고 쓴다", () => {
    const profile = loadProfile();
    const texts: TextPath[] = ["summary", "directions.sunken.normal.tendency", "directions.elated.extreme.tendency"];
    const lists: ListPath[] = ["speechExamples", "directions.cold.extreme.examples", "directions.calm.normal.examples"];
    for (const path of texts) {
      const next = applyOps(profile, [{ op: "set", path, before: readText(profile, path), after: "바뀜", base: "" }]);
      expect(readText(next, path)).toBe("바뀜");
    }
    for (const path of lists) {
      const item = path === "speechExamples" ? "새" : { line: "새", action: "(새)" };
      const next = applyOps(profile, [{ op: "add", path, item }]);
      expect(readList(next, path)).toHaveLength(readList(profile, path).length + 1);
    }
  });
});
