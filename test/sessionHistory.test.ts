import { stripVTControlCharacters } from "node:util";
import { describe, expect, it } from "vitest";
import type { RecordEntry } from "../src/harness/record/types.js";
import { HISTORY_LINE_LIMIT, historyLines } from "../src/sessionHistory.js";

function plain(lines: string[]): string[] {
  return lines.map((line) => stripVTControlCharacters(line));
}

const AT = "2026-12-15T00:00:00.000Z";
const userEntry = (text: string, source: "human" | "injected" = "human"): RecordEntry => ({ type: "user", id: "u", at: AT, text, source });
const replyEntry = (text: string, agentId?: string): RecordEntry => ({
  type: "assistant",
  id: "a",
  at: AT,
  text,
  ...(agentId === undefined ? {} : { agentId }),
});

describe("historyLines (기록 항목)", () => {
  it("사용자 입력, 응답, 도구 호출을 화면과 같은 모양으로 빈 줄을 사이에 두고 그린다", () => {
    const lines = historyLines([
      userEntry("안녕\n둘째 줄"),
      replyEntry("**굵게**"),
      { type: "tool_call", id: "t", at: AT, toolUseId: "x", name: "Bash", input: { command: "ls" } },
    ]);
    expect(plain(lines)).toEqual(["> 안녕", "둘째 줄", "", "굵게", "", "⏺ Bash(ls)"]);
  });

  it("응답은 마크다운으로 렌더링하고, 코드 블록 안은 그대로 둔다", () => {
    const lines = plain(historyLines([replyEntry("**굵게**\n```\n**그대로**\n```")]));
    expect(lines[0]).toBe("굵게");
    expect(lines).toContain("**그대로**");
  });

  it("서브에이전트 항목, injected 입력, 명령 기록, compact·제목·상태 항목은 뺀다", () => {
    const lines = historyLines([
      userEntry("<task-notification>\n작업 끝</task-notification>", "injected"),
      userEntry("<command-name>/compact</command-name>"),
      replyEntry("서브에이전트", "a1"),
      { type: "tool_call", id: "t", at: AT, toolUseId: "x", name: "Bash", input: {}, agentId: "a1" },
      { type: "compact", id: "c", at: AT, trigger: "auto", preTokens: 1 },
      { type: "title", title: "제목" },
      { type: "runner_state", state: {} },
      userEntry("남는 입력"),
    ]);
    expect(plain(lines)).toEqual(["> 남는 입력"]);
  });

  it("숨은 요약 턴의 응답은 뺀다", () => {
    const lines = historyLines([
      { type: "user", id: "s", at: AT, text: "요약해줘", source: "injected", tag: "carrySummary" },
      replyEntry("요약"),
      userEntry("남는 입력"),
    ]);
    expect(plain(lines)).toEqual(["> 남는 입력"]);
  });

  it("그림을 붙인 입력은 그림 수를 덧붙이고, 글이 없으면 그림 수만 보인다", () => {
    const withImages = (text: string): RecordEntry => ({ type: "user", id: "u", at: AT, text, source: "human", images: ["a.png", "b.png"] });

    expect(plain(historyLines([withImages("이것 봐\n둘째 줄")]))).toEqual(["> 이것 봐", "둘째 줄 (그림 2장)"]);
    expect(plain(historyLines([withImages("")]))).toEqual(["> (그림 2장)"]);
  });

  it("넘긴 자리는 받은 인격의 표시 이름(없으면 인격 이름) 구분선", () => {
    const lines = historyLines([
      { type: "handoff_out", id: "h1", at: AT, toPersona: "yuri", toDisplayName: "유리" },
      { type: "handoff_out", id: "h2", at: AT, toPersona: "minjun" },
    ]);
    expect(plain(lines)).toEqual(["— 유리에게 넘겼어요 —", "", "— minjun에게 넘겼어요 —"]);
  });

  it("마지막 limit 줄만 남기고(잘린 앞쪽의 빈 줄은 버림), 기본 줄 수는 100이다", () => {
    expect(plain(historyLines([userEntry("a"), userEntry("b")], 2))).toEqual(["> b"]);
    expect(plain(historyLines([userEntry("첫 입력"), replyEntry("1\n2\n3")], 3))).toEqual(["1", "2", "3"]);
    const text = Array.from({ length: 150 }, (_, index) => `줄 ${index + 1}`).join("\n");
    expect(historyLines([replyEntry(text)])).toHaveLength(HISTORY_LINE_LIMIT);
  });
});
