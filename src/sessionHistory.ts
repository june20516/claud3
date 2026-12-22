import { styleText } from "node:util";
import { isRecord } from "./harness/guards.js";
import type { RecordEntry } from "./harness/record/types.js";
import { summarizeToolInput } from "./harness/toolSummary.js";
import { isVisibleEntry, userText, visibleEntries } from "./historyFilter.js";
import { renderMarkdownLine } from "./markdown.js";

export { isVisibleEntry, userText };

/** resume할 때 보여 줄 이전 대화 줄 수. */
export const HISTORY_LINE_LIMIT = 100;

function userBlock(text: string): string[] {
  const [first = "", ...rest] = text.split("\n");
  return [`${styleText("dim", "> ")}${first}`, ...rest];
}

/** 그림만 보낸 입력은 글이 비어 있어도 그림 수를 보인다. */
function userEntryBlock(entry: Extract<RecordEntry, { type: "user" }>): string[][] {
  const text = userText(entry.text);
  const imageCount = entry.images?.length ?? 0;
  if (imageCount === 0) {
    return text === undefined ? [] : [userBlock(text)];
  }
  const imageLabel = `(그림 ${imageCount}장)`;
  return [userBlock(text === undefined ? imageLabel : `${text} ${imageLabel}`)];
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

function blockOfEntry(entry: RecordEntry): string[][] {
  switch (entry.type) {
    case "user":
      return userEntryBlock(entry);
    case "handoff_out":
      return [[`— ${entry.toDisplayName ?? entry.toPersona}에게 넘겼어요 —`]];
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
  return joinBlocks(visibleEntries(entries).flatMap(blockOfEntry), limit);
}
