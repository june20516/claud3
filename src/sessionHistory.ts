import { styleText } from "node:util";
import { getSessionMessages } from "@anthropic-ai/claude-agent-sdk";
import type { SessionMessage } from "@anthropic-ai/claude-agent-sdk";
import type { RecordEntry } from "./harness/record/types.js";
import { summarizeToolInput } from "./events.js";
import { renderMarkdownLine } from "./markdown.js";

/** resume할 때 보여 줄 이전 대화 줄 수. */
export const HISTORY_LINE_LIMIT = 100;

export type SessionMessageReader = (sessionId: string) => Promise<SessionMessage[]>;

/** Claude Code가 남기는 슬래시 명령 기록. 대화 내용이 아니므로 보이지 않는다. */
const COMMAND_RECORD_PATTERN = /^<(command-|local-command-)/;

export type ContentBlock = {
  type: string;
  text?: unknown;
  name?: unknown;
  input?: unknown;
  id?: unknown;
  tool_use_id?: unknown;
  is_error?: unknown;
};

export function contentOf(message: SessionMessage): unknown {
  const body = message.message;
  return typeof body === "object" && body !== null && "content" in body ? body.content : undefined;
}

export function blocksOf(content: unknown): ContentBlock[] {
  if (!Array.isArray(content)) {
    return [];
  }
  return content.filter(
    (block): block is ContentBlock => typeof block === "object" && block !== null && typeof block.type === "string",
  );
}

/**
 * 사람이 아닌 출처(subagent 보고 peer, 작업 알림 task-notification 등)에서 들어온 입력인지.
 * 작업 알림은 is_meta가 없어 origin으로만 가릴 수 있다. origin이 없으면 사람이 쓴 입력이다.
 */
function isInjected(origin: unknown): boolean {
  if (typeof origin !== "object" || origin === null) {
    return false;
  }
  const { kind } = origin as Record<string, unknown>;
  return kind !== "human";
}

/** 화면에 보일 메시지인지. 서브에이전트, 메타, 하네스가 넣은 입력, compact 요약은 뺀다. */
export function isVisible(message: SessionMessage): boolean {
  const flags: Record<string, unknown> = message;
  return (
    message.type !== "system" &&
    message.parent_tool_use_id === null &&
    flags.is_meta !== true &&
    !isInjected(flags.origin) &&
    flags.isCompactSummary !== true
  );
}

export function userText(content: unknown): string | undefined {
  const text =
    typeof content === "string"
      ? content
      : blocksOf(content)
          .flatMap((block) => (block.type === "text" && typeof block.text === "string" ? [block.text] : []))
          .join("\n");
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

function toolBlock(block: ContentBlock): string[] {
  const name = typeof block.name === "string" ? block.name : "도구";
  const input = typeof block.input === "object" && block.input !== null ? (block.input as Record<string, unknown>) : {};
  return [`⏺ ${name}(${summarizeToolInput(name, input)})`];
}

/** 메시지 하나를 화면 블록들로 바꾼다. 블록 사이에는 빈 줄이 들어간다. */
function blocksOfMessage(message: SessionMessage): string[][] {
  const content = contentOf(message);
  if (message.type === "user") {
    const text = userText(content);
    return text === undefined ? [] : [userBlock(text)];
  }
  return blocksOf(content).flatMap((block) => {
    if (block.type === "text" && typeof block.text === "string") {
      const lines = assistantTextBlock(block.text);
      return lines === undefined ? [] : [lines];
    }
    return block.type === "tool_use" ? [toolBlock(block)] : [];
  });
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

/** SDK 세션 메시지를 화면 줄로 바꾼다. 옛 화면 경로(`loadHistoryLines`)가 쓴다. 하네스 기록 옮기기는 SDK 타입 없이 `harness/record/migrate.ts`가 따로 해석한다. */
export function messageHistoryLines(messages: readonly SessionMessage[], limit = HISTORY_LINE_LIMIT): string[] {
  return joinBlocks(messages.filter(isVisible).flatMap(blocksOfMessage), limit);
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
      return [toolBlock({ type: "tool_use", name: entry.name, input: entry.input })];
    default:
      return [];
  }
}

/** 하네스 기록 항목을 대화 화면과 같은 모양의 줄로 바꾸고 마지막 limit 줄만 남긴다. */
export function historyLines(entries: readonly RecordEntry[], limit = HISTORY_LINE_LIMIT): string[] {
  return joinBlocks(entries.filter(isVisibleEntry).flatMap(blockOfEntry), limit);
}

export async function loadHistoryLines(
  sessionId: string,
  readMessages: SessionMessageReader = (id) => getSessionMessages(id),
): Promise<string[]> {
  return messageHistoryLines(await readMessages(sessionId));
}
