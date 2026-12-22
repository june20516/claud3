import type { RecordEntry } from "../../harness/record/types.js";
import { userText, visibleEntries } from "../../historyFilter.js";
import { charCount, sliceChars } from "../text.js";
import { SEGMENT_LIMITS } from "../tuning.js";

export interface SegmentLimits {
  userChars: number;
  assistantChars: number;
  totalChars: number;
}

/** 기억 기록에 넘길 대화 구간. */
export interface Segment {
  /** "사용자: …", "<인격 이름>: …", "⏺ 도구 (성공|실패|결과 없음)" 줄. */
  lines: string[];
  /** 커서 이전의 마지막 사용자 입력·응답 2쌍(같은 형식). 맥락 참고용이며 기록 대상이 아니다. */
  context: string[];
  /** 원본 목록에서 id가 있는 마지막 항목의 id. 보이지 않는 항목 뒤에서 다시 시작하지 않도록 거르기 전 기준이다. */
  lastId: string;
  userInputs: number;
}

const CONTEXT_PAIRS = 2;
const OMITTED_LINE = "(앞부분 생략)";
const USER_PREFIX = "사용자: ";

function clip(text: string, limit: number): string {
  return charCount(text) > limit ? `${sliceChars(text, limit)}…` : text;
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** 기록 항목의 id. `runner_state`·`title`처럼 id가 없는 항목은 undefined. */
function idOf(entry: RecordEntry): string | undefined {
  return "id" in entry ? entry.id : undefined;
}

/** 커서가 가리키는 항목인지. 옮긴 기록은 항목이 없는 SDK 줄의 uuid를 `aliases`로 갖는다. */
function isCursorEntry(entry: RecordEntry, cursor: string): boolean {
  return idOf(entry) === cursor || ("aliases" in entry && entry.aliases?.includes(cursor) === true);
}

/** 커서 다음 항목의 위치. 커서가 null이면 0, 못 찾으면(압축으로 사라짐) 마지막 compact 항목 다음. */
function startIndex(entries: readonly RecordEntry[], cursor: string | null): number {
  if (cursor === null) {
    return 0;
  }
  const cursorIndex = entries.findIndex((entry) => isCursorEntry(entry, cursor));
  if (cursorIndex >= 0) {
    return cursorIndex + 1;
  }
  return entries.findLastIndex((entry) => entry.type === "compact") + 1;
}

/** tool_use id → 성공 여부. 결과가 없는 도구는 들어 있지 않다. */
function toolOutcomes(entries: readonly RecordEntry[]): Map<string, boolean> {
  const outcomes = new Map<string, boolean>();
  for (const entry of entries) {
    if (entry.type === "tool_result") {
      outcomes.set(entry.toolUseId, !entry.isError);
    }
  }
  return outcomes;
}

interface Line {
  text: string;
  fromUser: boolean;
}

function linesOf(
  entries: readonly RecordEntry[],
  speakerName: string,
  limits: SegmentLimits,
  outcomes: Map<string, boolean>,
  includeTools: boolean,
): Line[] {
  return entries.flatMap((entry): Line[] => {
    switch (entry.type) {
      case "user": {
        const text = userText(entry.text);
        return text === undefined ? [] : [{ text: `${USER_PREFIX}${clip(oneLine(text), limits.userChars)}`, fromUser: true }];
      }
      case "assistant":
        return entry.text.trim() === ""
          ? []
          : [{ text: `${speakerName}: ${clip(oneLine(entry.text), limits.assistantChars)}`, fromUser: false }];
      case "tool_call": {
        if (!includeTools) {
          return [];
        }
        const outcome = outcomes.get(entry.toolUseId);
        const label = outcome === undefined ? "결과 없음" : outcome ? "성공" : "실패";
        return [{ text: `⏺ ${entry.name} (${label})`, fromUser: false }];
      }
      default:
        return [];
    }
  });
}

/** 앞쪽 줄부터 버려 합계가 totalChars 이하가 되게 한다. 버렸으면 맨 앞에 생략 표시. */
function fitTotal(lines: string[], totalChars: number): string[] {
  let total = lines.reduce((sum, line) => sum + charCount(line), 0);
  let start = 0;
  while (total > totalChars && start < lines.length) {
    total -= charCount(lines[start] ?? "");
    start++;
  }
  return start === 0 ? lines : [OMITTED_LINE, ...lines.slice(start)];
}

/** 커서 이전의 마지막 사용자 입력 CONTEXT_PAIRS개부터 끝까지(도구 제외). */
function contextLines(lines: Line[]): string[] {
  const userIndexes = lines.flatMap((line, index) => (line.fromUser ? [index] : []));
  const from = userIndexes.at(-CONTEXT_PAIRS) ?? 0;
  return lines.slice(from).map((line) => line.text);
}

/**
 * 커서 다음부터 끝까지의 대화 구간. 커서 뒤에 항목이 없으면 undefined.
 * 사용자 입력과 응답 텍스트는 잘라서 넣고, 도구는 이름과 성공·실패만 넣는다.
 */
export function buildSegment(
  entries: readonly RecordEntry[],
  cursor: string | null,
  speakerName: string,
  limits: SegmentLimits = SEGMENT_LIMITS,
): Segment | undefined {
  const start = startIndex(entries, cursor);
  const lastId = entries.findLast((entry) => idOf(entry) !== undefined);
  const lastEntryId = lastId === undefined ? undefined : idOf(lastId);
  if (start >= entries.length || lastEntryId === undefined) {
    return undefined;
  }
  const outcomes = toolOutcomes(entries);
  // 커서가 숨은 요약 턴 안에 있을 수 있으므로 자르기 전에 전체에서 거른다
  const visible = new Set(visibleEntries(entries));
  const visibleIn = (part: RecordEntry[]): RecordEntry[] => part.filter((entry) => visible.has(entry));
  const segmentLines = linesOf(visibleIn(entries.slice(start)), speakerName, limits, outcomes, true);
  const before = cursor === null ? [] : linesOf(visibleIn(entries.slice(0, start)), speakerName, limits, outcomes, false);
  return {
    lines: fitTotal(segmentLines.map((line) => line.text), limits.totalChars),
    context: contextLines(before),
    lastId: lastEntryId,
    userInputs: segmentLines.filter((line) => line.fromUser).length,
  };
}
