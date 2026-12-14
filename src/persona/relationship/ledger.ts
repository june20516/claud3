import { isDateKey } from "../condition/dates.js";
import { isRecord } from "../guards.js";
import { RELATIONSHIP_HISTORY_MAX } from "../tuning.js";
import { parseStoredRules } from "./rules.js";
import type { RelationshipRules } from "./rules.js";

/** 경험 하나가 관계에 준 변화. 원장에 넣은 순서대로 쌓는다. */
export interface RelationshipEntry {
  /** 경험 id. */
  id: string;
  at: string;
  importance: 1 | 2 | 3;
  /** −3~3 정수. */
  intimacy: number;
  trust: number;
}

export interface DayGain {
  date: string;
  intimacy: number;
  trust: number;
}

export interface RelationshipSnapshot {
  /** 0~100. */
  intimacy: number;
  trust: number;
  /** 0 = 시작 단계. */
  stage: number;
  /** entries 앞에서부터 반영한 개수. */
  appliedEntries: number;
  /** togetherDays 앞에서부터 반영한 개수. */
  appliedDays: number;
  /** 하루 상한용. 최근 며칠만 보관한다. */
  gainsByDay: DayGain[];
  /** 이 스냅샷을 이어 갈 때 쓰는 규칙. */
  rules: RelationshipRules;
}

export interface ApprovedStage {
  stage: number;
  text: string;
  approvedAt: string;
  evidence: string[];
}

export interface StageProposal {
  stage: number;
  text: string;
  evidence: string[];
  createdAt: string;
  request: string | null;
}

export interface RelationshipEvent {
  at: string;
  kind: "rulesChanged" | "recomputed";
  detail: string;
}

export interface RelationshipFile {
  version: 1;
  /** 원장. 넣은 순서 유지, 지우지 않는다. */
  entries: RelationshipEntry[];
  /** 원장. 함께한 날(로컬 YYYY-MM-DD), 넣은 순서 유지, 중복 없음. */
  togetherDays: string[];
  snapshot: RelationshipSnapshot;
  stages: {
    approved: ApprovedStage[];
    pending: StageProposal | null;
    proposalFailures: number;
  };
  history: RelationshipEvent[];
}

export function emptyRelationshipFile(rules: RelationshipRules): RelationshipFile {
  return {
    version: 1,
    entries: [],
    togetherDays: [],
    snapshot: {
      intimacy: rules.start.intimacy,
      trust: rules.start.trust,
      stage: 0,
      appliedEntries: 0,
      appliedDays: 0,
      gainsByDay: [],
      rules: structuredClone(rules),
    },
    stages: { approved: [], pending: null, proposalFailures: 0 },
    history: [],
  };
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isCount(value: unknown): value is number {
  return isFiniteNumber(value) && Number.isInteger(value) && value >= 0;
}

function isGauge(value: unknown): value is number {
  return isFiniteNumber(value) && value >= 0 && value <= 100;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

function isTime(value: unknown): value is string {
  return typeof value === "string" && !Number.isNaN(Date.parse(value));
}

function isDate(value: unknown): value is string {
  return typeof value === "string" && isDateKey(value);
}

function isDelta(value: unknown): value is number {
  return isFiniteNumber(value) && Number.isInteger(value) && value >= -3 && value <= 3;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function parseEntries(value: unknown): RelationshipEntry[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const ids = new Set<string>();
  const entries: RelationshipEntry[] = [];
  for (const item of value) {
    if (!isRecord(item)) return undefined;
    const { id, at, importance, intimacy, trust } = item;
    if (!isNonEmptyString(id) || ids.has(id) || !isTime(at)) return undefined;
    if (importance !== 1 && importance !== 2 && importance !== 3) return undefined;
    if (!isDelta(intimacy) || !isDelta(trust)) return undefined;
    ids.add(id);
    entries.push({ id, at, importance, intimacy, trust });
  }
  return entries;
}

function parseDays(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || !value.every(isDate)) return undefined;
  return new Set(value).size === value.length ? [...value] : undefined;
}

function parseGains(value: unknown): DayGain[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const gains: DayGain[] = [];
  const dates = new Set<string>();
  for (const item of value) {
    if (!isRecord(item)) return undefined;
    const { date, intimacy, trust } = item;
    if (!isDate(date) || dates.has(date)) return undefined;
    // 하루 상한에 쓰는 누적 증가분이라 음수일 수 없다
    if (!isFiniteNumber(intimacy) || intimacy < 0 || !isFiniteNumber(trust) || trust < 0) return undefined;
    dates.add(date);
    gains.push({ date, intimacy, trust });
  }
  return gains;
}

function parseSnapshot(value: unknown, entryCount: number, dayCount: number): RelationshipSnapshot | undefined {
  if (!isRecord(value)) return undefined;
  const { intimacy, trust, stage, appliedEntries, appliedDays } = value;
  if (!isGauge(intimacy) || !isGauge(trust) || !isCount(stage)) return undefined;
  if (!isCount(appliedEntries) || appliedEntries > entryCount) return undefined;
  if (!isCount(appliedDays) || appliedDays > dayCount) return undefined;
  const gainsByDay = parseGains(value.gainsByDay);
  const rules = parseStoredRules(value.rules);
  if (gainsByDay === undefined || rules === undefined) return undefined;
  return { intimacy, trust, stage, appliedEntries, appliedDays, gainsByDay, rules };
}

function parseApproved(value: unknown): ApprovedStage[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const approved: ApprovedStage[] = [];
  const stages = new Set<number>();
  for (const item of value) {
    if (!isRecord(item)) return undefined;
    const { stage, text, approvedAt, evidence } = item;
    if (!isCount(stage) || stage < 1 || stages.has(stage) || typeof text !== "string" || !isTime(approvedAt)) {
      return undefined;
    }
    stages.add(stage);
    if (!isStringArray(evidence)) return undefined;
    approved.push({ stage, text, approvedAt, evidence });
  }
  return approved;
}

function parsePending(value: unknown): StageProposal | null | undefined {
  if (value === null) return null;
  if (!isRecord(value)) return undefined;
  const { stage, text, evidence, createdAt, request } = value;
  if (!isCount(stage) || stage < 1 || typeof text !== "string" || !isStringArray(evidence)) return undefined;
  if (!isTime(createdAt)) return undefined;
  if (request !== null && typeof request !== "string") return undefined;
  return { stage, text, evidence, createdAt, request };
}

function parseHistory(value: unknown): RelationshipEvent[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const history: RelationshipEvent[] = [];
  for (const item of value) {
    if (!isRecord(item)) return undefined;
    const { at, kind, detail } = item;
    if (!isTime(at) || (kind !== "rulesChanged" && kind !== "recomputed") || typeof detail !== "string") {
      return undefined;
    }
    history.push({ at, kind, detail });
  }
  return history;
}

/** 파일에서 읽은 값을 엄격히 검증한다. 하나라도 틀리면 파일 전체를 undefined로 본다. */
export function parseRelationshipFile(value: unknown): RelationshipFile | undefined {
  if (!isRecord(value) || value.version !== 1) return undefined;
  const entries = parseEntries(value.entries);
  const togetherDays = parseDays(value.togetherDays);
  if (entries === undefined || togetherDays === undefined) return undefined;
  const snapshot = parseSnapshot(value.snapshot, entries.length, togetherDays.length);
  if (snapshot === undefined || !isRecord(value.stages)) return undefined;
  const approved = parseApproved(value.stages.approved);
  const pending = parsePending(value.stages.pending);
  const { proposalFailures } = value.stages;
  const history = parseHistory(value.history);
  if (approved === undefined || pending === undefined || !isCount(proposalFailures) || history === undefined) {
    return undefined;
  }
  return {
    version: 1,
    entries,
    togetherDays,
    snapshot,
    stages: { approved, pending, proposalFailures },
    history,
  };
}

/** 같은 순서를 지키며 없는 값만 뒤에 붙인다(묶음 안 중복도 한 번). */
function appendNew<T>(existing: readonly T[], added: readonly T[], keyOf: (item: T) => string): T[] {
  const seen = new Set(existing.map(keyOf));
  const fresh: T[] = [];
  for (const item of added) {
    const key = keyOf(item);
    if (seen.has(key)) continue;
    seen.add(key);
    fresh.push(item);
  }
  return fresh;
}

/** 원장 합치기. 디스크에 없는 경험 id·날짜만 뒤에 붙인다. 새 것이 없으면 같은 객체. */
export function appendLedger(
  file: RelationshipFile,
  added: { entries?: readonly RelationshipEntry[]; days?: readonly string[] },
): RelationshipFile {
  const newEntries = appendNew(file.entries, added.entries ?? [], (item) => item.id);
  const newDays = appendNew(file.togetherDays, added.days ?? [], (item) => item);
  if (newEntries.length === 0 && newDays.length === 0) return file;
  return {
    ...file,
    entries: [...file.entries, ...newEntries],
    togetherDays: [...file.togetherDays, ...newDays],
  };
}

/** 이력에 사건을 더하고 최근 RELATIONSHIP_HISTORY_MAX개만 남긴다. */
export function pushHistory(file: RelationshipFile, event: RelationshipEvent): RelationshipFile {
  return { ...file, history: [...file.history, event].slice(-RELATIONSHIP_HISTORY_MAX) };
}
