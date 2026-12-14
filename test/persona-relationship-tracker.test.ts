import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { Experience, Importance } from "../src/persona/memory/experience.js";
import type { PersonaProfile } from "../src/persona/profile.js";
import { formatValueChange, recomputeSnapshot } from "../src/persona/relationship/compute.js";
import { emptyRelationshipFile } from "../src/persona/relationship/ledger.js";
import type { RelationshipFile, StageProposal } from "../src/persona/relationship/ledger.js";
import type { StageProposalInput, StageProposalModel } from "../src/persona/relationship/proposal.js";
import { DEFAULT_RELATIONSHIP_RULES } from "../src/persona/relationship/rules.js";
import type { RelationshipRules } from "../src/persona/relationship/rules.js";
import { createRelationshipTracker } from "../src/persona/relationship/tracker.js";
import type { RelationshipTrackerDeps } from "../src/persona/relationship/tracker.js";

const PROFILE = JSON.parse(
  readFileSync(new URL("./fixtures/persona-rapi.json", import.meta.url), "utf8"),
) as PersonaProfile;

/** 경계 20·30: 단계 두 개를 짧은 원장으로 오르내리게 한다. */
const RULES: RelationshipRules = { ...structuredClone(DEFAULT_RELATIONSHIP_RULES), stages: [20, 30] };
const NOW = new Date("2026-12-14T10:00:00.000Z");
const DRAFT = { text: "선배를 믿고 따른다.", evidence: ["밤새 버그를 잡았다"] };

interface FakeDisk {
  file: RelationshipFile;
  error: Error | null;
  /** 있으면 잠금을 잡은 뒤 mutate 전에 기다린다(저장이 오래 걸리는 경우). */
  gate: Promise<void> | null;
  /** update에 들어온 횟수(gate 앞에서 센다). */
  updateCalls: number;
  /** 저장마다 쓴 결과. */
  writes: RelationshipFile[];
  update: RelationshipTrackerDeps["update"];
}

function fakeDisk(file: RelationshipFile): FakeDisk {
  const disk: FakeDisk = {
    file,
    error: null,
    gate: null,
    updateCalls: 0,
    writes: [],
    update: async (mutate) => {
      disk.updateCalls += 1;
      if (disk.error !== null) throw disk.error;
      if (disk.gate !== null) await disk.gate;
      disk.file = mutate(disk.file);
      disk.writes.push(disk.file);
      return disk.file;
    },
  };
  return disk;
}

function fileWith(
  snapshot: Partial<RelationshipFile["snapshot"]> = {},
  stages: Partial<RelationshipFile["stages"]> = {},
  rules: RelationshipRules = RULES,
): RelationshipFile {
  const base = emptyRelationshipFile(rules);
  return {
    ...base,
    snapshot: { ...base.snapshot, ...snapshot },
    stages: { ...base.stages, ...stages },
  };
}

function experience(
  id: string,
  at: string,
  importance: Importance,
  relationship?: { intimacy: number; trust: number },
): Experience {
  return {
    id,
    summary: `${id} 요약`,
    feeling: "소감",
    importance,
    at,
    sessionId: "s",
    moodReasons: [],
    moodDelta: { stress: 0, dopamine: 0 },
    ...(relationship === undefined ? {} : { relationship }),
  };
}

function proposal(stage: number, text = "대기 서술"): StageProposal {
  return { stage, text, evidence: ["근거"], createdAt: "2026-12-10T09:00:00.000Z", request: null };
}

function approved(stage: number) {
  return { stage, text: `${stage}단계 서술`, approvedAt: "2026-12-01T09:00:00.000Z", evidence: [] };
}

interface Setup {
  disk: FakeDisk;
  model: ReturnType<typeof vi.fn<StageProposalModel>>;
  warnings: string[];
  tracker: ReturnType<typeof createRelationshipTracker>;
}

function setup(
  initial: RelationshipFile,
  options: { rules?: RelationshipRules; model?: StageProposalModel; experiences?: Experience[] } = {},
): Setup {
  const disk = fakeDisk(initial);
  const model = vi.fn<StageProposalModel>(options.model ?? (async () => DRAFT));
  const warnings: string[] = [];
  const tracker = createRelationshipTracker({
    profile: PROFILE,
    initialFile: initial,
    rules: options.rules ?? RULES,
    update: disk.update,
    model,
    experiences: () => options.experiences ?? [],
    clock: () => NOW,
    onWarning: (message) => warnings.push(message),
  });
  return { disk, model, warnings, tracker };
}

/** 대기 중인 마이크로태스크(가짜 디스크·모델은 타이머가 없다)를 모두 흘려 보낸다. */
function settle(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function inputAt(model: Setup["model"], index: number): StageProposalInput {
  const call = model.mock.calls[index];
  if (call === undefined) throw new Error(`모델 호출 ${index}번이 없습니다`);
  return call[0];
}

describe("원장 기록", () => {
  it("관계 변화가 있는 경험만 항목이 되고 스냅샷이 오른다. 같은 id는 한 번", async () => {
    const { disk, tracker } = setup(fileWith());
    const counted = experience("e1", "2026-12-14T09:00:00.000Z", 2, { intimacy: 2, trust: 1 });
    await tracker.addExperiences([
      counted,
      experience("e2", "2026-12-14T09:10:00.000Z", 3, { intimacy: 0, trust: 0 }),
      experience("e3", "2026-12-14T09:20:00.000Z", 3),
    ]);
    await tracker.addExperiences([counted]);

    expect(disk.file.entries).toEqual([
      { id: "e1", at: "2026-12-14T09:00:00.000Z", importance: 2, intimacy: 2, trust: 1 },
    ]);
    expect(disk.file.snapshot.intimacy).toBe(12);
    expect(disk.file.snapshot.trust).toBe(11);
    expect(disk.file.snapshot.appliedEntries).toBe(1);
  });

  it("같은 함께한 날을 두 번 넣어도 하나", async () => {
    const { disk, tracker } = setup(fileWith());
    await tracker.addTogetherDay("2026-12-14");
    await tracker.addTogetherDay("2026-12-14");
    expect(disk.file.togetherDays).toEqual(["2026-12-14"]);
    expect(disk.file.snapshot.intimacy).toBe(11);
  });

  it("저장 실패는 경고 한 번, 메모리에는 반영, 다음 갱신 때 함께 다시 저장한다", async () => {
    const { disk, tracker, warnings } = setup(fileWith());
    disk.error = new Error("디스크 오류");

    await expect(
      tracker.addExperiences([experience("e1", "2026-12-14T09:00:00.000Z", 2, { intimacy: 2, trust: 0 })]),
    ).resolves.toBeUndefined();
    await expect(tracker.addTogetherDay("2026-12-14")).resolves.toBeUndefined();

    expect(warnings).toEqual(["인격 관계를 저장하지 못했습니다: 디스크 오류"]);
    expect(tracker.current().entries.map((entry) => entry.id)).toEqual(["e1"]);
    expect(tracker.current().togetherDays).toEqual(["2026-12-14"]);
    expect(tracker.snapshot().intimacy).toBe(13);
    expect(disk.file.entries).toEqual([]);

    disk.error = null;
    await tracker.addTogetherDay("2026-12-15");
    expect(disk.file.entries.map((entry) => entry.id)).toEqual(["e1"]);
    expect(disk.file.togetherDays).toEqual(["2026-12-14", "2026-12-15"]);
    expect(disk.file.snapshot.intimacy).toBe(14);
    expect(warnings).toHaveLength(1);
  });

  it("start도 저장 실패에 reject하지 않는다", async () => {
    const { disk, tracker } = setup(fileWith({}, {}, DEFAULT_RELATIONSHIP_RULES));
    disk.error = new Error("디스크 오류");
    await expect(tracker.start()).resolves.toBeUndefined();
  });
});

describe("start", () => {
  const changedRules: RelationshipRules = {
    ...structuredClone(RULES),
    experience: { ...RULES.experience, negativeFactor: 0.7 },
  };

  it("규칙이 다르면 이력에 rulesChanged를 남기고 수치는 그대로 둔다", async () => {
    const { disk, tracker } = setup(fileWith({ intimacy: 15 }), { rules: changedRules });
    await tracker.start();
    expect(disk.file.history.map((event) => event.kind)).toEqual(["rulesChanged"]);
    expect(disk.file.history[0]?.detail).toBe("experience.negativeFactor 0.5 → 0.7");
    expect(disk.file.snapshot.rules.experience.negativeFactor).toBe(0.7);
    expect(disk.file.snapshot.intimacy).toBe(15);
  });

  it("규칙 변경 저장이 실패하면 다음 갱신 때 함께 저장한다", async () => {
    const { disk, tracker } = setup(fileWith(), { rules: changedRules });
    disk.error = new Error("디스크 오류");
    await tracker.start();
    disk.error = null;
    await tracker.addTogetherDay("2026-12-14");
    expect(disk.file.history.map((event) => event.kind)).toEqual(["rulesChanged"]);
    expect(disk.file.togetherDays).toEqual(["2026-12-14"]);
  });

  it("규칙이 같고 새 것이 없으면 디스크 파일이 그대로다", async () => {
    const initial = fileWith();
    const { disk, tracker, model } = setup(initial);
    await tracker.start();
    await settle();
    expect(disk.file).toBe(initial);
    expect(model).not.toHaveBeenCalled();
  });

  it("이미 대기 없이 확정보다 높은 단계면 start 뒤 모델을 한 번 부른다", async () => {
    const { disk, tracker, model } = setup(fileWith({ intimacy: 22, stage: 1 }));
    await tracker.start();
    await vi.waitFor(() => expect(disk.file.stages.pending).not.toBeNull());
    await settle();
    expect(model).toHaveBeenCalledTimes(1);
  });
});

describe("단계 서술 제안", () => {
  const rising = experience("up", "2026-12-14T09:00:00.000Z", 3, { intimacy: 3, trust: 0 });

  it("1단계에 오르면 모델을 한 번 불러 대기에 넣는다", async () => {
    const { disk, tracker, model } = setup(fileWith({ intimacy: 18 }));
    await tracker.addExperiences([rising]);
    await vi.waitFor(() => expect(disk.file.stages.pending).not.toBeNull());

    expect(model).toHaveBeenCalledTimes(1);
    expect(inputAt(model, 0).stage).toBe(1);
    expect(inputAt(model, 0).request).toBeNull();
    expect(disk.file.stages.pending).toEqual({
      stage: 1,
      text: DRAFT.text,
      evidence: DRAFT.evidence,
      createdAt: NOW.toISOString(),
      request: null,
    });
  });

  it("실패하면 횟수를 올리고 다음 갱신 때 다시 부른다. 세 번 실패하면 다음 단계까지 부르지 않는다", async () => {
    const { disk, tracker, model } = setup(fileWith({ intimacy: 18 }), {
      model: async () => {
        throw new Error("시간 초과");
      },
    });
    await tracker.addExperiences([rising]);
    await vi.waitFor(() => expect(disk.file.stages.proposalFailures).toBe(1));
    await settle();
    expect(model).toHaveBeenCalledTimes(1);

    await tracker.addTogetherDay("2026-12-15");
    await vi.waitFor(() => expect(disk.file.stages.proposalFailures).toBe(2));
    await tracker.addTogetherDay("2026-12-16");
    await vi.waitFor(() => expect(disk.file.stages.proposalFailures).toBe(3));
    await tracker.addTogetherDay("2026-12-17");
    await settle();
    expect(model).toHaveBeenCalledTimes(3);
    expect(disk.file.snapshot.stage).toBe(1);

    await tracker.addExperiences([experience("up2", "2026-12-18T09:00:00.000Z", 3, { intimacy: 3, trust: 0 })]);
    await vi.waitFor(() => expect(model).toHaveBeenCalledTimes(4));
    expect(disk.file.snapshot.stage).toBe(2);
    expect(inputAt(model, 3).stage).toBe(2);
  });

  it("이미 확정된 단계로 다시 오르면 모델을 부르지 않는다", async () => {
    const { disk, tracker, model } = setup(fileWith({ intimacy: 16, stage: 1 }, { approved: [approved(1)] }));
    await tracker.addExperiences([experience("down", "2026-12-14T09:00:00.000Z", 3, { intimacy: -2, trust: 0 })]);
    expect(disk.file.snapshot.intimacy).toBe(13);
    expect(disk.file.snapshot.stage).toBe(0);

    await tracker.addExperiences([experience("up1", "2026-12-14T09:10:00.000Z", 3, { intimacy: 3, trust: 0 })]);
    await tracker.addExperiences([experience("up2", "2026-12-15T09:00:00.000Z", 3, { intimacy: 3, trust: 0 })]);
    await settle();
    expect(disk.file.snapshot.intimacy).toBe(22);
    expect(disk.file.snapshot.stage).toBe(1);
    expect(model).not.toHaveBeenCalled();
  });

  it("ensureProposal을 동시에 두 번 불러도 모델은 한 번, 그사이 다른 창이 넣은 대기는 남는다", async () => {
    let finish: (draft: typeof DRAFT) => void = () => {};
    const { disk, tracker, model } = setup(fileWith({ intimacy: 22, stage: 1 }), {
      model: () => new Promise((resolve) => (finish = resolve)),
    });
    const first = tracker.ensureProposal();
    const second = tracker.ensureProposal();
    const otherWindow = proposal(1, "다른 창 서술");
    disk.file = { ...disk.file, stages: { ...disk.file.stages, pending: otherWindow } };

    finish(DRAFT);
    await Promise.all([first, second]);
    expect(model).toHaveBeenCalledTimes(1);
    expect(disk.file.stages.pending).toEqual(otherWindow);
    expect(tracker.current().stages.pending).toEqual(otherWindow);
  });

  it("낡은 높은 단계 대기가 있으면 현재 단계 제안을 만들어 그 대기를 바꾼다", async () => {
    const { disk, tracker, model } = setup(fileWith({ intimacy: 22, stage: 1 }, { pending: proposal(2, "낡은 2단계") }));
    await tracker.ensureProposal();
    expect(model).toHaveBeenCalledTimes(1);
    expect(inputAt(model, 0).stage).toBe(1);
    expect(disk.file.stages.pending).toMatchObject({ stage: 1, text: DRAFT.text });
  });

  it("현재 단계 이하 대기가 있으면 새로 만들지 않는다", async () => {
    const { tracker, model } = setup(fileWith({ intimacy: 31, stage: 2 }, { pending: proposal(1) }));
    await tracker.ensureProposal();
    expect(model).not.toHaveBeenCalled();
  });

  it("더 높은 단계만 확정돼 있고 현재 단계가 확정되지 않았으면 현재 단계 제안을 만든다", async () => {
    const { disk, tracker, model } = setup(fileWith({ intimacy: 22, stage: 1 }, { approved: [approved(2)] }));
    await tracker.ensureProposal();
    expect(inputAt(model, 0).stage).toBe(1);
    expect(disk.file.stages.pending?.stage).toBe(1);
  });

  it("3단계에서 규칙의 단계가 두 개로 줄면 start 때 2단계로 다시 정하고 2단계 제안을 만든다", async () => {
    const twoStages: RelationshipRules = { ...structuredClone(RULES), stages: [20, 30] };
    const threeStages: RelationshipRules = { ...structuredClone(RULES), stages: [20, 30, 40] };
    const initial = fileWith({ intimacy: 45, stage: 3 }, { approved: [approved(1)] }, threeStages);
    const { disk, tracker, model } = setup(initial, { rules: twoStages });
    await tracker.start();
    await vi.waitFor(() => expect(disk.file.stages.pending).not.toBeNull());
    await settle();
    expect(disk.file.snapshot.stage).toBe(2);
    expect(model).toHaveBeenCalledTimes(1);
    expect(inputAt(model, 0).stage).toBe(2);
    expect(disk.file.stages.pending?.stage).toBe(2);
  });

  it("단계 수가 줄어 다시 정한 단계가 이미 확정이면 제안을 만들지 않는다", async () => {
    const threeStages: RelationshipRules = { ...structuredClone(RULES), stages: [20, 30, 40] };
    const initial = fileWith({ intimacy: 45, stage: 3 }, { approved: [approved(2)] }, threeStages);
    const { tracker, model } = setup(initial, { rules: RULES });
    await tracker.start();
    await settle();
    expect(model).not.toHaveBeenCalled();
  });

  it("제안 입력의 기억은 그 시점의 experiences()에서 고른다", async () => {
    const memories = [experience("m1", "2026-12-13T09:00:00.000Z", 3)];
    const { tracker, model } = setup(fileWith({ intimacy: 22, stage: 1 }), { experiences: memories });
    await tracker.ensureProposal();
    expect(inputAt(model, 0).memories.map((item) => item.id)).toEqual(["m1"]);
  });
});

describe("approve", () => {
  it("확정에 넣고 대기를 비운다. 더 높은 단계가 남았으면 제안을 확인한다", async () => {
    const pending = proposal(1);
    const { disk, tracker, model } = setup(fileWith({ intimacy: 31, stage: 2 }, { pending }));

    await expect(tracker.approve(pending)).resolves.toEqual({ ok: true });
    expect(disk.file.stages.approved).toEqual([
      { stage: 1, text: pending.text, approvedAt: NOW.toISOString(), evidence: pending.evidence },
    ]);

    await vi.waitFor(() => expect(disk.file.stages.pending?.stage).toBe(2));
    expect(model).toHaveBeenCalledTimes(1);
    expect(inputAt(model, 0).stage).toBe(2);
  });

  it("확정 단계가 현재 단계면 대기가 비고 모델을 부르지 않는다", async () => {
    const pending = proposal(1);
    const { disk, tracker, model } = setup(fileWith({ intimacy: 22, stage: 1 }, { pending }));
    await tracker.approve(pending);
    await settle();
    expect(disk.file.stages.pending).toBeNull();
    expect(model).not.toHaveBeenCalled();
  });

  it("저장 실패면 이유를 돌려준다", async () => {
    const pending = proposal(1);
    const { disk, tracker } = setup(fileWith({ intimacy: 22, stage: 1 }, { pending }));
    disk.error = new Error("디스크 오류");
    await expect(tracker.approve(pending)).resolves.toEqual({ ok: false, reason: "디스크 오류" });
  });
});

describe("rewrite", () => {
  it("요청을 붙여 대기의 단계로 다시 만들고 대기를 바꾼다", async () => {
    const { disk, tracker, model } = setup(fileWith({ intimacy: 31, stage: 2 }, { pending: proposal(1) }));
    const result = await tracker.rewrite("좀 더 다정하게");

    const expected: StageProposal = {
      stage: 1,
      text: DRAFT.text,
      evidence: DRAFT.evidence,
      createdAt: NOW.toISOString(),
      request: "좀 더 다정하게",
    };
    expect(result).toEqual({ ok: true, proposal: expected });
    expect(inputAt(model, 0).request).toBe("좀 더 다정하게");
    expect(inputAt(model, 0).stage).toBe(1);
    expect(disk.file.stages.pending).toEqual(expected);
  });

  it("모델 실패면 대기와 실패 횟수를 그대로 둔다", async () => {
    const pending = proposal(1);
    const { disk, tracker } = setup(fileWith({ intimacy: 22, stage: 1 }, { pending, proposalFailures: 2 }), {
      model: async () => {
        throw new Error("시간 초과");
      },
    });
    await expect(tracker.rewrite(null)).resolves.toEqual({ ok: false, kind: "failed", reason: "시간 초과" });
    expect(disk.file.stages.pending).toEqual(pending);
    expect(disk.file.stages.proposalFailures).toBe(2);
  });

  it("대기가 없으면 알린다", async () => {
    const { tracker, model } = setup(fileWith());
    await expect(tracker.rewrite(null)).resolves.toEqual({ ok: false, kind: "noPending" });
    expect(model).not.toHaveBeenCalled();
  });

  it("저장 실패면 이유를 돌려준다", async () => {
    const { disk, tracker } = setup(fileWith({ intimacy: 22, stage: 1 }, { pending: proposal(1) }));
    disk.error = new Error("디스크 오류");
    await expect(tracker.rewrite(null)).resolves.toEqual({ ok: false, kind: "failed", reason: "디스크 오류" });
  });

  it("모델을 기다리는 중 abort되면 대기를 바꾸지 않고 aborted를 돌려준다", async () => {
    const pending = proposal(1);
    const controller = new AbortController();
    let seenSignal: AbortSignal | undefined;
    const { disk, tracker } = setup(fileWith({ intimacy: 22, stage: 1 }, { pending }), {
      model: async (_input, signal) => {
        seenSignal = signal;
        controller.abort();
        return DRAFT;
      },
    });
    await expect(tracker.rewrite(null, controller.signal)).resolves.toEqual({ ok: false, kind: "aborted" });
    expect(seenSignal).toBe(controller.signal);
    expect(disk.file.stages.pending).toEqual(pending);
    expect(disk.writes).toEqual([]);
  });

  it("모델이 abort로 던져도 aborted를 돌려준다", async () => {
    const controller = new AbortController();
    const { disk, tracker } = setup(fileWith({ intimacy: 22, stage: 1 }, { pending: proposal(1) }), {
      model: async () => {
        controller.abort();
        throw new Error("aborted");
      },
    });
    await expect(tracker.rewrite(null, controller.signal)).resolves.toEqual({ ok: false, kind: "aborted" });
    expect(disk.file.stages.pending).toEqual(proposal(1));
  });
});

describe("다시 계산", () => {
  function ledgerFile(): RelationshipFile {
    return fileWith({ intimacy: 40, trust: 30, stage: 2, appliedEntries: 1, appliedDays: 1 });
  }

  function withLedger(file: RelationshipFile): RelationshipFile {
    return {
      ...file,
      entries: [{ id: "e1", at: "2026-12-10T09:00:00.000Z", importance: 2, intimacy: 2, trust: 1 }],
      togetherDays: ["2026-12-10"],
    };
  }

  it("previewRecompute의 after는 현재 파일을 규칙으로 다시 계산한 스냅샷", () => {
    const initial = withLedger(ledgerFile());
    const { tracker } = setup(initial);
    const preview = tracker.previewRecompute();
    expect(preview.before).toEqual(initial.snapshot);
    expect(preview.after).toEqual(recomputeSnapshot(initial, RULES));
    expect(preview.after.intimacy).toBe(13);
  });

  it("recompute는 디스크 스냅샷을 바꾸고 바뀐 수치를 알려 준다", async () => {
    const initial = withLedger(ledgerFile());
    const { disk, tracker } = setup(initial);
    const { after } = tracker.previewRecompute();

    await expect(tracker.recompute()).resolves.toEqual({
      ok: true,
      detail: formatValueChange(initial.snapshot, after),
    });
    expect(disk.file.snapshot).toEqual(after);
    expect(disk.file.history.map((event) => event.kind)).toEqual(["recomputed"]);
  });

  it("저장 실패면 이유를 돌려준다", async () => {
    const { disk, tracker } = setup(withLedger(ledgerFile()));
    disk.error = new Error("디스크 오류");
    await expect(tracker.recompute()).resolves.toEqual({ ok: false, reason: "디스크 오류" });
  });
});

/** 테스트가 직접 끝내는 Promise. */
function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  let reject: (error: Error) => void = () => {};
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("다른 창과의 경합", () => {
  it("recompute로 단계가 오르면 제안을 확인한다", async () => {
    const days = ["2026-12-10", "2026-12-11", "2026-12-12"];
    const initial: RelationshipFile = {
      ...fileWith({ intimacy: 10, stage: 0, appliedEntries: 3 }),
      entries: days.map((date, index) => ({
        id: `e${index}`,
        at: `${date}T09:00:00.000Z`,
        importance: 3,
        intimacy: 3,
        trust: 0,
      })),
    };
    const { disk, tracker, model } = setup(initial);
    await tracker.recompute();
    expect(disk.file.snapshot.stage).toBe(1);
    await vi.waitFor(() => expect(disk.file.stages.pending?.stage).toBe(1));
    expect(model).toHaveBeenCalledTimes(1);
  });

  it("생성이 실패해도 그사이 다른 창이 대기를 넣었으면 실패로 세지 않는다", async () => {
    const draft = deferred<typeof DRAFT>();
    const { disk, tracker } = setup(fileWith({ intimacy: 22, stage: 1 }), { model: () => draft.promise });
    const running = tracker.ensureProposal();
    const otherWindow = proposal(1, "다른 창 서술");
    disk.file = { ...disk.file, stages: { ...disk.file.stages, pending: otherWindow } };
    draft.reject(new Error("시간 초과"));
    await running;
    expect(disk.file.stages.proposalFailures).toBe(0);
    expect(disk.file.stages.pending).toEqual(otherWindow);
  });

  it("저장 도중 들어온 항목은 그 저장 결과에 없어도 잃지 않고 다음 저장으로 쓴다", async () => {
    const { disk, tracker } = setup(fileWith());
    const gate = deferred<void>();
    disk.gate = gate.promise;
    const first = tracker.addExperiences([experience("e1", "2026-12-14T09:00:00.000Z", 1, { intimacy: 1, trust: 0 })]);
    // 첫 저장이 update 안(gate 앞)에서 멈춘 것을 확인한 뒤 다음 항목을 넣는다.
    await vi.waitFor(() => expect(disk.updateCalls).toBe(1));
    const second = tracker.addExperiences([experience("e2", "2026-12-14T09:10:00.000Z", 1, { intimacy: 1, trust: 0 })]);
    const third = tracker.addTogetherDay("2026-12-14");
    disk.gate = null;
    gate.resolve();
    await Promise.all([first, second, third]);

    expect(disk.writes[0]?.entries.map((entry) => entry.id)).toEqual(["e1"]);
    expect(disk.writes[0]?.togetherDays).toEqual([]);
    expect(disk.file.entries.map((entry) => entry.id)).toEqual(["e1", "e2"]);
    expect(disk.file.togetherDays).toEqual(["2026-12-14"]);
    expect(tracker.current().entries.map((entry) => entry.id)).toEqual(["e1", "e2"]);
    expect(tracker.current().togetherDays).toEqual(["2026-12-14"]);
  });

  it("rewrite 중 다른 창이 제안을 바꿨으면 쓰지 않고 알린다", async () => {
    const draft = deferred<typeof DRAFT>();
    const { disk, tracker } = setup(fileWith({ intimacy: 31, stage: 2 }, { pending: proposal(1) }), {
      model: () => draft.promise,
    });
    const running = tracker.rewrite("좀 더 다정하게");
    const otherPending = proposal(2, "다른 창 2단계 서술");
    disk.file = {
      ...disk.file,
      stages: { approved: [approved(1)], pending: otherPending, proposalFailures: 0 },
    };
    draft.resolve(DRAFT);
    await expect(running).resolves.toEqual({ ok: false, kind: "changed" });
    expect(disk.file.stages.pending).toEqual(otherPending);
  });

  it("approve 때 디스크 대기가 다른 단계면 확정만 넣고 그 대기는 남긴다", async () => {
    const pending = proposal(1);
    const { disk, tracker } = setup(fileWith({ intimacy: 31, stage: 2 }, { pending }));
    const otherPending = proposal(2, "다른 창 2단계 서술");
    disk.file = {
      ...disk.file,
      stages: { approved: [approved(1)], pending: otherPending, proposalFailures: 0 },
    };
    await expect(tracker.approve(pending)).resolves.toEqual({ ok: true });
    expect(disk.file.stages.pending).toEqual(otherPending);
    expect(disk.file.stages.approved).toEqual([
      { stage: 1, text: pending.text, approvedAt: NOW.toISOString(), evidence: pending.evidence },
    ]);
  });

  it("생성 중 스냅샷 단계가 내려갔으면 대기를 넣지 않고 실패로도 세지 않는다", async () => {
    const draft = deferred<typeof DRAFT>();
    const { disk, tracker } = setup(fileWith({ intimacy: 22, stage: 1 }), { model: () => draft.promise });
    const running = tracker.ensureProposal();
    disk.file = { ...disk.file, snapshot: { ...disk.file.snapshot, intimacy: 12, stage: 0 } };
    draft.resolve(DRAFT);
    await running;
    expect(disk.file.stages.pending).toBeNull();
    expect(disk.file.stages.proposalFailures).toBe(0);
  });
});
