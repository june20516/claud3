import { describe, expect, it } from "vitest";
import type { RecordEntry } from "../src/harness/record/types.js";
import { buildSegment } from "../src/persona/memory/segment.js";

let counter = 0;
const AT = "2026-12-15T00:00:00.000Z";

function nextId(): string {
  counter++;
  return `e${counter}`;
}

const user = (text: string, source: "human" | "injected" = "human"): RecordEntry => ({
  type: "user",
  id: nextId(),
  at: AT,
  text,
  source,
});
const reply = (text: string, agentId?: string): RecordEntry => ({
  type: "assistant",
  id: nextId(),
  at: AT,
  text,
  ...(agentId === undefined ? {} : { agentId }),
});
const toolCall = (toolUseId: string, name: string): RecordEntry => ({
  type: "tool_call",
  id: nextId(),
  at: AT,
  toolUseId,
  name,
  input: { command: "ls" },
});
const toolResult = (toolUseId: string, isError: boolean): RecordEntry => ({
  type: "tool_result",
  id: nextId(),
  at: AT,
  toolUseId,
  isError,
  text: "출력 본문",
});
const compact = (): RecordEntry => ({ type: "compact", id: nextId(), at: AT, trigger: "auto", preTokens: 100 });
const idOf = (entry: RecordEntry | undefined): string | null => (entry !== undefined && "id" in entry ? entry.id : null);

describe("buildSegment", () => {
  it("커서가 null이면 처음부터", () => {
    const entries = [user("안녕"), reply("네, 선배.")];
    expect(buildSegment(entries, null, "유리")).toEqual({
      lines: ["사용자: 안녕", "유리: 네, 선배."],
      context: [],
      lastId: idOf(entries[1]),
      userInputs: 1,
    });
  });

  it("커서(기록 항목 id) 다음부터 자르고, 커서가 마지막이면 undefined", () => {
    const entries = [user("하나"), reply("둘"), user("셋"), reply("넷")];
    expect(buildSegment(entries, idOf(entries[1]), "유리")?.lines).toEqual(["사용자: 셋", "유리: 넷"]);
    expect(buildSegment(entries, idOf(entries[3]), "유리")).toBeUndefined();
  });

  it("커서가 항목의 aliases에 있으면 그 항목 다음부터", () => {
    const entries = [user("하나"), { ...reply("둘"), aliases: ["생각-uuid"] }, user("셋")];
    expect(buildSegment(entries, "생각-uuid", "유리")?.lines).toEqual(["사용자: 셋"]);
  });

  it("커서를 못 찾으면 마지막 compact 항목 다음부터, compact가 없으면 처음부터", () => {
    const withCompact = [user("요약 전"), compact(), user("요약 후"), reply("응답")];
    expect(buildSegment(withCompact, "사라진 id", "유리")?.lines).toEqual(["사용자: 요약 후", "유리: 응답"]);
    const without = [user("하나"), reply("둘")];
    expect(buildSegment(without, "사라진 id", "유리")?.lines).toEqual(["사용자: 하나", "유리: 둘"]);
  });

  it("서브에이전트·injected 입력·명령 기록·compact·제목·상태 항목은 뺀다", () => {
    const entries: RecordEntry[] = [
      user("진짜 입력"),
      reply("서브에이전트", "a1"),
      user("<task-notification>\n작업 끝</task-notification>", "injected"),
      user("<command-name>/compact</command-name>"),
      compact(),
      { type: "title", title: "제목" },
      { type: "runner_state", state: {} },
    ];
    expect(buildSegment(entries, null, "유리")?.lines).toEqual(["사용자: 진짜 입력"]);
  });

  it("숨은 요약 턴의 응답과 도구는 빼고, 커서가 그 턴 안에 있어도 뺀다", () => {
    const summaryRequest: RecordEntry = { type: "user", id: nextId(), at: AT, text: "요약해줘", source: "injected", tag: "carrySummary" };
    const entries = [user("안녕"), reply("네"), summaryRequest, reply("요약"), toolCall("t1", "Read"), user("다음"), reply("응")];

    expect(buildSegment(entries, null, "유리")?.lines).toEqual(["사용자: 안녕", "유리: 네", "사용자: 다음", "유리: 응"]);
    expect(buildSegment(entries, summaryRequest.id, "유리")?.lines).toEqual(["사용자: 다음", "유리: 응"]);
  });

  it("도구는 이름과 성공·실패만, 출력 본문은 넣지 않는다", () => {
    const entries = [
      user("해줘"),
      toolCall("t1", "Bash"),
      toolResult("t1", false),
      toolCall("t2", "Read"),
      toolResult("t2", true),
      toolCall("t3", "Edit"),
    ];
    const lines = buildSegment(entries, null, "유리")?.lines ?? [];
    expect(lines).toEqual(["사용자: 해줘", "⏺ Bash (성공)", "⏺ Read (실패)", "⏺ Edit (결과 없음)"]);
    expect(lines.join("\n")).not.toContain("출력 본문");
  });

  it("서브에이전트의 도구 호출은 넣지 않는다", () => {
    const entries: RecordEntry[] = [user("해줘"), { ...toolCall("t1", "Bash"), agentId: "a1" } as RecordEntry];
    expect(buildSegment(entries, null, "유리")?.lines).toEqual(["사용자: 해줘"]);
  });

  it("긴 입력·응답은 자른다", () => {
    const lines = buildSegment([user("가".repeat(1_200)), reply("나".repeat(500))], null, "유리")?.lines ?? [];
    expect(lines[0]).toBe(`사용자: ${"가".repeat(1_000)}…`);
    expect(lines[1]).toBe(`유리: ${"나".repeat(400)}…`);
  });

  it("전체가 한도를 넘으면 앞쪽을 버리고 생략 표시", () => {
    const entries = [user("첫째"), reply("하나"), user("둘째"), reply("둘")];
    const lines = buildSegment(entries, null, "유리", { userChars: 1_000, assistantChars: 400, totalChars: 15 })?.lines;
    expect(lines).toEqual(["(앞부분 생략)", "사용자: 둘째", "유리: 둘"]);
  });

  it("맥락은 커서 이전의 마지막 2쌍", () => {
    const entries = [user("a"), reply("1"), user("b"), reply("2"), user("c"), reply("3"), user("지금")];
    const segment = buildSegment(entries, idOf(entries[5]), "유리");
    expect(segment?.context).toEqual(["사용자: b", "유리: 2", "사용자: c", "유리: 3"]);
  });

  it("응답만 있으면 사용자 입력 0", () => {
    const entries = [user("전"), reply("후속 응답")];
    expect(buildSegment(entries, idOf(entries[0]), "유리")?.userInputs).toBe(0);
  });

  it("lastId는 마지막 항목이 injected 입력이어도 그 id, id 없는 항목은 건너뛴다", () => {
    const entries: RecordEntry[] = [user("입력"), user("알림", "injected"), { type: "runner_state", state: {} }];
    expect(buildSegment(entries, null, "유리")?.lastId).toBe(idOf(entries[1]));
  });

  it("id가 있는 항목이 없으면 undefined", () => {
    expect(buildSegment([{ type: "title", title: "제목" }], null, "유리")).toBeUndefined();
  });
});
