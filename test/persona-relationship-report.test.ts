import { describe, expect, it } from "vitest";
import type { Experience } from "../src/persona/memory/experience.js";
import { emptyRelationshipFile } from "../src/persona/relationship/ledger.js";
import type { RelationshipEntry, RelationshipFile } from "../src/persona/relationship/ledger.js";
import {
  NO_PENDING_MESSAGE,
  formatRecomputePreview,
  formatRelationshipReport,
  relationshipDisabledMessage,
} from "../src/persona/relationship/report.js";
import { DEFAULT_RELATIONSHIP_RULES } from "../src/persona/relationship/rules.js";

const STAGE_TEXT = "이제 선배가 바쁠 때 말을 줄여 줄 줄 안다. 농담에도 웃어 준다.";

function at(month: number, day: number): string {
  return new Date(2026, month - 1, day, 10, 0).toISOString();
}

function experience(id: string, summary: string): Experience {
  return {
    id,
    summary,
    feeling: "",
    importance: 3,
    at: at(12, 18),
    sessionId: "s1",
    moodReasons: [],
    moodDelta: { stress: 0, dopamine: 0 },
  };
}

function entry(id: string, patch: Partial<RelationshipEntry> = {}): RelationshipEntry {
  return { id, at: at(12, 18), importance: 3, intimacy: 3, trust: 1, ...patch };
}

function baseFile(): RelationshipFile {
  const file = emptyRelationshipFile(DEFAULT_RELATIONSHIP_RULES);
  file.snapshot.intimacy = 38.4;
  file.snapshot.trust = 52.9;
  file.snapshot.stage = 1;
  file.entries = [entry("e1")];
  file.stages.approved = [
    { stage: 1, text: STAGE_TEXT, approvedAt: at(12, 18), evidence: ["e1"] },
  ];
  return file;
}

function withNegativeFactor(file: RelationshipFile): RelationshipFile {
  file.snapshot.rules = {
    ...file.snapshot.rules,
    experience: { ...file.snapshot.rules.experience, negativeFactor: 0.7 },
  };
  file.history = [{ at: at(12, 20), kind: "rulesChanged", detail: "experience.negativeFactor 0.5 → 0.7" }];
  return file;
}

const EXPERIENCES = [experience("e1", "밤새 같이 테스트를 고쳤다")];

describe("formatRelationshipReport", () => {
  it("spec 예시 그대로 보인다", () => {
    const text = formatRelationshipReport({ file: withNegativeFactor(baseFile()), experiences: EXPERIENCES });
    expect(text).toBe(
      [
        "관계",
        "  친밀도 38 (2단계까지 7) · 신뢰 52",
        "  단계 1: 이제 선배가 바쁠 때 말을 줄여 줄 줄 안다…",
        "  대기 중인 제안: 없음",
        "  최근 관계를 움직인 기억",
        "    12-18 밤새 같이 테스트를 고쳤다 (친밀도 +3, 신뢰 +1)",
        "  적용 중인 규칙: 기본값 + experience.negativeFactor 0.7 (12-20부터)",
      ].join("\n"),
    );
  });

  it("24자 이하 서술은 줄임표 없이 그대로 쓴다", () => {
    const file = baseFile();
    file.stages.approved[0]!.text = "짧은 서술";
    const text = formatRelationshipReport({ file, experiences: EXPERIENCES });
    expect(text).toContain("  단계 1: 짧은 서술\n");
  });

  it("앞 24자를 자를 때 끝 공백을 뺀다", () => {
    const file = baseFile();
    file.stages.approved[0]!.text = "가나다라마바사아자차카타파하 가나다라마바사아 자차";
    const text = formatRelationshipReport({ file, experiences: EXPERIENCES });
    expect(text).toContain("  단계 1: 가나다라마바사아자차카타파하 가나다라마바사아…");
  });

  it("마지막 단계는 다음 경계 없이 보인다", () => {
    const file = baseFile();
    file.snapshot.intimacy = 80.7;
    file.snapshot.stage = 3;
    const text = formatRelationshipReport({ file, experiences: EXPERIENCES });
    expect(text).toContain("  친밀도 80 · 신뢰 52\n");
  });

  it("단계 수가 줄어 스냅샷 단계가 경계 수보다 커도 괄호 없이 보인다", () => {
    const file = baseFile();
    file.snapshot.stage = 3;
    file.snapshot.rules = { ...file.snapshot.rules, stages: [20, 45] };
    const text = formatRelationshipReport({ file, experiences: EXPERIENCES });
    expect(text).toContain("  친밀도 38 · 신뢰 52\n");
  });

  it("확정 서술이 없으면 스냅샷 단계와 함께 알린다", () => {
    const file = baseFile();
    file.stages.approved = [];
    file.snapshot.stage = 0;
    const text = formatRelationshipReport({ file, experiences: EXPERIENCES });
    expect(text).toContain("  단계 0: 확정된 서술 없음\n");
  });

  it("대기 제안이 있으면 단계와 명령을 알린다", () => {
    const file = baseFile();
    file.stages.pending = { stage: 2, text: "제안", evidence: [], createdAt: at(12, 19), request: null };
    const text = formatRelationshipReport({ file, experiences: EXPERIENCES });
    expect(text).toContain("  대기 중인 제안: 2단계 (/relationship review)\n");
  });

  it("움직인 기억이 없으면 한 줄로 알린다", () => {
    const file = baseFile();
    file.entries = [];
    const text = formatRelationshipReport({ file, experiences: [] });
    expect(text).toContain("  최근 관계를 움직인 기억: 없음\n");
    expect(text).not.toContain("    ");
  });

  it("최근 3개를 최근 것부터 보이고, 지워진 기억·음수·0을 표시한다", () => {
    const file = baseFile();
    file.entries = [
      entry("e0", { at: at(12, 10) }),
      entry("e1", { at: at(12, 11), intimacy: -2, trust: 0 }),
      entry("e2", { at: at(12, 12) }),
      entry("e3", { at: at(12, 13), intimacy: 0, trust: -1 }),
    ];
    const text = formatRelationshipReport({
      file,
      experiences: [experience("e1", "첫째"), experience("e3", "셋째")],
    });
    const lines = text.split("\n");
    const start = lines.indexOf("  최근 관계를 움직인 기억");
    expect(lines.slice(start + 1, start + 4)).toEqual([
      "    12-13 셋째 (친밀도 0, 신뢰 −1)",
      "    12-12 (지워진 기억) (친밀도 +3, 신뢰 +1)",
      "    12-11 첫째 (친밀도 −2, 신뢰 0)",
    ]);
    expect(text).not.toContain("12-10");
  });

  it("기본 규칙이면 기본값이라고 한다", () => {
    const text = formatRelationshipReport({ file: baseFile(), experiences: EXPERIENCES });
    expect(text).toContain("  적용 중인 규칙: 기본값");
    expect(text.endsWith("기본값")).toBe(true);
  });

  it("규칙이 달라도 바뀜 이력이 없으면 날짜를 뺀다", () => {
    const file = withNegativeFactor(baseFile());
    file.history = [];
    const text = formatRelationshipReport({ file, experiences: EXPERIENCES });
    expect(text).toContain("  적용 중인 규칙: 기본값 + experience.negativeFactor 0.7");
    expect(text).not.toContain("부터");
  });

  it("바뀜 이력이 여러 개면 가장 최근 날짜를 쓴다", () => {
    const file = withNegativeFactor(baseFile());
    file.history = [
      { at: at(12, 5), kind: "rulesChanged", detail: "a" },
      { at: at(12, 20), kind: "rulesChanged", detail: "b" },
      { at: at(12, 22), kind: "recomputed", detail: "c" },
    ];
    expect(formatRelationshipReport({ file, experiences: EXPERIENCES })).toContain("(12-20부터)");
  });
});

describe("formatRecomputePreview", () => {
  it("수치 변화와 안내를 보인다", () => {
    const before = { ...baseFile().snapshot, intimacy: 52.9, trust: 38.2, stage: 2 };
    const after = { ...before, intimacy: 47.1, trust: 38.9 };
    expect(formatRecomputePreview(before, after)).toBe(
      [
        "처음부터 다시 계산한 결과",
        "  친밀도 52 → 47, 신뢰 38 → 38, 단계 2 → 2",
        '  "지금부터만"으로 적용했던 이전 규칙들은 무시하고 원장 전체를 지금 규칙으로 계산해요.',
      ].join("\n"),
    );
  });
});

describe("고정 문구", () => {
  it("읽지 못한 이유와 대기 없음 문구", () => {
    expect(relationshipDisabledMessage("EACCES")).toBe(
      "관계 파일을 읽지 못해 이번 실행은 관계 없이 시작했어요: EACCES",
    );
    expect(NO_PENDING_MESSAGE).toBe("대기 중인 제안이 없어요.");
  });
});
