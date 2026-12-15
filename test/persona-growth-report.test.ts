import { describe, expect, it, vi } from "vitest";
import { pathLabel } from "../src/persona/growth/changes.js";
import type { ChangeOp } from "../src/persona/growth/changes.js";
import { createGrowthCommands, disabledGrowthCommands } from "../src/persona/growth/commands.js";
import type { ChangeSet, GrowthFile } from "../src/persona/growth/ledger.js";
import { emptyGrowthFile } from "../src/persona/growth/ledger.js";
import { formatGrowthReport, growthDisabledMessage } from "../src/persona/growth/report.js";
import type { UserQuestionRequest } from "../src/harness/prompts.js";
import type { UndoResult } from "../src/persona/growth/tracker.js";
import type { PersonaCreateIo } from "../src/persona/create.js";

const setSummary: ChangeOp = { op: "set", path: "summary", before: "a", after: "b", base: "a" };
const addCatch = (item: string): ChangeOp => ({ op: "add", path: "catchphrases", item });
const removeAvoid: ChangeOp = { op: "remove", path: "avoid", item: "x" };

// 로컬 시간 12월 5일 정오. 시간대와 관계없이 로컬 MM-DD가 12-05다.
const APPROVED_AT = new Date(2026, 11, 5, 12, 0, 0).toISOString();

function change(id: string, message: string, ops: ChangeOp[], extra: Partial<ChangeSet> = {}): ChangeSet {
  return { id, message, ops, evidence: [], userReply: null, approvedAt: APPROVED_AT, ...extra };
}

function fileWith(changes: ChangeSet[]): GrowthFile {
  return {
    ...emptyGrowthFile(),
    changes,
    draft: { id: "d-1", createdAt: APPROVED_AT, note: "비밀초안노트", ops: [addCatch("초안말버릇")], evidence: [] },
  };
}

describe("formatGrowthReport", () => {
  it("묶음마다 날짜·메시지·요약을 한 줄로 보인다", () => {
    const file = fileWith([
      change("g-1", "말투가 부드러워졌어요", [setSummary, addCatch("응"), addCatch("음"), removeAvoid]),
      change("g-2", "소개를 다시", [setSummary]),
    ]);
    expect(formatGrowthReport(file, [], "유리")).toBe(
      [
        "성장",
        '  12-05 "말투가 부드러워졌어요" — 소개 바뀜, 말버릇 2개 추가, 피할 표현 1개 삭제',
        '  12-05 "소개를 다시" — 소개 바뀜',
      ].join("\n"),
    );
  });

  it("메시지는 앞 20자만 보이고 넘으면 …을 붙인다", () => {
    const message = "가".repeat(21);
    const text = formatGrowthReport(fileWith([change("g-1", message, [setSummary])]), [], "유리");
    expect(text).toContain(`"${"가".repeat(20)}…"`);
    const exact = formatGrowthReport(fileWith([change("g-1", "가".repeat(20), [setSummary])]), [], "유리");
    expect(exact).toContain(`"${"가".repeat(20)}"`);
    expect(exact).not.toContain("…");
  });

  it("되돌린 묶음은 빼고, 묶음이 없으면 안내 줄을 보인다", () => {
    const file = fileWith([change("g-1", "되돌린 것", [setSummary], { revertedAt: APPROVED_AT })]);
    expect(formatGrowthReport(file, [], "유리")).toBe("성장\n  아직 달라진 곳이 없어요.");
  });

  it("충돌이 있으면 마지막 줄에 라벨들을 보인다", () => {
    const file = fileWith([change("g-1", "m", [setSummary])]);
    const text = formatGrowthReport(
      file,
      [
        { path: "summary", original: "a", grown: "b" },
        { path: "directions.calm.normal.tendency", original: "c", grown: "d" },
      ],
      "유리",
    );
    const calm = pathLabel("directions.calm.normal.tendency");
    expect(text.split("\n").at(-1)).toBe(`  원본과 다른 곳: 소개, ${calm} — 유리에게 전해 두었어요`);
  });

  it("대기 초안 내용, 묶음 id, undo·되돌 문구는 나오지 않는다", () => {
    const text = formatGrowthReport(
      fileWith([change("g-1", "m", [setSummary])]),
      [{ path: "summary", original: "a", grown: "b" }],
      "유리",
    );
    for (const hidden of ["비밀초안노트", "초안말버릇", "g-1", "undo", "되돌"]) {
      expect(text).not.toContain(hidden);
    }
  });
});

describe("growthDisabledMessage", () => {
  it("이유를 붙인다", () => {
    expect(growthDisabledMessage("파일이 깨졌어요")).toBe("성장 기능이 꺼져 있어요: 파일이 깨졌어요");
  });
});

describe("createGrowthCommands", () => {
  function setup(
    file: GrowthFile,
    undoResult: UndoResult = { ok: true },
    answer: string | null = "되돌리기",
    disk: GrowthFile = file,
  ) {
    const tracker = {
      current: () => file,
      sessionConflicts: () => [],
      readChange: vi.fn(async (id: string) => disk.changes.find((item) => item.id === id)),
      undo: vi.fn(async (_id: string) => undoResult),
    };
    const growth = createGrowthCommands({ tracker, displayName: "유리" });
    const printed: string[] = [];
    const ask = vi.fn(async (request: UserQuestionRequest) =>
      answer === null ? undefined : { [request.questions[0]!.question]: answer },
    );
    const io: PersonaCreateIo = { ask, print: (text) => printed.push(text), signal: new AbortController().signal };
    return { growth, tracker, ask, io, printed };
  }

  const file = fileWith([change("g-1", "말투가 부드러워졌어요", [setSummary])]);

  it("report는 현재 파일로 보고 문구를 만든다", () => {
    expect(setup(file).growth.report()).toBe(formatGrowthReport(file, [], "유리"));
  });

  it("되돌리기를 고르면 되돌리고 안내한다", async () => {
    const { growth, tracker, ask, io, printed } = setup(file);
    await growth.undo("g-1", io);
    const asked = ask.mock.calls[0]![0].questions[0]!;
    expect(asked.header).toBe("성장");
    expect(asked.question).toBe('이 변경을 되돌릴까요? 12-05 "말투가 부드러워졌어요"');
    expect(asked.options.map((option) => option.label)).toEqual(["되돌리기", "취소"]);
    expect(tracker.undo).toHaveBeenCalledWith("g-1");
    expect(printed).toEqual(["되돌렸어요. 다음 세션부터 반영돼요."]);
  });

  it("없는 id나 이미 되돌린 id는 질문 없이 알린다", async () => {
    const reverted = fileWith([change("g-1", "m", [setSummary], { revertedAt: APPROVED_AT })]);
    for (const [target, id] of [[file, "g-9"], [reverted, "g-1"]] as const) {
      const { growth, tracker, ask, io, printed } = setup(target);
      await growth.undo(id, io);
      expect(ask).not.toHaveBeenCalled();
      expect(tracker.undo).not.toHaveBeenCalled();
      expect(printed).toEqual(["그런 변경이 없어요."]);
    }
  });

  it("메모리에는 없고 다른 창이 디스크에 쓴 묶음도 디스크에서 찾아 되돌린다", async () => {
    const { growth, tracker, ask, io, printed } = setup(fileWith([]), { ok: true }, "되돌리기", file);
    await growth.undo("g-1", io);
    expect(tracker.readChange).toHaveBeenCalledWith("g-1");
    expect(ask.mock.calls[0]![0].questions[0]!.question).toBe('이 변경을 되돌릴까요? 12-05 "말투가 부드러워졌어요"');
    expect(tracker.undo).toHaveBeenCalledWith("g-1");
    expect(printed).toEqual(["되돌렸어요. 다음 세션부터 반영돼요."]);
  });

  it("메모리에는 있어도 디스크에서 이미 되돌렸으면 없다고 알린다", async () => {
    const reverted = fileWith([change("g-1", "m", [setSummary], { revertedAt: APPROVED_AT })]);
    const { growth, tracker, ask, io, printed } = setup(file, { ok: true }, "되돌리기", reverted);
    await growth.undo("g-1", io);
    expect(ask).not.toHaveBeenCalled();
    expect(tracker.undo).not.toHaveBeenCalled();
    expect(printed).toEqual(["그런 변경이 없어요."]);
  });

  it("디스크를 읽지 못하면 이유를 보이고 묻지 않는다", async () => {
    const { growth, tracker, ask, io, printed } = setup(file);
    tracker.readChange.mockRejectedValueOnce(new Error("잠금 실패"));
    await growth.undo("g-1", io);
    expect(ask).not.toHaveBeenCalled();
    expect(printed).toEqual(["되돌리지 못했어요: 잠금 실패"]);
  });

  it("질문 뒤 다른 창이 먼저 되돌렸으면(missing) 없다고 알린다", async () => {
    const { growth, io, printed } = setup(file, { ok: false, kind: "missing" });
    await growth.undo("g-1", io);
    expect(printed).toEqual(["그런 변경이 없어요."]);
  });

  it("저장 실패는 이유를 보인다", async () => {
    const { growth, io, printed } = setup(file, { ok: false, kind: "failed", reason: "디스크 가득" });
    await growth.undo("g-1", io);
    expect(printed).toEqual(["되돌리지 못했어요: 디스크 가득"]);
  });

  it("취소나 답 없음은 되돌리지 않는다", async () => {
    for (const answer of ["취소", null]) {
      const { growth, tracker, io, printed } = setup(file, { ok: true }, answer);
      await growth.undo("g-1", io);
      expect(tracker.undo).not.toHaveBeenCalled();
      expect(printed).toEqual(["취소했어요."]);
    }
  });
});

describe("disabledGrowthCommands", () => {
  it("report와 undo 모두 꺼짐 문구를 낸다", async () => {
    const growth = disabledGrowthCommands("파일이 깨졌어요");
    const printed: string[] = [];
    const io = { ask: async () => undefined, print: (text: string) => printed.push(text), signal: new AbortController().signal };
    expect(growth.report()).toBe("성장 기능이 꺼져 있어요: 파일이 깨졌어요");
    await growth.undo("g-1", io);
    expect(printed).toEqual(["성장 기능이 꺼져 있어요: 파일이 깨졌어요"]);
  });
});
