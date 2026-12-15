import { styleText } from "node:util";
import { isRecord } from "./harness/guards.js";
import type { RecordEntry } from "./harness/record/types.js";
import { summarizeToolInput } from "./harness/toolSummary.js";
import { renderMarkdownLine } from "./markdown.js";

/** resume할 때 보여 줄 이전 대화 줄 수. */
export const HISTORY_LINE_LIMIT = 100;

/** Claude Code가 남기는 슬래시 명령 기록. 대화 내용이 아니므로 보이지 않는다. */
const COMMAND_RECORD_PATTERN = /^<(command-|local-command-)/;

/** 보일 사용자 글. 비었거나 슬래시 명령 기록이면 undefined. 기억 구간 만들기도 같은 규칙을 쓴다. */
export function userText(text: string): string | undefined {
  const trimmed = text.trim();
  return trimmed === "" || COMMAND_RECORD_PATTERN.test(trimmed) ? undefined : trimmed;
}

function userBlock(text: string): string[] {
  const [first = "", ...rest] = text.split("\n");
  return [`${styleText("dim", "> ")}${first}`, ...rest];
}

function assistantTextBlock(text: string): string[] | undefined {
  const trimmed = text.trim();
  if (trimmed === "") {
    return undefined;
  }
  const state = { inCodeBlock: false };
  return trimmed.split("\n").map((line) => renderMarkdownLine(line, state));
}

function toolBlock(name: string, input: unknown): string[] {
  return [`⏺ ${name}(${summarizeToolInput(name, isRecord(input) ? input : {})})`];
}

/** 블록들 사이에 빈 줄을 넣고 마지막 limit 줄만 남긴다. 잘린 앞쪽의 빈 줄은 버린다. */
function joinBlocks(blocks: string[][], limit: number): string[] {
  const lines = blocks.flatMap((block, index) => (index === 0 ? block : ["", ...block]));
  const tail = lines.slice(-limit);
  while (tail[0] === "") {
    tail.shift();
  }
  return tail;
}

/** 화면에 보일 기록 항목인지. 서브에이전트 항목과 injected 입력은 뺀다. */
export function isVisibleEntry(entry: RecordEntry): boolean {
  return (
    (entry.type === "user" && entry.source === "human") ||
    ((entry.type === "assistant" || entry.type === "tool_call") && entry.agentId === undefined)
  );
}

function blockOfEntry(entry: RecordEntry): string[][] {
  switch (entry.type) {
    case "user": {
      const text = userText(entry.text);
      return text === undefined ? [] : [userBlock(text)];
    }
    case "assistant": {
      const lines = assistantTextBlock(entry.text);
      return lines === undefined ? [] : [lines];
    }
    case "tool_call":
      return [toolBlock(entry.name, entry.input)];
    default:
      return [];
  }
}

/** 하네스 기록 항목을 대화 화면과 같은 모양의 줄로 바꾸고 마지막 limit 줄만 남긴다. */
export function historyLines(entries: readonly RecordEntry[], limit = HISTORY_LINE_LIMIT): string[] {
  return joinBlocks(entries.filter(isVisibleEntry).flatMap(blockOfEntry), limit);
}
