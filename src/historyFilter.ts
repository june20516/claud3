import type { RecordEntry } from "./harness/record/types.js";

/** Claude Code가 남기는 슬래시 명령 기록. 대화 내용이 아니므로 보이지 않는다. */
const COMMAND_RECORD_PATTERN = /^<(command-|local-command-)/;

/** 보일 사용자 글. 비었거나 슬래시 명령 기록이면 undefined. 기억 구간 만들기도 같은 규칙을 쓴다. */
export function userText(text: string): string | undefined {
  const trimmed = text.trim();
  return trimmed === "" || COMMAND_RECORD_PATTERN.test(trimmed) ? undefined : trimmed;
}

/** 화면에 보일 기록 항목인지. 서브에이전트 항목과 injected 입력은 뺀다. */
export function isVisibleEntry(entry: RecordEntry): boolean {
  return (
    (entry.type === "user" && entry.source === "human") ||
    ((entry.type === "assistant" || entry.type === "tool_call") && entry.agentId === undefined)
  );
}
