import { describe, expect, it } from "vitest";
import { buildGrowthPromptContext } from "../src/persona/growth/context.js";
import type { ChangeOp } from "../src/persona/growth/changes.js";
import { emptyGrowthFile } from "../src/persona/growth/ledger.js";
import type { GrowthDraft, GrowthFile } from "../src/persona/growth/ledger.js";
import type { Experience } from "../src/persona/memory/experience.js";

function experience(id: string, feeling: string): Experience {
  return {
    id,
    summary: `${id} 요약`,
    feeling,
    importance: 3,
    at: new Date(2026, 11, 3, 12).toISOString(),
    sessionId: "s",
    moodReasons: [],
    moodDelta: { stress: 0, dopamine: 0 },
  };
}

const ADD_PHRASE: ChangeOp = { op: "add", path: "catchphrases", item: "새 말버릇" };
const SET_SUMMARY: ChangeOp = { op: "set", path: "summary", before: "옛 소개", after: "새 소개", base: "옛 소개" };

function fileWith(draft: GrowthDraft | null): GrowthFile {
  return { ...emptyGrowthFile(), draft };
}

describe("buildGrowthPromptContext", () => {
  it("초안도 충돌도 없으면 null이다", () => {
    expect(buildGrowthPromptContext(emptyGrowthFile(), [], [])).toBeNull();
  });

  it("충돌만 있으면 메모가 없고 바뀔 것이 비어 있다", () => {
    const context = buildGrowthPromptContext(
      emptyGrowthFile(),
      [{ path: "summary", original: "원본 소개", grown: "자란 소개" }],
      [],
    );
    expect(context).toEqual({
      note: null,
      changes: [],
      evidence: [],
      conflicts: ['소개: 원본은 "원본 소개", 지금은 "자란 소개"'],
    });
  });

  it("초안의 메모·연산 설명·근거 기억을 담고 못 찾은 근거 id는 뺀다", () => {
    const draft: GrowthDraft = {
      id: "d-1",
      createdAt: "2026-12-10T00:00:00.000Z",
      note: "요즘 말이 짧아졌다",
      ops: [ADD_PHRASE, SET_SUMMARY],
      evidence: ["e1", "없는-id", "e2"],
    };
    const context = buildGrowthPromptContext(fileWith(draft), [], [experience("e1", "뿌듯했다"), experience("e2", "")]);
    expect(context?.note).toBe("요즘 말이 짧아졌다");
    expect(context?.changes).toHaveLength(2);
    expect(context?.changes[1]).toContain('"옛 소개" → "새 소개"');
    expect(context?.evidence).toEqual(["12/3 e1 요약 (뿌듯했다)", "12/3 e2 요약"]);
    expect(context?.conflicts).toEqual([]);
  });
});
