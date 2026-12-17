import { describe, expect, it } from "vitest";
import { applyMergeChoices, mergeRulebook, type MergeDraft } from "../src/harness/import/rulebookMerge.js";
import { fakeModelClient } from "./fakeModelClient.js";

const DRAFT: MergeDraft = {
  duplicates: ["한국어로 답한다"],
  additions: ["테스트를 먼저 쓴다", "any를 쓰지 않는다"],
  conflicts: [{ existing: "들여쓰기는 탭", incoming: "들여쓰기는 공백 두 칸" }],
  toolSpecific: ["/compact를 자주 쓴다"],
};

/** schema 안 어디에도 maxItems가 없어야 한다(probe 경계 Step 4) */
function hasKey(value: unknown, key: string): boolean {
  if (Array.isArray(value)) return value.some((item) => hasKey(item, key));
  if (typeof value !== "object" || value === null) return false;
  return Object.entries(value).some(([name, item]) => name === key || hasKey(item, key));
}

describe("mergeRulebook", () => {
  it("지금 룰북이 비었으면 모델을 부르지 않고 새 원문 전체를 더할 줄로 낸다", async () => {
    const { client, requests } = fakeModelClient({ value: DRAFT });
    const draft = await mergeRulebook({ current: "  \n", incoming: "새 규칙\n둘째", previous: undefined, model: client });
    expect(draft).toEqual({ duplicates: [], additions: ["새 규칙\n둘째"], conflicts: [], toolSpecific: [] });
    expect(requests).toEqual([]);
  });

  it("모델의 구조화 출력을 초안으로 돌려주고, 요청에 지금 룰북·새 원문·지난 원문을 담는다", async () => {
    const { client, requests } = fakeModelClient({ value: DRAFT });
    const draft = await mergeRulebook({ current: "한국어로 답한다", incoming: "새 원문", previous: "지난 원문", model: client });
    expect(draft).toEqual(DRAFT);
    expect(requests).toHaveLength(1);
    const request = requests[0];
    expect(request?.purpose).toBe("rulebookMerge");
    expect(request?.prompt).toContain("한국어로 답한다");
    expect(request?.prompt).toContain("새 원문");
    expect(request?.prompt).toContain("지난 원문");
    expect(hasKey(request?.schema, "maxItems")).toBe(false);
    expect(request?.schema).toMatchObject({ type: "object", required: ["duplicates", "additions", "conflicts", "toolSpecific"] });
  });

  it("지난 원문이 없으면 프롬프트에 그 칸을 넣지 않는다", async () => {
    const { client, requests } = fakeModelClient({ value: DRAFT });
    await mergeRulebook({ current: "지금", incoming: "새것", previous: undefined, model: client });
    expect(requests[0]?.prompt).not.toContain("<previous>");
  });

  it("모델 호출이 실패하거나 모양이 틀리거나 모델이 없으면 fallback이다", async () => {
    const failing = fakeModelClient({ failure: "max_tokens" });
    expect(await mergeRulebook({ current: "지금", incoming: "새것", previous: undefined, model: failing.client })).toEqual({
      fallback: true,
    });
    const malformed = fakeModelClient({ value: { additions: "한 줄" } });
    expect(await mergeRulebook({ current: "지금", incoming: "새것", previous: undefined, model: malformed.client })).toEqual({
      fallback: true,
    });
    expect(await mergeRulebook({ current: "지금", incoming: "새것", previous: undefined, model: undefined })).toEqual({
      fallback: true,
    });
  });

  it("클라이언트가 다른 예외를 던져도 fallback이다", async () => {
    const client = {
      async structured(): Promise<never> {
        throw new Error("네트워크");
      },
    };
    expect(await mergeRulebook({ current: "지금", incoming: "새것", previous: undefined, model: client })).toEqual({ fallback: true });
  });
});

describe("applyMergeChoices", () => {
  const current = "# 규칙\n한국어로 답한다\n들여쓰기는 탭\n";

  it("더하기를 고르면 더할 줄을 끝에 붙이고, 충돌은 고른 대로 바꾼다", () => {
    expect(applyMergeChoices(current, DRAFT, { add: true, conflicts: ["take"] })).toBe(
      "# 규칙\n한국어로 답한다\n들여쓰기는 공백 두 칸\n\n테스트를 먼저 쓴다\nany를 쓰지 않는다\n",
    );
  });

  it("건너뛰기와 기존 유지면 그대로다", () => {
    expect(applyMergeChoices(current, DRAFT, { add: false, conflicts: ["keep"] })).toBe(current);
  });

  it("기존 줄을 찾지 못한 충돌을 새것으로 고르면 끝에 붙인다", () => {
    const draft: MergeDraft = { ...DRAFT, additions: [], conflicts: [{ existing: "없는 줄", incoming: "새 줄" }] };
    expect(applyMergeChoices("# 규칙", draft, { add: true, conflicts: ["take"] })).toBe("# 규칙\n\n새 줄\n");
  });

  it("빈 룰북에 더하면 앞에 빈 줄을 두지 않는다", () => {
    const draft: MergeDraft = { duplicates: [], additions: ["새 규칙"], conflicts: [], toolSpecific: [] };
    expect(applyMergeChoices("", draft, { add: true, conflicts: [] })).toBe("새 규칙\n");
  });
});
