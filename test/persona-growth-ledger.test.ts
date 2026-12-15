import { describe, expect, it } from "vitest";
import {
  emptyGrowthFile,
  parseGrowthFile,
  withApprovedSet,
  withDecision,
  withDraft,
  withDraftFailure,
  withDraftOps,
  withNothing,
  withProjection,
  withUndone,
} from "../src/persona/growth/ledger.js";
import type { ChangeSet, GrowthDraft, GrowthFile } from "../src/persona/growth/ledger.js";
import type { ChangeOp } from "../src/persona/growth/changes.js";

const T1 = new Date("2026-12-15T01:00:00.000Z");
const T2 = new Date("2026-12-16T02:00:00.000Z");
const T3 = new Date("2026-12-17T03:00:00.000Z");

const addOp: ChangeOp = { op: "add", path: "catchphrases", item: "음, 그렇군요" };
const setOp: ChangeOp = { op: "set", path: "summary", before: "A", after: "B", base: "A" };

function changeSet(id: string, ops: ChangeOp[] = [addOp]): ChangeSet {
  return { id, message: "바뀌고 싶어요", ops, evidence: ["m1"], userReply: null, approvedAt: T1.toISOString() };
}

function draft(ops: ChangeOp[] = [addOp]): GrowthDraft {
  return { id: "d-1", createdAt: T1.toISOString(), note: "메모", ops, evidence: ["m1"] };
}

describe("parseGrowthFile", () => {
  it("빈 파일과 채운 파일이 왕복된다", () => {
    expect(parseGrowthFile(JSON.parse(JSON.stringify(emptyGrowthFile())))).toEqual(emptyGrowthFile());
    const full: GrowthFile = {
      ...withApprovedSet(withDraft(emptyGrowthFile(), draft([setOp])), { ...changeSet("g-1"), revertedAt: "x" }, T1),
      draft: draft([setOp]),
      projection: { baseFingerprint: "abc", revision: 1 },
      history: [{ kind: "declined", at: "t", changeId: "g-1", detail: "싫어요" }],
    };
    expect(parseGrowthFile(JSON.parse(JSON.stringify(full)))).toEqual(full);
  });

  it("허용 밖 경로가 든 묶음은 거부한다", () => {
    const bad = { ...emptyGrowthFile(), changes: [changeSet("g-1", [{ op: "add", path: "name", item: "x" } as unknown as ChangeOp])] };
    expect(parseGrowthFile(bad)).toBeUndefined();
    const badSet = { ...emptyGrowthFile(), draft: draft([{ ...setOp, path: "name" } as unknown as ChangeOp]) };
    expect(parseGrowthFile(badSet)).toBeUndefined();
  });

  it("항목 형식이 경로에 맞지 않으면 거부한다", () => {
    const bad = { ...emptyGrowthFile(), changes: [changeSet("g-1", [{ op: "add", path: "reactions", item: "문자열" } as unknown as ChangeOp])] };
    expect(parseGrowthFile(bad)).toBeUndefined();
  });

  it("set의 필드가 문자열이 아니면 거부한다", () => {
    const bad = { ...emptyGrowthFile(), changes: [changeSet("g-1", [{ ...setOp, base: 1 } as unknown as ChangeOp])] };
    expect(parseGrowthFile(bad)).toBeUndefined();
  });

  it("version 2와 모르는 이력 kind는 거부한다", () => {
    expect(parseGrowthFile({ ...emptyGrowthFile(), version: 2 })).toBeUndefined();
    expect(parseGrowthFile({ ...emptyGrowthFile(), history: [{ kind: "mystery", at: "t" }] })).toBeUndefined();
    expect(parseGrowthFile(null)).toBeUndefined();
  });
});

describe("변경 함수", () => {
  it("withDraft: 초안을 넣고 이미 있으면 같은 객체", () => {
    const file = withDraft(emptyGrowthFile(), draft());
    expect(file.draft?.id).toBe("d-1");
    expect(withDraft(file, { ...draft(), id: "d-2" })).toBe(file);
  });

  it("withDraft: 초안을 넣으면 실패 횟수가 0이 된다", () => {
    const file = withDraft({ ...emptyGrowthFile(), draftFailures: 2 }, draft());
    expect(file.draftFailures).toBe(0);
  });

  it("withDraftFailure: 최대 횟수로 0이 될 때 초안과 이력은 그대로", () => {
    const base: GrowthFile = {
      ...emptyGrowthFile(),
      draftFailures: 2,
      draft: draft(),
      history: [{ kind: "nothing", at: "t" }],
    };
    const file = withDraftFailure(base, T3);
    expect(file.draftFailures).toBe(0);
    expect(file.draft).toEqual(base.draft);
    expect(file.history).toEqual(base.history);
  });

  it("withApprovedSet: 묶음을 붙이고 초안·시각·이력을 정리한다", () => {
    const base = withDraft(emptyGrowthFile(), draft());
    const file = withApprovedSet(base, changeSet("g-1"), T2);
    expect(file.changes.map((c) => c.id)).toEqual(["g-1"]);
    expect(file.revision).toBe(1);
    expect(file.draft).toBeNull();
    expect(file.lastDecisionAt).toBe(T2.toISOString());
    expect(file.lastCheckedAt).toBe(T2.toISOString());
    expect(file.history).toEqual([{ kind: "approved", at: T2.toISOString(), changeId: "g-1" }]);
    expect(withApprovedSet(file, changeSet("g-1"), T3)).toBe(file);
    expect(withApprovedSet(file, changeSet("g-2"), T3).changes.map((c) => c.id)).toEqual(["g-1", "g-2"]);
  });

  it("withDecision: 초안을 비우고 이유를 남긴다", () => {
    const base = withDraft(emptyGrowthFile(), draft());
    const file = withDecision(base, "declined", "싫어요", T2);
    expect(file.draft).toBeNull();
    expect(file.lastDecisionAt).toBe(T2.toISOString());
    expect(file.lastCheckedAt).toBe(T2.toISOString());
    expect(file.history).toEqual([{ kind: "declined", at: T2.toISOString(), detail: "싫어요" }]);
    expect(withDecision(file, "withdrawn", "마음이 바뀜", T3).history.at(-1)?.kind).toBe("withdrawn");
    expect(file.revision).toBe(0);
  });

  it("withNothing: 확인 시각만 갱신하고 실패 횟수를 0으로", () => {
    const base = { ...emptyGrowthFile(), draftFailures: 2 };
    const file = withNothing(base, T2);
    expect(file.lastCheckedAt).toBe(T2.toISOString());
    expect(file.lastDecisionAt).toBeNull();
    expect(file.draftFailures).toBe(0);
    expect(file.history).toEqual([{ kind: "nothing", at: T2.toISOString() }]);
  });

  it("withDraftFailure: 세 번째에 쉬고 0으로 돌아간다", () => {
    const one = withDraftFailure(emptyGrowthFile(), T1);
    const two = withDraftFailure(one, T2);
    expect([one.draftFailures, two.draftFailures]).toEqual([1, 2]);
    expect(two.lastCheckedAt).toBeNull();
    const three = withDraftFailure(two, T3);
    expect(three.draftFailures).toBe(0);
    expect(three.lastCheckedAt).toBe(T3.toISOString());
  });

  it("withUndone: 되돌린 표시와 revision, 없거나 이미 되돌렸으면 같은 객체", () => {
    const file = withApprovedSet(emptyGrowthFile(), changeSet("g-1"), T1);
    const undone = withUndone(file, "g-1", T2);
    expect(undone.changes[0]?.revertedAt).toBe(T2.toISOString());
    expect(undone.revision).toBe(2);
    expect(undone.history.at(-1)).toEqual({ kind: "undone", at: T2.toISOString(), changeId: "g-1" });
    expect(file.changes[0]?.revertedAt).toBeUndefined();
    expect(withUndone(undone, "g-1", T3)).toBe(undone);
    expect(withUndone(file, "g-9", T3)).toBe(file);
  });

  it("withProjection: 바뀔 때만 새 객체", () => {
    const file = withProjection(emptyGrowthFile(), { baseFingerprint: "a", revision: 0 });
    expect(file.projection).toEqual({ baseFingerprint: "a", revision: 0 });
    expect(withProjection(file, { baseFingerprint: "a", revision: 0 })).toBe(file);
    expect(withProjection(file, { baseFingerprint: "b", revision: 0 })).not.toBe(file);
  });

  it("withDraftOps: 연산을 바꾸고 빈 배열이면 초안을 비운다", () => {
    const file = withDraft(emptyGrowthFile(), draft([addOp, setOp]));
    const next = withDraftOps(file, [setOp]);
    expect(next.draft?.ops).toEqual([setOp]);
    expect(withDraftOps(next, [setOp])).toBe(next);
    expect(withDraftOps(next, []).draft).toBeNull();
    const empty = emptyGrowthFile();
    expect(withDraftOps(empty, [setOp])).toBe(empty);
  });
});
