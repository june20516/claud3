import { describe, expect, it } from "vitest";
import {
  appendLedger,
  emptyRelationshipFile,
  parseRelationshipFile,
  pushHistory,
} from "../src/persona/relationship/ledger.js";
import type { RelationshipEntry, RelationshipFile } from "../src/persona/relationship/ledger.js";
import { DEFAULT_RELATIONSHIP_RULES } from "../src/persona/relationship/rules.js";
import { RELATIONSHIP_HISTORY_MAX } from "../src/persona/tuning.js";

function entry(id: string, patch: Partial<RelationshipEntry> = {}): RelationshipEntry {
  return { id, at: "2026-12-01T09:00:00.000Z", importance: 2, intimacy: 1, trust: -1, ...patch };
}

function fullFile(): RelationshipFile {
  const file = emptyRelationshipFile(DEFAULT_RELATIONSHIP_RULES);
  return {
    ...file,
    entries: [entry("a"), entry("b", { importance: 3, intimacy: -3, trust: 3 })],
    togetherDays: ["2026-12-01", "2026-12-02"],
    snapshot: {
      ...file.snapshot,
      intimacy: 12.5,
      trust: 9,
      stage: 1,
      appliedEntries: 1,
      appliedDays: 2,
      gainsByDay: [{ date: "2026-12-01", intimacy: 1.5, trust: 0.5 }],
    },
    stages: {
      approved: [{ stage: 1, text: "편하게 대한다", approvedAt: "2026-12-02T00:00:00.000Z", evidence: ["m1"] }],
      pending: { stage: 2, text: "더 가깝다", evidence: [], createdAt: "2026-12-03T00:00:00.000Z", request: null },
      proposalFailures: 1,
    },
    history: [{ at: "2026-12-03T00:00:00.000Z", kind: "rulesChanged", detail: "stages [20] → [30]" }],
  };
}

describe("emptyRelationshipFile", () => {
  it("시작값, 0단계, 반영 0개로 시작한다", () => {
    const file = emptyRelationshipFile(DEFAULT_RELATIONSHIP_RULES);
    expect(file.version).toBe(1);
    expect(file.entries).toEqual([]);
    expect(file.togetherDays).toEqual([]);
    expect(file.snapshot).toEqual({
      intimacy: 10,
      trust: 10,
      stage: 0,
      appliedEntries: 0,
      appliedDays: 0,
      gainsByDay: [],
      rules: DEFAULT_RELATIONSHIP_RULES,
    });
    expect(file.stages).toEqual({ approved: [], pending: null, proposalFailures: 0 });
    expect(file.history).toEqual([]);
  });
});

describe("parseRelationshipFile", () => {
  const roundTrip = (file: RelationshipFile): unknown => JSON.parse(JSON.stringify(file));

  it("정상 파일은 같은 값으로 돌려준다", () => {
    expect(parseRelationshipFile(roundTrip(fullFile()))).toEqual(fullFile());
  });

  it("빈 파일도 받는다", () => {
    const empty = emptyRelationshipFile(DEFAULT_RELATIONSHIP_RULES);
    expect(parseRelationshipFile(roundTrip(empty))).toEqual(empty);
  });

  /** 경로(`entries.0.intimacy`)의 값을 바꾸거나(`undefined`면 지우고) 한다. */
  function setPath(root: unknown, path: string, value: unknown): void {
    const keys = path.split(".");
    const last = keys.pop() as string;
    let node = root as Record<string, unknown>;
    for (const key of keys) node = node[key] as Record<string, unknown>;
    if (value === undefined) delete node[last];
    else node[last] = value;
  }

  const rejects: Array<[string, string, unknown]> = [
    ["version 2", "version", 2],
    ["항목 intimacy 4", "entries.0.intimacy", 4],
    ["항목 intimacy 1.5", "entries.0.intimacy", 1.5],
    ["importance 0", "entries.0.importance", 0],
    ["togetherDays 중복", "togetherDays", ["2026-12-01", "2026-12-01"]],
    ["없는 날짜", "togetherDays", ["2026-02-30"]],
    ["appliedEntries가 원장보다 큼", "snapshot.appliedEntries", 3],
    ["appliedDays가 원장보다 큼", "snapshot.appliedDays", 3],
    ["스냅샷 intimacy 101", "snapshot.intimacy", 101],
    ["stage -1", "snapshot.stage", -1],
    ["snapshot.rules 항목 누락", "snapshot.rules.dailyGainCap", undefined],
    ["approved stage 0", "stages.approved.0.stage", 0],
    ["approved 같은 stage 중복", "stages.approved", [
      { stage: 1, text: "a", approvedAt: "2026-12-02T00:00:00.000Z", evidence: [] },
      { stage: 1, text: "b", approvedAt: "2026-12-03T00:00:00.000Z", evidence: [] },
    ]],
    ["gainsByDay 날짜 중복", "snapshot.gainsByDay", [
      { date: "2026-12-01", intimacy: 1, trust: 0 },
      { date: "2026-12-01", intimacy: 2, trust: 0 },
    ]],
    ["gainsByDay 날짜 형식 아님", "snapshot.gainsByDay", [{ date: "12/01", intimacy: 1, trust: 0 }]],
    ["gainsByDay 음수 intimacy", "snapshot.gainsByDay", [{ date: "2026-12-01", intimacy: -1, trust: 0 }]],
    ["gainsByDay 음수 trust", "snapshot.gainsByDay", [{ date: "2026-12-01", intimacy: 0, trust: -0.5 }]],
    ["pending.request가 숫자", "stages.pending.request", 5],
    ["history kind other", "history.0.kind", "other"],
  ];

  it.each(rejects)("거부: %s", (_name, path, value) => {
    const raw = roundTrip(fullFile());
    setPath(raw, path, value);
    expect(parseRelationshipFile(raw)).toBeUndefined();
  });

  it("객체가 아니면 거부한다", () => {
    expect(parseRelationshipFile(null)).toBeUndefined();
    expect(parseRelationshipFile([])).toBeUndefined();
  });
});

describe("appendLedger", () => {
  it("디스크에 없는 경험만 넣은 순서대로 붙인다(같은 묶음 중복도 한 번)", () => {
    const file = { ...emptyRelationshipFile(DEFAULT_RELATIONSHIP_RULES), entries: [entry("a"), entry("b")] };
    const next = appendLedger(file, { entries: [entry("b"), entry("c"), entry("c")] });
    expect(next.entries.map((item) => item.id)).toEqual(["a", "b", "c"]);
  });

  it("날짜도 같은 방식으로 붙인다", () => {
    const file = { ...emptyRelationshipFile(DEFAULT_RELATIONSHIP_RULES), togetherDays: ["2026-12-01", "2026-12-02"] };
    const next = appendLedger(file, { days: ["2026-12-02", "2026-12-03", "2026-12-03"] });
    expect(next.togetherDays).toEqual(["2026-12-01", "2026-12-02", "2026-12-03"]);
  });

  it("새 것이 없으면 같은 객체를 돌려준다", () => {
    const file = { ...emptyRelationshipFile(DEFAULT_RELATIONSHIP_RULES), entries: [entry("a")], togetherDays: ["2026-12-01"] };
    expect(appendLedger(file, { entries: [entry("a")], days: ["2026-12-01"] })).toBe(file);
    expect(appendLedger(file, {})).toBe(file);
  });

  it("스냅샷은 건드리지 않는다", () => {
    const file = emptyRelationshipFile(DEFAULT_RELATIONSHIP_RULES);
    const next = appendLedger(file, { entries: [entry("a")], days: ["2026-12-01"] });
    expect(next.snapshot).toBe(file.snapshot);
  });
});

describe("pushHistory", () => {
  it("최근 20개만 남기고 마지막이 가장 최근이다", () => {
    let file = emptyRelationshipFile(DEFAULT_RELATIONSHIP_RULES);
    for (let index = 1; index <= 21; index += 1) {
      file = pushHistory(file, { at: "2026-12-01T00:00:00.000Z", kind: "recomputed", detail: `d${index}` });
    }
    expect(file.history).toHaveLength(RELATIONSHIP_HISTORY_MAX);
    expect(file.history[0]?.detail).toBe("d2");
    expect(file.history.at(-1)?.detail).toBe("d21");
  });
});
