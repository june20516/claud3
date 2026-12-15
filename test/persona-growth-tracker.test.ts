import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { validateProposedOps } from "../src/persona/growth/changes.js";
import type { ChangeOp } from "../src/persona/growth/changes.js";
import type { GrowthDraftModel, GrowthDraftOutput } from "../src/persona/growth/draft.js";
import { emptyGrowthFile } from "../src/persona/growth/ledger.js";
import type { ChangeSet, GrowthDraft, GrowthFile } from "../src/persona/growth/ledger.js";
import { profileFingerprint } from "../src/persona/growth/project.js";
import { DEFAULT_GROWTH_RULES } from "../src/persona/growth/rules.js";
import type { GrowthRules } from "../src/persona/growth/rules.js";
import { createGrowthTracker } from "../src/persona/growth/tracker.js";
import type { GrowthTrackerDeps } from "../src/persona/growth/tracker.js";
import type { Experience } from "../src/persona/memory/experience.js";
import type { PersonaProfile } from "../src/persona/profile.js";

const PROFILE = JSON.parse(
  readFileSync(new URL("./fixtures/persona-rapi.json", import.meta.url), "utf8"),
) as PersonaProfile;

const NOW = new Date("2026-12-20T12:00:00.000Z");
const AT = NOW.toISOString();

function experience(id: string, at: string): Experience {
  return { id, summary: `${id} 요약`, feeling: `${id} 소감`, importance: 3, at, sessionId: "s", moodReasons: [], moodDelta: { stress: 0, dopamine: 0 } };
}

/** 중요도 합 12: 기본 규칙의 minWeight를 채운다. */
const FOUR = [1, 2, 3, 4].map((n) => experience(`e${n}`, `2026-12-1${n}T12:00:00.000Z`));

const ADD_PHRASE: ChangeOp = { op: "add", path: "catchphrases", item: "새 말버릇" };

function summarySet(after: string, before = PROFILE.summary, base = PROFILE.summary): ChangeOp {
  return { op: "set", path: "summary", before, after, base };
}

function changeSet(id: string, ops: ChangeOp[], extra: Partial<ChangeSet> = {}): ChangeSet {
  return { id, message: `${id} 메시지`, ops, evidence: [], userReply: null, approvedAt: "2026-12-01T09:00:00.000Z", ...extra };
}

function draft(ops: ChangeOp[], id = "d-1"): GrowthDraft {
  return { id, createdAt: "2026-12-10T09:00:00.000Z", note: "조금 달라졌어요", ops, evidence: [] };
}

function growthFile(patch: Partial<GrowthFile> = {}): GrowthFile {
  return { ...emptyGrowthFile(), ...patch };
}

interface FakeDisk {
  file: GrowthFile;
  /** 마지막으로 쓴 current 프로필. */
  current: PersonaProfile | null;
  error: Error | null;
  updateCalls: number;
  update: GrowthTrackerDeps["update"];
}

function fakeDisk(file: GrowthFile): FakeDisk {
  const disk: FakeDisk = {
    file,
    current: null,
    error: null,
    updateCalls: 0,
    update: async (mutate) => {
      disk.updateCalls += 1;
      if (disk.error !== null) throw disk.error;
      disk.file = mutate(disk.file);
      return disk.file;
    },
  };
  return disk;
}

/** store의 syncCurrentProfile처럼 (잠금 안에서) 지금 디스크 파일로 plan을 부르고 current·next를 쓴다. */
function fakeSyncCurrent(
  disk: FakeDisk,
  writeCurrent: (profile: PersonaProfile) => Promise<void>,
  beforeSync: () => Promise<void>,
): GrowthTrackerDeps["syncCurrent"] {
  return async (plan) => {
    await beforeSync();
    const file = disk.file;
    const result = plan(file);
    if (result === null) return file;
    await writeCurrent(result.profile);
    disk.current = result.profile;
    if (disk.error !== null) throw disk.error;
    disk.file = result.next;
    return result.next;
  };
}

interface SetupOptions {
  original?: PersonaProfile;
  rules?: GrowthRules;
  model?: GrowthDraftModel;
  experiences?: Experience[];
  stageText?: () => string | null;
  writeCurrent?: (profile: PersonaProfile) => Promise<void>;
  /** 여러 추적기가 디스크 하나를 같이 쓸 때 넘긴다. */
  disk?: FakeDisk;
  /** current 동기화가 디스크를 읽기 전에 기다린다(늦은 창 흉내). */
  beforeSync?: () => Promise<void>;
  /** id 생성기 접두어. 디스크를 같이 쓰는 추적기끼리 id가 겹치지 않게 한다. */
  idPrefix?: string;
}

function setup(initial: GrowthFile, options: SetupOptions = {}) {
  const disk = options.disk ?? fakeDisk(initial);
  const output: GrowthDraftOutput = { change: false, note: "", ops: [], evidence: [] };
  const model = vi.fn<GrowthDraftModel>(options.model ?? (async () => output));
  const writeCurrent = vi.fn<(profile: PersonaProfile) => Promise<void>>(options.writeCurrent ?? (async () => undefined));
  const warnings: string[] = [];
  let idCount = 0;
  const tracker = createGrowthTracker({
    original: options.original ?? PROFILE,
    initialFile: initial,
    rules: options.rules ?? DEFAULT_GROWTH_RULES,
    update: disk.update,
    syncCurrent: fakeSyncCurrent(disk, writeCurrent, options.beforeSync ?? (async () => undefined)),
    model,
    experiences: () => options.experiences ?? [],
    stageText: options.stageText ?? (() => null),
    clock: () => NOW,
    newId: () => `${options.idPrefix ?? "id"}-${++idCount}`,
    onWarning: (message) => warnings.push(message),
  });
  return { disk, model, writeCurrent, warnings, tracker };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("시작", () => {
  it("growth 파일이 없으면 원본으로 열고 current만 쓰며 growth 파일은 만들지 않는다", async () => {
    const { tracker, disk, writeCurrent } = setup(emptyGrowthFile());
    expect(tracker.sessionProfile()).toEqual(PROFILE);
    expect(tracker.projectionValid()).toBe(true);

    await tracker.start();

    expect(writeCurrent).toHaveBeenCalledTimes(1);
    expect(writeCurrent.mock.calls[0]?.[0]).toEqual(PROFILE);
    expect(disk.updateCalls).toBe(0);
  });

  it("묶음이 있으면 투사를 쓰고 projection을 남기며, 그 파일로 다시 열면 쓰지 않는다", async () => {
    const initial = growthFile({ revision: 1, changes: [changeSet("g-1", [summarySet("B")])] });
    const first = setup(initial);
    expect(first.tracker.sessionProfile().summary).toBe("B");

    await first.tracker.start();

    expect(first.writeCurrent).toHaveBeenCalledTimes(1);
    expect(first.writeCurrent.mock.calls[0]?.[0].summary).toBe("B");
    expect(first.disk.file.projection).toEqual({ baseFingerprint: profileFingerprint(PROFILE), revision: 1 });

    const second = setup(first.disk.file);
    await second.tracker.start();
    expect(second.writeCurrent).not.toHaveBeenCalled();
  });

  it("current 쓰기가 실패하면 경고하고 projection을 남기지 않는다", async () => {
    const initial = growthFile({ revision: 1, changes: [changeSet("g-1", [summarySet("B")])] });
    const { tracker, disk, warnings } = setup(initial, {
      writeCurrent: async () => {
        throw new Error("디스크 가득");
      },
    });

    await tracker.start();

    expect(warnings).toEqual(["현재 인격 파일을 쓰지 못했습니다: 디스크 가득"]);
    expect(disk.file.projection).toBeNull();
    expect(tracker.sessionProfile().summary).toBe("B");
  });

  it("투사가 형식에 맞지 않으면 원본으로 열고 경고하며 current를 쓰지 않는다", async () => {
    const broken = { ...PROFILE, speechLevel: "weird" } as unknown as PersonaProfile;
    const initial = growthFile({ revision: 1, changes: [changeSet("g-1", [summarySet("B")])] });
    const { tracker, writeCurrent, warnings } = setup(initial, { original: broken });

    expect(tracker.projectionValid()).toBe(false);
    expect(tracker.sessionProfile()).toBe(broken);

    await tracker.start();

    expect(writeCurrent).not.toHaveBeenCalled();
    expect(warnings).toEqual(["성장을 얹은 인격이 형식에 맞지 않아 원본으로 엽니다"]);
  });

  it("대기 초안에서 before가 지금 값과 다른 set만 버린다", async () => {
    const initial = growthFile({ draft: draft([summarySet("새 소개", "예전 소개"), ADD_PHRASE]) });
    const { tracker, disk } = setup(initial);

    await tracker.start();

    expect(disk.file.draft?.ops).toEqual([ADD_PHRASE]);
    expect(tracker.current().draft?.ops).toEqual([ADD_PHRASE]);
  });

  it("대기 초안의 연산이 모두 어긋나면 초안을 비운다", async () => {
    const gone: ChangeOp = { op: "remove", path: "catchphrases", item: "사라진 말버릇" };
    const initial = growthFile({ draft: draft([summarySet("새 소개", "예전 소개"), gone]) });
    const { tracker, disk } = setup(initial);

    await tracker.start();

    expect(disk.file.draft).toBeNull();
  });

  it("이미 승인된 set의 base가 원본과 다르면 충돌로 보이고 성장 값을 쓴다", () => {
    const initial = growthFile({ revision: 1, changes: [changeSet("g-1", [summarySet("B", "옛 원본", "옛 원본")])] });
    const { tracker } = setup(initial);

    expect(tracker.sessionConflicts().map((conflict) => conflict.path)).toEqual(["summary"]);
    expect(tracker.sessionProfile().summary).toBe("B");
  });

  it("가중치를 채운 상태로 시작하면 모델을 한 번 부른다", async () => {
    const { tracker, model } = setup(emptyGrowthFile(), { experiences: FOUR });

    await tracker.start();
    await tracker.ensureDraft();

    expect(model).toHaveBeenCalledTimes(1);
  });

  it("대기 초안이 모두 유효하면 growth 파일을 다시 쓰지 않는다", async () => {
    const initial = growthFile({
      draft: draft([ADD_PHRASE]),
      projection: { baseFingerprint: profileFingerprint(PROFILE), revision: 0 },
    });
    const { tracker, disk } = setup(initial);

    await tracker.start();

    expect(disk.updateCalls).toBe(0);
    expect(disk.file).toBe(initial);
  });

  it("저장이 실패해도 reject하지 않는다", async () => {
    const initial = growthFile({ revision: 1, changes: [changeSet("g-1", [summarySet("B")])] });
    const { tracker, disk } = setup(initial);
    disk.error = new Error("잠금 실패");

    await expect(tracker.start()).resolves.toBeUndefined();
  });
});

describe("초안", () => {
  it("가중치가 차면 모델을 한 번 불러 거른 초안을 저장한다", async () => {
    const rules: GrowthRules = { ...DEFAULT_GROWTH_RULES, maxOps: 2 };
    const { tracker, disk, model } = setup(emptyGrowthFile(), {
      rules,
      experiences: FOUR,
      stageText: () => "선배를 믿고 따른다.",
      model: async () => ({
        change: true,
        note: "말버릇이 늘었어요",
        ops: [{ op: "add", path: "catchphrases", item: "새 말버릇" }, { op: "set", path: "name", after: "x" }],
        evidence: ["e1", "없는-기억"],
      }),
    });

    await tracker.addExperiences(FOUR);
    await tracker.ensureDraft();

    expect(model).toHaveBeenCalledTimes(1);
    const input = model.mock.calls[0]?.[0];
    expect(input?.profile).toEqual(tracker.latestProfile());
    expect(input?.stageText).toBe("선배를 믿고 따른다.");
    expect(input?.maxOps).toBe(2);
    expect(input?.memories.map((item) => item.id).sort()).toEqual(["e1", "e2", "e3", "e4"]);
    expect(disk.file.draft).toEqual({ id: "id-1", createdAt: AT, note: "말버릇이 늘었어요", ops: [ADD_PHRASE], evidence: ["e1"] });
  });

  it("change가 false면 nothing을 남긴다", async () => {
    const { tracker, disk } = setup(emptyGrowthFile(), {
      experiences: FOUR,
      model: async () => ({ change: false, note: "", ops: [ADD_PHRASE], evidence: [] }),
    });

    await tracker.ensureDraft();

    expect(disk.file.draft).toBeNull();
    expect(disk.file.lastCheckedAt).toBe(AT);
    expect(disk.file.history).toEqual([{ kind: "nothing", at: AT }]);
  });

  it("남은 연산이 없으면 nothing을 남긴다", async () => {
    const { tracker, disk } = setup(emptyGrowthFile(), {
      experiences: FOUR,
      model: async () => ({ change: true, note: "메모", ops: [{ op: "set", path: "name", after: "x" }], evidence: [] }),
    });

    await tracker.ensureDraft();

    expect(disk.file.draft).toBeNull();
    expect(disk.file.history.map((event) => event.kind)).toEqual(["nothing"]);
  });

  it("모델이 실패하면 실패 횟수를 올리고, 세 번째 실패 뒤에는 같은 기억으로 다시 부르지 않는다", async () => {
    const { tracker, disk, model } = setup(emptyGrowthFile(), {
      experiences: FOUR,
      model: async () => {
        throw new Error("시간 초과");
      },
    });

    await tracker.ensureDraft();
    expect(disk.file.draftFailures).toBe(1);

    await tracker.ensureDraft();
    await tracker.ensureDraft();
    expect(disk.file.draftFailures).toBe(0);
    expect(disk.file.lastCheckedAt).toBe(AT);

    await tracker.ensureDraft();
    expect(model).toHaveBeenCalledTimes(3);
  });

  it("동시에 두 번 불러도 모델은 한 번이다", async () => {
    const gate = deferred<GrowthDraftOutput>();
    const { tracker, model } = setup(emptyGrowthFile(), { experiences: FOUR, model: () => gate.promise });

    const first = tracker.ensureDraft();
    const second = tracker.ensureDraft();
    gate.resolve({ change: false, note: "", ops: [], evidence: [] });
    await Promise.all([first, second]);

    expect(model).toHaveBeenCalledTimes(1);
  });

  it("만드는 동안 다른 창이 초안을 넣었으면 그 초안을 남긴다", async () => {
    const gate = deferred<GrowthDraftOutput>();
    const { tracker, disk } = setup(emptyGrowthFile(), { experiences: FOUR, model: () => gate.promise });
    const other = draft([ADD_PHRASE], "d-other");

    const running = tracker.ensureDraft();
    disk.file = { ...disk.file, draft: other };
    gate.resolve({ change: true, note: "메모", ops: [{ op: "add", path: "avoid", item: "새 피할 표현" }], evidence: [] });
    await running;

    expect(disk.file.draft).toEqual(other);
    expect(tracker.current().draft).toEqual(other);
  });

  it("만드는 동안 다른 창이 거절했으면 초안을 넣지 않는다", async () => {
    const gate = deferred<GrowthDraftOutput>();
    const { tracker, disk } = setup(emptyGrowthFile(), { experiences: FOUR, model: () => gate.promise });

    const running = tracker.ensureDraft();
    disk.file = { ...disk.file, lastDecisionAt: AT, lastCheckedAt: AT, history: [{ kind: "declined", at: AT, detail: "다른 창" }] };
    gate.resolve({ change: true, note: "메모", ops: [ADD_PHRASE], evidence: [] });
    await running;

    expect(disk.file.draft).toBeNull();
    expect(disk.file.history.map((event) => event.kind)).toEqual(["declined"]);
  });

  it("만드는 동안 다른 창이 승인했으면 바꿀 것 없음도 남기지 않는다", async () => {
    const gate = deferred<GrowthDraftOutput>();
    const { tracker, disk } = setup(emptyGrowthFile(), { experiences: FOUR, model: () => gate.promise });

    const running = tracker.ensureDraft();
    disk.file = { ...disk.file, revision: 1, changes: [changeSet("g-other", [ADD_PHRASE])] };
    gate.resolve({ change: false, note: "", ops: [], evidence: [] });
    await running;

    expect(disk.file.history).toEqual([]);
    expect(disk.file.lastCheckedAt).toBeNull();
  });

  it("입력 준비가 실패하면 모델을 부르지 않고 실패 횟수도 올리지 않는다", async () => {
    const { tracker, disk, model } = setup(emptyGrowthFile(), {
      experiences: FOUR,
      stageText: () => {
        throw new Error("관계 읽기 실패");
      },
    });

    await expect(tracker.ensureDraft()).resolves.toBeUndefined();

    expect(model).not.toHaveBeenCalled();
    expect(disk.file.draftFailures).toBe(0);
    expect(disk.updateCalls).toBe(0);
  });

  it("초안 결과 저장이 실패하면 경고를 한 번만 한다", async () => {
    const { tracker, disk, warnings } = setup(emptyGrowthFile(), { experiences: FOUR });
    disk.error = new Error("잠금 실패");

    await tracker.ensureDraft();
    await tracker.ensureDraft();

    expect(warnings).toEqual(["인격 성장 초안을 저장하지 못했습니다: 잠금 실패"]);
  });
});

describe("approve", () => {
  const input = { message: "선배 덕분에요", ops: [summarySet("B")], evidence: ["e1"], userReply: "좋아" };

  it("묶음을 저장하고 최신 프로필과 current를 바꾸며 세션 프로필은 그대로 둔다", async () => {
    const { tracker, disk, writeCurrent } = setup(growthFile({ draft: draft([ADD_PHRASE]) }));

    await expect(tracker.approve(input)).resolves.toEqual({ ok: true });

    expect(disk.file.changes).toEqual([{ id: "id-1", ...input, approvedAt: AT }]);
    expect(disk.file.revision).toBe(1);
    expect(disk.file.draft).toBeNull();
    expect(tracker.latestProfile().summary).toBe("B");
    expect(tracker.sessionProfile().summary).toBe(PROFILE.summary);
    expect(writeCurrent).toHaveBeenCalledTimes(1);
    expect(writeCurrent.mock.calls[0]?.[0].summary).toBe("B");
    expect(disk.file.projection).toEqual({ baseFingerprint: profileFingerprint(PROFILE), revision: 1 });
  });

  it("같은 경로를 이어 승인하면 두 번째 묶음의 before는 앞 승인 값, base는 원본이다", async () => {
    const { tracker, disk } = setup(emptyGrowthFile());

    await tracker.approve({ ...input, ops: [summarySet("B")] });
    const second = validateProposedOps([{ op: "set", path: "summary", after: "C" }], tracker.latestProfile(), PROFILE, 3);
    await tracker.approve({ ...input, ops: second.ops });

    expect(disk.file.changes[1]?.ops).toEqual([summarySet("C", "B", PROFILE.summary)]);
    expect(tracker.latestProfile().summary).toBe("C");
    expect(tracker.sessionProfile().summary).toBe(PROFILE.summary);
  });

  it("두 창이 이어 승인하고 앞 창의 current 쓰기가 늦어도, 최종 current는 최신 revision 투사이고 메타와 맞는다", async () => {
    const disk = fakeDisk(emptyGrowthFile());
    const gate = deferred<void>();
    let holdA = false;
    const a = setup(emptyGrowthFile(), {
      disk,
      beforeSync: async () => {
        if (holdA) await gate.promise;
      },
    });
    const b = setup(emptyGrowthFile(), { disk, idPrefix: "b" });
    holdA = true;

    const approvingA = a.tracker.approve({ ...input, ops: [summarySet("B")] });
    await vi.waitFor(() => expect(disk.file.revision).toBe(1));
    await expect(b.tracker.approve({ ...input, ops: [ADD_PHRASE] })).resolves.toEqual({ ok: true });
    expect(disk.file.revision).toBe(2);
    gate.resolve();
    await expect(approvingA).resolves.toEqual({ ok: true });

    expect(disk.current?.summary).toBe("B");
    expect(disk.current?.catchphrases).toContain("새 말버릇");
    expect(disk.file.projection).toEqual({ baseFingerprint: profileFingerprint(PROFILE), revision: 2 });
    expect(a.writeCurrent).not.toHaveBeenCalled();
    expect(a.tracker.latestProfile().catchphrases).toContain("새 말버릇");
  });

  it("저장이 실패하면 이유를 돌려주고 메모리를 바꾸지 않는다", async () => {
    const { tracker, disk, writeCurrent } = setup(emptyGrowthFile());
    const before = tracker.current();
    disk.error = new Error("잠금 실패");

    await expect(tracker.approve(input)).resolves.toEqual({ ok: false, reason: "잠금 실패" });

    expect(tracker.current()).toBe(before);
    expect(tracker.latestProfile().summary).toBe(PROFILE.summary);
    expect(writeCurrent).not.toHaveBeenCalled();
  });

  it("current 쓰기가 실패해도 승인은 성공이고 경고만 한다", async () => {
    const { tracker, disk, warnings } = setup(emptyGrowthFile(), {
      writeCurrent: async () => {
        throw new Error("디스크 가득");
      },
    });

    await expect(tracker.approve(input)).resolves.toEqual({ ok: true });

    expect(disk.file.changes).toHaveLength(1);
    expect(warnings).toEqual(["현재 인격 파일을 쓰지 못했습니다: 디스크 가득"]);
  });

  it("승인 뒤 투사가 형식에 맞지 않으면 다음 시작 때 원본으로 열린다고 경고하고 current를 쓰지 않는다", async () => {
    const { tracker, writeCurrent, warnings } = setup(emptyGrowthFile());
    // 도구 검증을 거치지 않은 연산은 형식 밖 항목을 넣을 수 있다.
    const broken: ChangeOp = { op: "add", path: "speechExamples", item: 42 as unknown as string };

    await expect(tracker.approve({ ...input, ops: [broken] })).resolves.toEqual({ ok: true });

    expect(writeCurrent).not.toHaveBeenCalled();
    expect(warnings).toEqual(["성장을 얹은 인격이 형식에 맞지 않아 다음 시작 때 원본으로 열립니다"]);
  });

  it("다른 창이 넣은 묶음이 디스크에 있으면 둘 다 남고 그 뒤에 붙는다", async () => {
    const { tracker, disk } = setup(emptyGrowthFile());
    disk.file = growthFile({ revision: 1, changes: [changeSet("g-other", [ADD_PHRASE])] });

    await tracker.approve(input);

    expect(disk.file.changes.map((change) => change.id)).toEqual(["g-other", "id-1"]);
    expect(tracker.latestProfile().catchphrases).toContain("새 말버릇");
    expect(tracker.latestProfile().summary).toBe("B");
  });
});

describe("decline·withdraw", () => {
  it("decline은 초안을 비우고 이력에 declined와 내용을 남긴다", async () => {
    const { tracker, disk } = setup(growthFile({ draft: draft([ADD_PHRASE]) }));

    await expect(tracker.decline("메시지 · 소개: …")).resolves.toEqual({ ok: true });

    expect(disk.file.draft).toBeNull();
    expect(disk.file.lastDecisionAt).toBe(AT);
    expect(disk.file.lastCheckedAt).toBe(AT);
    expect(disk.file.history).toEqual([{ kind: "declined", at: AT, detail: "메시지 · 소개: …" }]);
  });

  it("withdraw는 초안이 없어도 성공하고 withdrawn을 남긴다", async () => {
    const { tracker, disk } = setup(emptyGrowthFile());

    await expect(tracker.withdraw("이유")).resolves.toEqual({ ok: true });

    expect(disk.file.history).toEqual([{ kind: "withdrawn", at: AT, detail: "이유" }]);
    expect(disk.file.lastDecisionAt).toBe(AT);
  });

  it("저장이 실패하면 이유를 돌려주고 메모리를 바꾸지 않는다", async () => {
    const initial = growthFile({ draft: draft([ADD_PHRASE]) });
    const { tracker, disk } = setup(initial);
    disk.error = new Error("잠금 실패");

    await expect(tracker.decline("내용")).resolves.toEqual({ ok: false, reason: "잠금 실패" });
    await expect(tracker.withdraw("이유")).resolves.toEqual({ ok: false, reason: "잠금 실패" });

    expect(tracker.current()).toBe(initial);
  });
});

describe("undo", () => {
  const initial = growthFile({
    revision: 1,
    changes: [changeSet("g-1", [summarySet("B")])],
    lastDecisionAt: "2026-12-01T09:00:00.000Z",
  });

  it("묶음에 revertedAt을 붙이고 최신 프로필에서 빼며 current를 다시 쓴다", async () => {
    const { tracker, disk, writeCurrent } = setup(initial);

    await expect(tracker.undo("g-1")).resolves.toEqual({ ok: true });

    expect(disk.file.changes[0]?.revertedAt).toBe(AT);
    expect(disk.file.lastDecisionAt).toBe("2026-12-01T09:00:00.000Z");
    expect(tracker.latestProfile().summary).toBe(PROFILE.summary);
    expect(writeCurrent).toHaveBeenCalledTimes(1);
    expect(writeCurrent.mock.calls[0]?.[0].summary).toBe(PROFILE.summary);
  });

  it("readChange는 디스크를 다시 읽어 다른 창이 승인한 묶음을 찾고, 그 묶음을 되돌릴 수 있다", async () => {
    const disk = fakeDisk(emptyGrowthFile());
    const other = setup(emptyGrowthFile(), { disk, idPrefix: "other" });
    const mine = setup(emptyGrowthFile(), { disk });
    await other.tracker.approve({ message: "다른 창", ops: [summarySet("B")], evidence: [], userReply: null });
    expect(mine.tracker.current().changes).toEqual([]);

    const found = await mine.tracker.readChange("other-1");
    expect(found?.message).toBe("다른 창");
    expect(mine.tracker.current().changes).toHaveLength(1);
    expect(mine.tracker.latestProfile().summary).toBe("B");
    await expect(mine.tracker.readChange("없음")).resolves.toBeUndefined();

    await expect(mine.tracker.undo("other-1")).resolves.toEqual({ ok: true });
    expect(disk.file.changes[0]?.revertedAt).toBe(AT);
  });

  it("readChange는 디스크를 읽지 못하면 던진다", async () => {
    const { tracker, disk } = setup(initial);
    disk.error = new Error("잠금 실패");
    await expect(tracker.readChange("g-1")).rejects.toThrow("잠금 실패");
  });

  it("없는 id나 이미 되돌린 id면 missing", async () => {
    const { tracker } = setup(initial);

    await expect(tracker.undo("없음")).resolves.toEqual({ ok: false, kind: "missing" });
    await tracker.undo("g-1");
    await expect(tracker.undo("g-1")).resolves.toEqual({ ok: false, kind: "missing" });
  });

  it("저장이 실패하면 failed와 이유", async () => {
    const { tracker, disk } = setup(initial);
    disk.error = new Error("잠금 실패");

    await expect(tracker.undo("g-1")).resolves.toEqual({ ok: false, kind: "failed", reason: "잠금 실패" });
    expect(tracker.latestProfile().summary).toBe("B");
  });
});
