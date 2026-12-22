import { parseCarryOver, type CarryOver } from "../carryOver.js";
import { isRecord } from "../guards.js";
import type { TokenUsage } from "../events.js";
import type { InjectedTag } from "../runner.js";

/** 세션 기록 항목 타입 (spec 8절). SDK 타입을 import하지 않는다. */

/** 기록에 남기는 도구 결과 글의 상한(글자). 하네스 세션·옮기기·실행기가 함께 쓴다 */
export const TOOL_RESULT_MAX_CHARS = 4000;

export interface RecordHeader {
  type: "header";
  version: 1;
  sessionId: string;
  cwd: string;
  createdAt: string;
  persona?: string;
  /** `state`는 실행기가 정하는 값이라 하네스는 해석하지 않는다 */
  runner: { id: string; state?: unknown };
  migratedFrom?: "claude-sdk";
  /** 이전 세션에서 이어받은 글. 다시 열 때 같은 문단을 넣는다 */
  carryOver?: CarryOver;
}

interface EntryBase {
  id: string;
  at: string;
  /**
   * 이 항목이 대신 받는 다른 id. 옮긴 기록에서 항목이 생기지 않은 SDK 줄(생각만 있는 줄 등)의 uuid를 붙여,
   * 그 uuid로 저장된 기억 커서가 같은 경계를 찾게 한다.
   */
  aliases?: string[];
}

export type RecordEntry =
  | { type: "runner_state"; state: unknown }
  /** images: 저장한 복사본 경로 */
  | ({ type: "user"; text: string; source: "human" | "injected"; images?: string[]; tag?: InjectedTag } & EntryBase)
  | ({ type: "assistant"; text: string; agentId?: string } & EntryBase)
  | ({ type: "tool_call"; toolUseId: string; name: string; input: unknown; agentId?: string } & EntryBase)
  | ({ type: "tool_result"; toolUseId: string; isError: boolean; text: string; agentId?: string } & EntryBase)
  | ({ type: "compact"; trigger: "manual" | "auto"; preTokens: number; postTokens?: number } & EntryBase)
  | ({
      type: "turn_end";
      model: string;
      usage: TokenUsage;
      costUsd: number;
      isError: boolean;
    } & EntryBase)
  /** 이 세션을 다른 인격에게 넘겼다 */
  | ({ type: "handoff_out"; toPersona: string; toDisplayName?: string; toSessionId?: string } & EntryBase)
  | { type: "title"; title: string };

/** 프로젝트 키: cwd의 영숫자가 아닌 글자를 `-`로 (SDK와 같은 방식) */
export function projectKey(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9]/g, "-");
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function isNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** 없거나(undefined) 문자열이면 true */
function isOptionalString(value: unknown): boolean {
  return value === undefined || isString(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(isString);
}

/** 없거나(undefined) 문자열 배열이면 true */
function isOptionalStringArray(value: unknown): boolean {
  return value === undefined || isStringArray(value);
}

/** 값 목록은 InjectedTag 타입 하나에서 온다. 타입에 값이 늘거나 줄면 여기서 컴파일 오류가 난다 */
const INJECTED_TAGS: Record<InjectedTag, true> = { carrySummary: true, handoff: true, greeting: true };

function isInjectedTag(value: unknown): value is InjectedTag {
  return typeof value === "string" && Object.hasOwn(INJECTED_TAGS, value);
}

function isUsage(value: unknown): value is TokenUsage {
  return (
    isRecord(value) &&
    isNumber(value.input) &&
    isNumber(value.cacheRead) &&
    isNumber(value.cacheWrite) &&
    isNumber(value.output)
  );
}

function parseHeader(value: Record<string, unknown>): RecordHeader | undefined {
  const { runner } = value;
  if (
    value.version !== 1 ||
    !isString(value.sessionId) ||
    !isString(value.cwd) ||
    !isString(value.createdAt) ||
    !isOptionalString(value.persona) ||
    !isRecord(runner) ||
    !isString(runner.id) ||
    (value.migratedFrom !== undefined && value.migratedFrom !== "claude-sdk")
  ) {
    return undefined;
  }
  // 깨진 carryOver는 그 필드만 버린다
  const { carryOver, ...header } = value;
  const parsed = parseCarryOver(carryOver);
  return { ...header, ...(parsed ? { carryOver: parsed } : {}) } as unknown as RecordHeader;
}

/** 틀린 images·tag는 그 필드만 버리고 항목은 살린다 */
function parseUserEntry(value: Record<string, unknown>): RecordEntry | undefined {
  if (!isString(value.text) || (value.source !== "human" && value.source !== "injected")) {
    return undefined;
  }
  const { images, tag, ...entry } = value;
  return {
    ...entry,
    ...(isStringArray(images) ? { images } : {}),
    ...(isInjectedTag(tag) ? { tag } : {}),
  } as unknown as RecordEntry;
}

function parseEntry(value: Record<string, unknown>): RecordEntry | undefined {
  if (value.type === "runner_state") {
    return "state" in value ? (value as unknown as RecordEntry) : undefined;
  }
  if (value.type === "title") {
    return isString(value.title) ? (value as unknown as RecordEntry) : undefined;
  }
  if (!isString(value.id) || !isString(value.at) || !isOptionalString(value.agentId) || !isOptionalStringArray(value.aliases)) {
    return undefined;
  }
  switch (value.type) {
    case "user":
      return parseUserEntry(value);
    case "assistant":
      return isString(value.text) ? (value as unknown as RecordEntry) : undefined;
    case "tool_call":
      return isString(value.toolUseId) && isString(value.name) && "input" in value
        ? (value as unknown as RecordEntry)
        : undefined;
    case "tool_result":
      return isString(value.toolUseId) && typeof value.isError === "boolean" && isString(value.text)
        ? (value as unknown as RecordEntry)
        : undefined;
    case "compact":
      return (value.trigger === "manual" || value.trigger === "auto") &&
        isNumber(value.preTokens) &&
        (value.postTokens === undefined || isNumber(value.postTokens))
        ? (value as unknown as RecordEntry)
        : undefined;
    case "turn_end":
      return isString(value.model) && isUsage(value.usage) && isNumber(value.costUsd) && typeof value.isError === "boolean"
        ? (value as unknown as RecordEntry)
        : undefined;
    case "handoff_out":
      return isString(value.toPersona) && isOptionalString(value.toDisplayName) && isOptionalString(value.toSessionId)
        ? (value as unknown as RecordEntry)
        : undefined;
    default:
      return undefined;
  }
}

/** JSONL 한 줄을 검증해 읽는다. 깨졌거나 모르는 항목이면 undefined. */
export function parseRecordLine(line: string): RecordHeader | RecordEntry | undefined {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (!isRecord(value)) {
    return undefined;
  }
  return value.type === "header" ? parseHeader(value) : parseEntry(value);
}
