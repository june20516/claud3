import { isRecord } from "../guards.js";
import { GROWTH_DRAFT_MAX_FAILURES } from "../tuning.js";
import { canonicalJson, checkItem, isListPath, isTextPath } from "./changes.js";
import type { ChangeOp } from "./changes.js";

// 되돌리기(undo)는 숨은 비상구다. 사용자에게 보이는 문구에는 쓰지 않는다.

export interface ChangeSet {
  id: string;
  message: string;
  ops: ChangeOp[];
  evidence: string[];
  userReply: string | null;
  approvedAt: string;
  revertedAt?: string;
}

export interface GrowthDraft {
  id: string;
  createdAt: string;
  note: string;
  ops: ChangeOp[];
  evidence: string[];
}

export type GrowthEventKind = "approved" | "declined" | "withdrawn" | "nothing" | "undone";

export interface GrowthEvent {
  kind: GrowthEventKind;
  at: string;
  changeId?: string;
  detail?: string;
}

export interface GrowthProjectionMeta {
  baseFingerprint: string;
  revision: number;
}

export interface GrowthFile {
  version: 1;
  revision: number;
  changes: ChangeSet[];
  draft: GrowthDraft | null;
  draftFailures: number;
  lastDecisionAt: string | null;
  lastCheckedAt: string | null;
  history: GrowthEvent[];
  projection: GrowthProjectionMeta | null;
}

export function emptyGrowthFile(): GrowthFile {
  return {
    version: 1,
    revision: 0,
    changes: [],
    draft: null,
    draftFailures: 0,
    lastDecisionAt: null,
    lastCheckedAt: null,
    history: [],
    projection: null,
  };
}

// ---- 검증 ----

const EVENT_KINDS: ReadonlySet<string> = new Set<GrowthEventKind>([
  "approved",
  "declined",
  "withdrawn",
  "nothing",
  "undone",
]);

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

/** 저장된 연산의 형식만 본다. 지금 프로필에 있는지는 보지 않는다. */
function parseOp(value: unknown): ChangeOp | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  if (value.op === "set") {
    const { path, before, after, base } = value;
    if (isTextPath(path) && typeof before === "string" && typeof after === "string" && typeof base === "string") {
      return { op: "set", path, before, after, base };
    }
    return undefined;
  }
  if ((value.op === "add" || value.op === "remove") && isListPath(value.path)) {
    const item = checkItem(value.item, value.path);
    if (!item.ok) {
      return undefined;
    }
    return value.op === "add"
      ? { op: "add", path: value.path, item: item.value }
      : { op: "remove", path: value.path, item: item.value };
  }
  return undefined;
}

function parseOps(value: unknown): ChangeOp[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const ops = value.map(parseOp);
  return ops.every((op): op is ChangeOp => op !== undefined) ? ops : undefined;
}

function parseChangeSet(value: unknown): ChangeSet | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const { id, message, evidence, userReply, approvedAt, revertedAt } = value;
  const ops = parseOps(value.ops);
  if (
    ops === undefined ||
    typeof id !== "string" ||
    typeof message !== "string" ||
    !isStringArray(evidence) ||
    !isNullableString(userReply) ||
    typeof approvedAt !== "string" ||
    (revertedAt !== undefined && typeof revertedAt !== "string")
  ) {
    return undefined;
  }
  const set: ChangeSet = { id, message, ops, evidence, userReply, approvedAt };
  if (revertedAt !== undefined) {
    set.revertedAt = revertedAt;
  }
  return set;
}

function parseDraft(value: unknown): GrowthDraft | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const ops = parseOps(value.ops);
  if (
    ops === undefined ||
    typeof value.id !== "string" ||
    typeof value.createdAt !== "string" ||
    typeof value.note !== "string" ||
    !isStringArray(value.evidence)
  ) {
    return undefined;
  }
  return { id: value.id, createdAt: value.createdAt, note: value.note, ops, evidence: value.evidence };
}

function parseEvent(value: unknown): GrowthEvent | undefined {
  if (!isRecord(value) || typeof value.kind !== "string" || !EVENT_KINDS.has(value.kind)) {
    return undefined;
  }
  if (typeof value.at !== "string") {
    return undefined;
  }
  if (value.changeId !== undefined && typeof value.changeId !== "string") {
    return undefined;
  }
  if (value.detail !== undefined && typeof value.detail !== "string") {
    return undefined;
  }
  const event: GrowthEvent = { kind: value.kind as GrowthEventKind, at: value.at };
  if (value.changeId !== undefined) {
    event.changeId = value.changeId;
  }
  if (value.detail !== undefined) {
    event.detail = value.detail;
  }
  return event;
}

function parseList<T>(value: unknown, parseEntry: (entry: unknown) => T | undefined): T[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const entries = value.map(parseEntry);
  return entries.every((entry): entry is T => entry !== undefined) ? entries : undefined;
}

function parseProjection(value: unknown): GrowthProjectionMeta | null | undefined {
  if (value === null) {
    return null;
  }
  if (isRecord(value) && typeof value.baseFingerprint === "string" && isCount(value.revision)) {
    return { baseFingerprint: value.baseFingerprint, revision: value.revision };
  }
  return undefined;
}

/** 엄격 검증. 어디든 맞지 않으면 undefined. */
export function parseGrowthFile(value: unknown): GrowthFile | undefined {
  if (!isRecord(value) || value.version !== 1) {
    return undefined;
  }
  const changes = parseList(value.changes, parseChangeSet);
  const history = parseList(value.history, parseEvent);
  const draft = value.draft === null ? null : parseDraft(value.draft);
  const projection = parseProjection(value.projection);
  if (
    changes === undefined ||
    history === undefined ||
    draft === undefined ||
    projection === undefined ||
    !isCount(value.revision) ||
    !isCount(value.draftFailures) ||
    !isNullableString(value.lastDecisionAt) ||
    !isNullableString(value.lastCheckedAt)
  ) {
    return undefined;
  }
  return {
    version: 1,
    revision: value.revision,
    changes,
    draft,
    draftFailures: value.draftFailures,
    lastDecisionAt: value.lastDecisionAt,
    lastCheckedAt: value.lastCheckedAt,
    history,
    projection,
  };
}

// ---- 변경 함수 (순수, 바꿀 게 없으면 같은 객체) ----

/** 이미 초안이 있으면 그대로 둔다. */
export function withDraft(file: GrowthFile, draft: GrowthDraft): GrowthFile {
  if (file.draft !== null) {
    return file;
  }
  return { ...file, draft, draftFailures: 0 };
}

export function withApprovedSet(file: GrowthFile, set: ChangeSet, now: Date): GrowthFile {
  if (file.changes.some((change) => change.id === set.id)) {
    return file;
  }
  const at = now.toISOString();
  return {
    ...file,
    revision: file.revision + 1,
    changes: [...file.changes, set],
    draft: null,
    lastDecisionAt: at,
    lastCheckedAt: at,
    history: [...file.history, { kind: "approved", at, changeId: set.id }],
  };
}

export function withDecision(
  file: GrowthFile,
  kind: "declined" | "withdrawn",
  detail: string,
  now: Date,
): GrowthFile {
  const at = now.toISOString();
  return {
    ...file,
    draft: null,
    lastDecisionAt: at,
    lastCheckedAt: at,
    history: [...file.history, { kind, at, detail }],
  };
}

export function withNothing(file: GrowthFile, now: Date): GrowthFile {
  const at = now.toISOString();
  return {
    ...file,
    lastCheckedAt: at,
    draftFailures: 0,
    history: [...file.history, { kind: "nothing", at }],
  };
}

/** 실패 횟수를 올린다. 최대 횟수에 닿으면 이번 확인을 마친 것으로 보고 쉰다. */
export function withDraftFailure(file: GrowthFile, now: Date): GrowthFile {
  const failures = file.draftFailures + 1;
  if (failures >= GROWTH_DRAFT_MAX_FAILURES) {
    return { ...file, draftFailures: 0, lastCheckedAt: now.toISOString() };
  }
  return { ...file, draftFailures: failures };
}

export function withUndone(file: GrowthFile, changeId: string, now: Date): GrowthFile {
  const target = file.changes.find((change) => change.id === changeId);
  if (!target || target.revertedAt !== undefined) {
    return file;
  }
  const at = now.toISOString();
  return {
    ...file,
    revision: file.revision + 1,
    changes: file.changes.map((change) => (change === target ? { ...change, revertedAt: at } : change)),
    history: [...file.history, { kind: "undone", at, changeId }],
  };
}

export function withProjection(file: GrowthFile, meta: GrowthProjectionMeta): GrowthFile {
  const current = file.projection;
  if (current && current.baseFingerprint === meta.baseFingerprint && current.revision === meta.revision) {
    return file;
  }
  return { ...file, projection: { ...meta } };
}

/** 초안의 연산을 바꾼다. 빈 배열이면 초안을 비운다. */
export function withDraftOps(file: GrowthFile, ops: ChangeOp[]): GrowthFile {
  if (file.draft === null) {
    return file;
  }
  if (ops.length === 0) {
    return { ...file, draft: null };
  }
  if (canonicalJson(ops) === canonicalJson(file.draft.ops)) {
    return file;
  }
  return { ...file, draft: { ...file.draft, ops } };
}
