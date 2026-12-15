import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { PersonaCreateIo } from "../src/persona/create.js";
import type { PersonaProfile } from "../src/persona/profile.js";
import { emptyRelationshipFile } from "../src/persona/relationship/ledger.js";
import type { RelationshipFile, StageProposal } from "../src/persona/relationship/ledger.js";
import type { StageProposalModel } from "../src/persona/relationship/proposal.js";
import { formatRecomputePreview, formatRelationshipReport, relationshipDisabledMessage } from "../src/persona/relationship/report.js";
import { createRelationshipCommands, disabledRelationshipCommands } from "../src/persona/relationship/review.js";
import { DEFAULT_RELATIONSHIP_RULES } from "../src/persona/relationship/rules.js";
import type { RelationshipRules } from "../src/persona/relationship/rules.js";
import { createRelationshipTracker } from "../src/persona/relationship/tracker.js";
import type { RelationshipTrackerDeps } from "../src/persona/relationship/tracker.js";
import type { UserQuestionAnswers, UserQuestionRequest } from "../src/harness/prompts.js";

const PROFILE = JSON.parse(
  readFileSync(new URL("./fixtures/persona-rapi.json", import.meta.url), "utf8"),
) as PersonaProfile;

const RULES: RelationshipRules = { ...structuredClone(DEFAULT_RELATIONSHIP_RULES), stages: [20, 30] };
const NOW = new Date("2026-12-14T10:00:00.000Z");
const REWRITTEN = { text: "새 서술", evidence: ["새 근거"] };
const LATER_MESSAGE = "제안은 그대로 두었어요. /relationship review로 다시 볼 수 있어요.";
const REWRITTEN_LATER_MESSAGE = "새로 쓴 제안을 대기로 두었어요. /relationship review로 다시 볼 수 있어요.";

function pending(text = "대기 서술", evidence: string[] = ["근거 하나", "근거 둘"], stage = 1): StageProposal {
  return { stage, text, evidence, createdAt: "2026-12-10T09:00:00.000Z", request: null };
}

function fileWith(stagePending: StageProposal | null): RelationshipFile {
  const base = emptyRelationshipFile(RULES);
  return {
    ...base,
    snapshot: { ...base.snapshot, stage: 1, intimacy: 25 },
    stages: { ...base.stages, pending: stagePending },
  };
}

interface FakeDisk {
  file: RelationshipFile;
  error: Error | null;
  update: RelationshipTrackerDeps["update"];
}

function fakeDisk(file: RelationshipFile): FakeDisk {
  const disk: FakeDisk = {
    file,
    error: null,
    update: async (mutate) => {
      if (disk.error !== null) throw disk.error;
      disk.file = mutate(disk.file);
      return disk.file;
    },
  };
  return disk;
}

/** answers: 질문마다 차례로 돌려줄 답(undefined는 취소). */
function fakeIo(answers: (string | undefined)[], controller = new AbortController()) {
  const printed: string[] = [];
  const asked: UserQuestionRequest[] = [];
  const remaining = [...answers];
  const io: PersonaCreateIo = {
    print: (text) => printed.push(text),
    signal: controller.signal,
    ask: async (request): Promise<UserQuestionAnswers | undefined> => {
      asked.push(request);
      const answer = remaining.shift();
      if (answer === undefined) return undefined;
      return { [request.questions[0]!.question]: answer };
    },
  };
  return { io, printed, asked, controller };
}

function setup(initial: RelationshipFile, model: StageProposalModel = async () => REWRITTEN) {
  const disk = fakeDisk(initial);
  const modelMock = vi.fn<StageProposalModel>(model);
  const tracker = createRelationshipTracker({
    profile: PROFILE,
    initialFile: initial,
    rules: RULES,
    update: disk.update,
    model: modelMock,
    experiences: () => [],
    clock: () => NOW,
    onWarning: () => undefined,
  });
  const commands = createRelationshipCommands({ tracker, profile: PROFILE, experiences: () => [] });
  return { disk, modelMock, tracker, commands };
}

describe("review", () => {
  it("대기가 없으면 안내만 하고 묻지 않는다", async () => {
    const { commands } = setup(fileWith(null));
    const { io, printed, asked } = fakeIo([]);
    await commands.review(io);
    expect(printed).toEqual(["대기 중인 제안이 없어요."]);
    expect(asked).toEqual([]);
  });

  it("질문 전에 본문을 출력하고 승인·다시 쓰기·나중에를 묻는다", async () => {
    const { commands } = setup(fileWith(pending()));
    const { io, printed, asked } = fakeIo(["나중에"]);
    await commands.review(io);
    expect(printed[0]).toBe(["1단계 제안", "대기 서술", "근거", "- 근거 하나", "- 근거 둘"].join("\n"));
    const asking = asked[0]!.questions[0]!;
    expect(asking.header).toBe("관계");
    expect(asking.question).toBe(`${PROFILE.displayName}와의 사이가 달라진 것 같아요. 이제 이런 사이로 지낼까요?`);
    expect(asking.options.map((option) => option.label)).toEqual(["승인", "다시 쓰기", "나중에"]);
  });

  it("근거가 없으면 근거 줄도 없다", async () => {
    const { commands } = setup(fileWith(pending("서술만", [])));
    const { io, printed } = fakeIo(["나중에"]);
    await commands.review(io);
    expect(printed[0]).toBe(["1단계 제안", "서술만"].join("\n"));
  });

  it("승인하면 확정되고 대기가 비며 안내를 낸다", async () => {
    const { disk, commands } = setup(fileWith(pending()));
    const { io, printed } = fakeIo(["승인"]);
    await commands.review(io);
    expect(disk.file.stages.pending).toBeNull();
    expect(disk.file.stages.approved.map((item) => item.text)).toEqual(["대기 서술"]);
    expect(printed.at(-1)).toContain("다음 세션부터 반영돼요");
    expect(commands.hasPendingProposal()).toBe(false);
  });

  it("승인 저장에 실패하면 이유를 알리고 대기는 그대로다", async () => {
    const { disk, commands } = setup(fileWith(pending()));
    disk.error = new Error("EACCES");
    const { io, printed } = fakeIo(["승인"]);
    await commands.review(io);
    expect(printed.at(-1)).toBe("승인을 저장하지 못했어요: EACCES");
    expect(disk.file.stages.pending?.text).toBe("대기 서술");
  });

  it("다시 쓰기는 request null로 다시 만들고 새 서술로 같은 질문을 반복한다", async () => {
    const { disk, modelMock, commands } = setup(fileWith(pending()));
    const { io, printed, asked } = fakeIo(["다시 쓰기", "승인"]);
    await commands.review(io);
    expect(modelMock.mock.calls[0]![0].request).toBeNull();
    expect(asked).toHaveLength(2);
    expect(printed[1]).toBe(["1단계 제안", "새 서술", "근거", "- 새 근거"].join("\n"));
    expect(disk.file.stages.approved.map((item) => item.text)).toEqual(["새 서술"]);
  });

  it("직접 쓴 글은 다시 쓰기 요청이 된다", async () => {
    const { disk, modelMock, commands } = setup(fileWith(pending()));
    const { io } = fakeIo(["좀 더 다정하게", "나중에"]);
    await commands.review(io);
    expect(modelMock.mock.calls[0]![0].request).toBe("좀 더 다정하게");
    expect(disk.file.stages.pending?.request).toBe("좀 더 다정하게");
  });

  it("공백뿐인 답은 request null이다", async () => {
    const { modelMock, commands } = setup(fileWith(pending()));
    const { io } = fakeIo(["   ", "나중에"]);
    await commands.review(io);
    expect(modelMock.mock.calls[0]![0].request).toBeNull();
  });

  it("다시 쓰기에 실패하면 이유를 알리고 더 묻지 않는다", async () => {
    const { disk, commands } = setup(fileWith(pending()), async () => {
      throw new Error("시간 초과");
    });
    const { io, printed, asked } = fakeIo(["다시 쓰기", "승인"]);
    await commands.review(io);
    expect(printed.at(-1)).toBe("서술을 다시 쓰지 못했어요: 시간 초과");
    expect(asked).toHaveLength(1);
    expect(disk.file.stages.pending?.text).toBe("대기 서술");
  });

  it.each([["나중에"], [undefined]])("%s이면 대기를 그대로 두고 안내한다", async (answer) => {
    const { disk, commands } = setup(fileWith(pending()));
    const { io, printed } = fakeIo([answer]);
    await commands.review(io);
    expect(printed.at(-1)).toBe(LATER_MESSAGE);
    expect(disk.file.stages.pending?.text).toBe("대기 서술");
  });

  it("질문 전에 이미 abort됐으면 묻지 않고 안내한다", async () => {
    const { disk, commands } = setup(fileWith(pending()));
    const controller = new AbortController();
    controller.abort();
    const { io, printed, asked } = fakeIo(["승인"], controller);
    await commands.review(io);
    expect(asked).toEqual([]);
    expect(printed.at(-1)).toBe(LATER_MESSAGE);
    expect(disk.file.stages.pending).not.toBeNull();
  });

  it("다시 쓰는 중 abort되면 대기를 바꾸지 않고 그대로 두었다고 안내한다", async () => {
    const controller = new AbortController();
    const { disk, modelMock, commands } = setup(fileWith(pending()), async () => {
      controller.abort();
      return REWRITTEN;
    });
    const { io, printed, asked } = fakeIo(["다시 쓰기", "승인"], controller);
    await commands.review(io);
    expect(modelMock.mock.calls[0]![1]).toBe(controller.signal);
    expect(asked).toHaveLength(1);
    expect(printed.at(-1)).toBe(LATER_MESSAGE);
    expect(disk.file.stages.approved).toEqual([]);
    expect(disk.file.stages.pending?.text).toBe("대기 서술");
  });

  it("다시 쓴 뒤 묻는 중 abort되면 새로 쓴 제안을 대기로 두었다고 안내한다", async () => {
    const controller = new AbortController();
    const { disk, commands } = setup(fileWith(pending()));
    const { io, printed, asked } = fakeIo(["다시 쓰기"], controller);
    const ask = io.ask;
    io.ask = async (request) => {
      if (asked.length === 1) {
        controller.abort();
        return undefined;
      }
      return ask(request);
    };
    await commands.review(io);
    expect(printed.at(-1)).toBe(REWRITTEN_LATER_MESSAGE);
    expect(disk.file.stages.pending?.text).toBe("새 서술");
  });

  it("다시 쓰는 동안 다른 창이 제안을 바꿨으면 spec 문구 그대로 알린다", async () => {
    let disk: FakeDisk | undefined;
    const otherPending = pending("다른 창 서술", [], 2);
    const set = setup(fileWith(pending()), async () => {
      disk!.file = { ...disk!.file, stages: { ...disk!.file.stages, pending: otherPending } };
      return REWRITTEN;
    });
    disk = set.disk;
    const { io, printed } = fakeIo(["다시 쓰기"]);
    await set.commands.review(io);
    expect(printed.at(-1)).toBe("다른 창에서 제안이 바뀌었어요.");
    expect(set.disk.file.stages.pending).toEqual(otherPending);
  });

  it("다시 쓰는 동안 다른 창이 대기를 비웠으면 대기 없음 문구를 낸다", async () => {
    const set = setup(fileWith(pending()));
    const { io, printed } = fakeIo(["다시 쓰기"]);
    // 메모리 상태로 질문을 띄운 뒤, 다시 쓰기 직전에 다른 창의 승인이 메모리에도 반영된 경우.
    const ask = io.ask;
    io.ask = async (request) => {
      const answer = await ask(request);
      await set.tracker.approve(pending());
      return answer;
    };
    await set.commands.review(io);
    expect(set.disk.file.stages.pending).toBeNull();
    expect(printed.at(-1)).toBe("대기 중인 제안이 없어요.");
  });

  it("현재 단계보다 높은 낡은 대기도 직접 열면 보여 주고, 승인하면 그 단계에 오르면 반영된다고 알린다", async () => {
    const { disk, commands } = setup(fileWith(pending("2단계 서술", [], 2)));
    expect(commands.hasPendingProposal()).toBe(false);
    const { io, printed } = fakeIo(["승인"]);
    await commands.review(io);
    expect(printed[0]).toBe(["2단계 제안", "2단계 서술"].join("\n"));
    expect(printed.at(-1)).toBe("승인했어요. 2단계에 오르면 반영돼요.");
    expect(disk.file.stages.approved.map((item) => item.stage)).toEqual([2]);
  });

  it("묻다가 예상 못한 예외가 나면 이유를 알린다", async () => {
    const { commands } = setup(fileWith(pending()));
    const { io, printed } = fakeIo([]);
    io.ask = async () => {
      throw new Error("화면 오류");
    };
    await commands.review(io);
    expect(printed.at(-1)).toBe("제안을 처리하지 못했어요: 화면 오류");
  });
});

describe("recompute", () => {
  function fileWithLedger(): RelationshipFile {
    const base = fileWith(null);
    return {
      ...base,
      entries: [{ id: "e1", at: "2026-12-14T09:00:00.000Z", importance: 3, intimacy: 5, trust: 2 }],
    };
  }

  it("미리보기를 낸 뒤 묻고, 다시 계산을 고르면 스냅샷을 바꾸고 이력을 남긴다", async () => {
    const { disk, tracker, commands } = setup(fileWithLedger());
    const { before, after } = tracker.previewRecompute();
    const { io, printed, asked } = fakeIo(["다시 계산"]);
    await commands.recompute(io);
    expect(printed[0]).toBe(formatRecomputePreview(before, after));
    const asking = asked[0]!.questions[0]!;
    expect(asking.header).toBe("관계");
    expect(asking.question).toBe("처음부터 다시 계산할까요?");
    expect(asking.options.map((option) => option.label)).toEqual(["다시 계산", "취소"]);
    expect(printed.at(-1)).toMatch(/^다시 계산했어요: /);
    expect(disk.file.snapshot.appliedEntries).toBe(1);
    expect(disk.file.history.map((event) => event.kind)).toEqual(["recomputed"]);
  });

  it("저장에 실패하면 이유를 알린다", async () => {
    const { disk, commands } = setup(fileWithLedger());
    disk.error = new Error("EACCES");
    const { io, printed } = fakeIo(["다시 계산"]);
    await commands.recompute(io);
    expect(printed.at(-1)).toBe("다시 계산을 저장하지 못했어요: EACCES");
  });

  it("묻다가 예상 못한 예외가 나면 이유를 알린다", async () => {
    const { commands } = setup(fileWithLedger());
    const { io, printed } = fakeIo([]);
    io.ask = async () => {
      throw new Error("화면 오류");
    };
    await commands.recompute(io);
    expect(printed.at(-1)).toBe("다시 계산하지 못했어요: 화면 오류");
  });

  it.each([["취소"], [undefined]])("%s이면 디스크를 바꾸지 않고 안내한다", async (answer) => {
    const initial = fileWithLedger();
    const { disk, commands } = setup(initial);
    const { io, printed } = fakeIo([answer]);
    await commands.recompute(io);
    expect(printed.at(-1)).toBe("다시 계산을 취소했어요.");
    expect(disk.file).toBe(initial);
  });
});

describe("보고와 꺼진 상태", () => {
  it("report는 추적기 현재 파일과 경험으로 만든다", () => {
    const { tracker, commands } = setup(fileWith(pending()));
    expect(commands.report()).toBe(formatRelationshipReport({ file: tracker.current(), experiences: [] }));
  });

  it("hasPendingProposal은 현재 단계 이하 대기 유무를 따른다", () => {
    expect(setup(fileWith(pending())).commands.hasPendingProposal()).toBe(true);
    expect(setup(fileWith(null)).commands.hasPendingProposal()).toBe(false);
    expect(setup(fileWith(pending("낡은", [], 2))).commands.hasPendingProposal()).toBe(false);
  });

  it("꺼진 명령은 꺼짐 문구만 낸다", async () => {
    const commands = disabledRelationshipCommands("EACCES");
    const message = relationshipDisabledMessage("EACCES");
    expect(commands.report()).toBe(message);
    expect(commands.hasPendingProposal()).toBe(false);
    const { io, printed, asked } = fakeIo([]);
    await commands.review(io);
    await commands.recompute(io);
    expect(printed).toEqual([message, message]);
    expect(asked).toEqual([]);
  });
});
