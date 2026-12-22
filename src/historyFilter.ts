import type { RecordEntry } from "./harness/record/types.js";

/** Claude Code가 남기는 슬래시 명령 기록. 대화 내용이 아니므로 보이지 않는다. */
const COMMAND_RECORD_PATTERN = /^<(command-|local-command-)/;

/** 보일 사용자 글. 비었거나 슬래시 명령 기록이면 undefined. 기억 구간 만들기도 같은 규칙을 쓴다. */
export function userText(text: string): string | undefined {
  const trimmed = text.trim();
  return trimmed === "" || COMMAND_RECORD_PATTERN.test(trimmed) ? undefined : trimmed;
}

/** 항목 하나만 보고 판단한다. 서브에이전트 항목과 injected 입력은 뺀다. */
export function isVisibleEntry(entry: RecordEntry): boolean {
  return (
    entry.type === "handoff_out" ||
    (entry.type === "user" && entry.source === "human") ||
    ((entry.type === "assistant" || entry.type === "tool_call") && entry.agentId === undefined)
  );
}

/**
 * 화면·기억에 보일 기록 항목. 숨은 요약 턴(`carrySummary` 입력부터 다음 입력 전까지)의 응답은
 * 항목 하나만으로 알 수 없어 순서대로 훑는다. 그래서 잘라 낸 목록이 아니라 전체 목록을 넘겨야 한다.
 */
export function visibleEntries(entries: readonly RecordEntry[]): RecordEntry[] {
  let inSummaryTurn = false;
  return entries.filter((entry) => {
    if (entry.type === "user") {
      inSummaryTurn = entry.tag === "carrySummary";
    }
    const hidden = inSummaryTurn && entry.type !== "handoff_out";
    return !hidden && isVisibleEntry(entry);
  });
}
