import { isRecord } from "../guards.js";
import { DIRECTIONS } from "../profile.js";
import type { Direction, DirectionStyle, MoodExample, PersonaProfile, PersonaReaction } from "../profile.js";
import { DIRECTION_LABELS } from "../prompt.js";
import { charCount, signed } from "../text.js";
import {
  GROWTH_ITEM_MAX,
  GROWTH_SUMMARY_MAX,
  GROWTH_TENDENCY_MAX,
  REACTION_LIMIT,
} from "../tuning.js";

// 되돌리기(undo)는 숨은 비상구다. 사용자에게 보이는 문구에는 쓰지 않는다.

export type StyleIntensity = "normal" | "extreme";

export type TextPath =
  | "summary"
  | "directions.calm.normal.tendency"
  | `directions.${Direction}.${StyleIntensity}.tendency`;

export type ListPath =
  | "speechExamples"
  | "catchphrases"
  | "avoid"
  | "reactions"
  | "directions.calm.normal.examples"
  | `directions.${Direction}.${StyleIntensity}.examples`;

export type ListItem = string | MoodExample | PersonaReaction;

export type ChangeOp =
  | { op: "set"; path: TextPath; before: string; after: string; base: string }
  | { op: "add"; path: ListPath; item: ListItem }
  | { op: "remove"; path: ListPath; item: ListItem };

type StyleLocation = { direction: Direction | "calm"; intensity: StyleIntensity };

const STYLE_LOCATIONS: readonly StyleLocation[] = [
  { direction: "calm", intensity: "normal" },
  ...DIRECTIONS.flatMap((direction): StyleLocation[] => [
    { direction, intensity: "normal" },
    { direction, intensity: "extreme" },
  ]),
];

function stylePath(location: StyleLocation, field: "tendency"): TextPath;
function stylePath(location: StyleLocation, field: "examples"): ListPath;
function stylePath(location: StyleLocation, field: "tendency" | "examples"): string {
  return `directions.${location.direction}.${location.intensity}.${field}`;
}

export const TEXT_PATHS: readonly TextPath[] = [
  "summary",
  ...STYLE_LOCATIONS.map((location) => stylePath(location, "tendency")),
];

export const LIST_PATHS: readonly ListPath[] = [
  "speechExamples",
  "catchphrases",
  "avoid",
  "reactions",
  ...STYLE_LOCATIONS.map((location) => stylePath(location, "examples")),
];

// 경로는 이 표와의 문자열 일치로만 판단한다(split으로 아무 키나 따라가지 않는다).
const TEXT_PATH_SET: ReadonlySet<string> = new Set(TEXT_PATHS);
const LIST_PATH_SET: ReadonlySet<string> = new Set(LIST_PATHS);

const STYLE_BY_PATH: ReadonlyMap<string, StyleLocation> = new Map(
  STYLE_LOCATIONS.flatMap((location): [string, StyleLocation][] => [
    [stylePath(location, "tendency"), location],
    [stylePath(location, "examples"), location],
  ]),
);

export function isTextPath(value: unknown): value is TextPath {
  return typeof value === "string" && TEXT_PATH_SET.has(value);
}

export function isListPath(value: unknown): value is ListPath {
  return typeof value === "string" && LIST_PATH_SET.has(value);
}

function styleOf(profile: PersonaProfile, path: TextPath | ListPath): DirectionStyle {
  const location = STYLE_BY_PATH.get(path);
  if (!location) {
    throw new Error(`스타일 경로가 아닙니다: ${path}`);
  }
  if (location.direction === "calm") {
    return profile.directions.calm.normal;
  }
  return profile.directions[location.direction][location.intensity];
}

export function readText(profile: PersonaProfile, path: TextPath): string {
  return path === "summary" ? profile.summary : styleOf(profile, path).tendency;
}

export function readList(profile: PersonaProfile, path: ListPath): readonly ListItem[] {
  switch (path) {
    case "speechExamples":
      return profile.speechExamples;
    case "catchphrases":
      return profile.catchphrases;
    case "avoid":
      return profile.avoid;
    case "reactions":
      return profile.reactions;
    default:
      return styleOf(profile, path).examples;
  }
}

/** 키를 정렬한 JSON. 키 순서만 다른 값은 같은 문자열이 된다. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  if (isRecord(value)) {
    const entries = Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export function sameItem(a: unknown, b: unknown): boolean {
  return canonicalJson(a) === canonicalJson(b);
}

function includesItem(items: readonly ListItem[], item: ListItem): boolean {
  return items.some((existing) => sameItem(existing, item));
}

// ---- 적용 ----

function cloneStyle(style: DirectionStyle): DirectionStyle {
  return { tendency: style.tendency, examples: style.examples.map((example) => ({ ...example })) };
}

function cloneProfile(profile: PersonaProfile): PersonaProfile {
  return {
    ...profile,
    sensitivity: { ...profile.sensitivity },
    workHours: profile.workHours ? { ...profile.workHours, days: [...profile.workHours.days] } : null,
    speechExamples: [...profile.speechExamples],
    catchphrases: [...profile.catchphrases],
    avoid: [...profile.avoid],
    sources: [...profile.sources],
    reactions: profile.reactions.map((reaction) => ({ ...reaction, keywords: [...reaction.keywords] })),
    directions: {
      calm: { normal: cloneStyle(profile.directions.calm.normal) },
      hot: { normal: cloneStyle(profile.directions.hot.normal), extreme: cloneStyle(profile.directions.hot.extreme) },
      cold: { normal: cloneStyle(profile.directions.cold.normal), extreme: cloneStyle(profile.directions.cold.extreme) },
      elated: {
        normal: cloneStyle(profile.directions.elated.normal),
        extreme: cloneStyle(profile.directions.elated.extreme),
      },
      sunken: {
        normal: cloneStyle(profile.directions.sunken.normal),
        extreme: cloneStyle(profile.directions.sunken.extreme),
      },
    },
  };
}

function writeText(profile: PersonaProfile, path: TextPath, value: string): void {
  if (path === "summary") {
    profile.summary = value;
  } else {
    styleOf(profile, path).tendency = value;
  }
}

/** 변경 가능한 목록(복제본 안)을 돌려준다. 항목 형식은 검증을 거친 것으로 본다. */
function mutableList(profile: PersonaProfile, path: ListPath): ListItem[] {
  // readList는 복제본의 실제 배열을 돌려주고, 복제본은 우리만 가진다.
  return readList(profile, path) as ListItem[];
}

/** 입력을 바꾸지 않고 연산을 적용한 새 프로필을 돌려준다. add 중복·remove 없음은 건너뛴다. */
export function applyOps(profile: PersonaProfile, ops: readonly ChangeOp[]): PersonaProfile {
  const next = cloneProfile(profile);
  for (const op of ops) {
    if (op.op === "set") {
      writeText(next, op.path, op.after);
      continue;
    }
    const list = mutableList(next, op.path);
    const index = list.findIndex((existing) => sameItem(existing, op.item));
    if (op.op === "add" && index < 0) {
      list.push(op.item);
    } else if (op.op === "remove" && index >= 0) {
      list.splice(index, 1);
    }
  }
  return next;
}

// ---- 문장 ----

export function pathLabel(path: TextPath | ListPath): string {
  switch (path) {
    case "summary":
      return "소개";
    case "speechExamples":
      return "말투 예시";
    case "catchphrases":
      return "말버릇";
    case "avoid":
      return "피할 표현";
    case "reactions":
      return "반응";
    default:
      break;
  }
  const location = STYLE_BY_PATH.get(path);
  if (!location) {
    return path;
  }
  const field = path.endsWith(".tendency") ? "성향" : "예시";
  const direction = location.direction === "calm" ? "평온" : DIRECTION_LABELS[location.direction];
  const intensity = location.direction === "calm" ? null : location.intensity === "normal" ? "보통" : "극단";
  return [direction, intensity, field].filter((part) => part !== null).join(" ");
}

function isReaction(item: ListItem): item is PersonaReaction {
  return typeof item === "object" && "keywords" in item;
}

export function describeItem(item: ListItem): string {
  if (typeof item === "string") {
    return `"${item}"`;
  }
  if (isReaction(item)) {
    return `[${item.keywords.join(", ")}] stress ${signed(item.stress)}, dopamine ${signed(item.dopamine)} — ${item.note}`;
  }
  return `"${item.action} ${item.line}"`;
}

export function describeOp(op: ChangeOp): string {
  const label = pathLabel(op.path);
  if (op.op === "set") {
    return `${label}: "${op.before}" → "${op.after}"`;
  }
  return `${label} ${op.op === "add" ? "추가" : "삭제"}: ${describeItem(op.item)}`;
}

// ---- 검증 ----

type Checked<T> = { ok: true; value: T } | { ok: false; reason: string };

function fail(reason: string): { ok: false; reason: string } {
  return { ok: false, reason };
}

function textLimit(path: TextPath): number {
  return path === "summary" ? GROWTH_SUMMARY_MAX : GROWTH_TENDENCY_MAX;
}

function isIntegerWithin(value: unknown, limit: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && Math.abs(value) <= limit;
}

function checkText(raw: unknown, path: TextPath): Checked<string> {
  if (typeof raw !== "string" || raw.trim() === "") {
    return fail("비어 있지 않은 문자열이어야 합니다");
  }
  const text = raw.trim();
  if (charCount(text) > textLimit(path)) {
    return fail(`${textLimit(path)}자를 넘습니다`);
  }
  return { ok: true, value: text };
}

function checkString(raw: unknown): Checked<string> {
  if (typeof raw !== "string") {
    return fail("문자열이어야 합니다");
  }
  const text = raw.trim();
  if (text === "") {
    return fail("비어 있지 않은 문자열이어야 합니다");
  }
  return charCount(text) > GROWTH_ITEM_MAX ? fail(`${GROWTH_ITEM_MAX}자를 넘습니다`) : { ok: true, value: text };
}

function tooLong(text: string): boolean {
  return charCount(text) > GROWTH_ITEM_MAX;
}

function checkExample(raw: unknown): Checked<MoodExample> {
  if (!isRecord(raw) || typeof raw.line !== "string" || typeof raw.action !== "string") {
    return fail("{ line, action } 형식이어야 합니다");
  }
  const example = { line: raw.line.trim(), action: raw.action.trim() };
  if (tooLong(example.line) || tooLong(example.action)) {
    return fail(`${GROWTH_ITEM_MAX}자를 넘습니다`);
  }
  return { ok: true, value: example };
}

function checkReaction(raw: unknown): Checked<PersonaReaction> {
  const keywords = isRecord(raw) ? raw.keywords : undefined;
  const valid =
    isRecord(raw) &&
    Array.isArray(keywords) &&
    keywords.length > 0 &&
    keywords.every((keyword) => typeof keyword === "string" && keyword.trim() !== "") &&
    isIntegerWithin(raw.stress, REACTION_LIMIT) &&
    isIntegerWithin(raw.dopamine, REACTION_LIMIT) &&
    typeof raw.note === "string";
  if (!valid) {
    return fail("반응 형식이 맞지 않습니다");
  }
  const reaction: PersonaReaction = {
    keywords: (keywords as string[]).map((keyword) => keyword.trim()),
    stress: raw.stress as number,
    dopamine: raw.dopamine as number,
    note: (raw.note as string).trim(),
  };
  if (reaction.keywords.some(tooLong) || tooLong(reaction.note)) {
    return fail(`${GROWTH_ITEM_MAX}자를 넘습니다`);
  }
  return { ok: true, value: reaction };
}

/** 목록 항목 하나의 형식 검사(저장된 연산 검사에도 쓴다). */
export function checkItem(raw: unknown, path: ListPath): Checked<ListItem> {
  if (path === "reactions") {
    return checkReaction(raw);
  }
  if (path === "speechExamples" || path === "catchphrases" || path === "avoid") {
    return checkString(raw);
  }
  return checkExample(raw);
}

/**
 * 모델·도구가 낸 연산을 검사한다. 유효한 연산만 입력 순서대로 `ops`에 담고
 * 나머지는 `ops[<i>].<필드>: <이유>` 문구로 `errors`에 모은다.
 * `set`의 before는 current, base는 original 값으로 시스템이 채운다.
 */
export function validateProposedOps(
  raw: readonly unknown[],
  current: PersonaProfile,
  original: PersonaProfile,
  maxOps: number,
): { ops: ChangeOp[]; errors: string[] } {
  const ops: ChangeOp[] = [];
  const errors: string[] = [];
  const setPaths = new Set<string>();
  // 같은 묶음 안의 앞선 연산이 만든 상태(중복 add·없는 remove 판단용).
  let working = current;

  raw.forEach((entry, index) => {
    const reject = (field: string, reason: string): void => {
      errors.push(`ops[${index}]${field === "" ? "" : `.${field}`}: ${reason}`);
    };
    if (!isRecord(entry)) {
      reject("", "객체여야 합니다");
      return;
    }
    const kind = entry.op;
    if (kind !== "set" && kind !== "add" && kind !== "remove") {
      reject("op", "set·add·remove 중 하나여야 합니다");
      return;
    }

    let op: ChangeOp;
    if (kind === "set") {
      if (!isTextPath(entry.path)) {
        reject("path", "바꿀 수 없는 경로입니다");
        return;
      }
      const path = entry.path;
      const after = checkText(entry.after, path);
      if (!after.ok) {
        reject("after", after.reason);
        return;
      }
      if (after.value === readText(working, path).trim()) {
        reject("after", "지금 값과 같습니다");
        return;
      }
      if (setPaths.has(path)) {
        reject("path", "같은 경로를 두 번 바꿀 수 없습니다");
        return;
      }
      op = { op: "set", path, before: readText(current, path), after: after.value, base: readText(original, path) };
    } else {
      if (!isListPath(entry.path)) {
        reject("path", "바꿀 수 없는 경로입니다");
        return;
      }
      const path = entry.path;
      const item = checkItem(entry.item, path);
      if (!item.ok) {
        reject("item", item.reason);
        return;
      }
      const exists = includesItem(readList(working, path), item.value);
      if (kind === "add" && exists) {
        reject("item", "이미 있는 항목입니다");
        return;
      }
      if (kind === "remove" && !exists) {
        reject("item", "없는 항목입니다");
        return;
      }
      op = kind === "add" ? { op: "add", path, item: item.value } : { op: "remove", path, item: item.value };
    }

    if (ops.length >= maxOps) {
      reject("", `한 번에 ${maxOps}개까지 바꿀 수 있습니다`);
      return;
    }
    if (op.op === "set") {
      setPaths.add(op.path);
    }
    ops.push(op);
    working = applyOps(working, [op]);
  });

  return { ops, errors };
}
