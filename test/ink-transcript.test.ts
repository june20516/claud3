import { stripVTControlCharacters } from "node:util";
import { describe, expect, it } from "vitest";
import { describePermissionMode } from "../src/permissionModes.js";
import { AGENT_FAILED_TEXT, CREDIT_HINT, HISTORY_HEADER } from "../src/ui/plain.js";
import {
  addNotice,
  addUserInput,
  commitStreaming,
  initialTranscript,
  reduceTranscript,
  startTurn,
  type TranscriptState,
} from "../src/ui/ink/transcript.js";
import type { HarnessEvent } from "../src/harness/events.js";
import type { RecordEntry } from "../src/harness/record/types.js";
import { historyLines } from "../src/sessionHistory.js";

function reduceAll(events: HarnessEvent[], start: TranscriptState = initialTranscript): TranscriptState {
  return events.reduce(reduceTranscript, start);
}

const ZERO_USAGE = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };

function turnResult(fields: { costUsd: number; totalCostUsd: number; isError: boolean; errorMessage?: string }): HarnessEvent {
  return { type: "turn_result", usage: ZERO_USAGE, model: "opus", ...fields };
}

const toolStart: HarnessEvent = {
  type: "tool_start",
  toolUseId: "t1",
  name: "Read",
  summary: "a.ts",
  input: { file_path: "a.ts" },
};

describe("addUserInput / addNotice", () => {
  it("사용자 입력을 done에 추가하고 id를 올린다", () => {
    const state = addUserInput(initialTranscript, "안녕");
    expect(state.done).toEqual([{ kind: "user", id: 0, text: "안녕" }]);
    expect(state.nextId).toBe(1);
  });

  it("진행 중 응답이 있으면 먼저 확정한다", () => {
    const state = addUserInput(reduceAll([{ type: "text_delta", text: "답" }]), "다음");
    expect(state.streaming).toBeUndefined();
    expect(state.done.map((item) => item.kind)).toEqual(["assistant", "user"]);
  });

  it("notice를 tone과 함께 추가한다", () => {
    const state = addNotice(initialTranscript, "error", "문제");
    expect(state.done).toEqual([{ kind: "notice", id: 0, tone: "error", text: "문제" }]);
  });

  it("원본 state를 바꾸지 않는다", () => {
    addUserInput(initialTranscript, "x");
    addNotice(initialTranscript, "info", "x");
    expect(initialTranscript.done).toEqual([]);
    expect(initialTranscript.nextId).toBe(0);
  });
});

describe("commitStreaming", () => {
  it("streaming이 없으면 같은 state를 돌려준다", () => {
    expect(commitStreaming(initialTranscript)).toBe(initialTranscript);
  });

  it("아직 끝나지 않은 마지막 줄을 done으로 옮긴다", () => {
    const streaming = reduceAll([{ type: "text_delta", text: "일부" }]);
    const state = commitStreaming(streaming);
    expect(state.streaming).toBeUndefined();
    expect(state.done).toEqual([{ kind: "assistant", id: 0, text: "일부", attached: false }]);
    expect(streaming.streaming).toBeDefined();
  });

  it("남은 조각이 없으면 streaming만 없앤다", () => {
    const state = commitStreaming(reduceAll([{ type: "text_delta", text: "끝\n" }]));
    expect(state.streaming).toBeUndefined();
    expect(state.done).toEqual([{ kind: "assistant", id: 0, text: "끝", attached: false }]);
  });
});

function assistantTexts(state: TranscriptState): string[] {
  return state.done.flatMap((item) => (item.kind === "assistant" ? [stripVTControlCharacters(item.text)] : []));
}

describe("reduceTranscript", () => {
  it("줄바꿈 없는 text_delta는 streaming에 이어 붙인다", () => {
    const state = reduceAll([
      { type: "text_delta", text: "안" },
      { type: "text_delta", text: "녕" },
    ]);
    expect(state.streaming?.pending).toBe("안녕");
    expect(state.done).toEqual([]);
  });

  it("여러 줄 delta의 완성 줄은 바로 done에 넣고 마지막 조각만 streaming에 남긴다", () => {
    const first = reduceAll([{ type: "text_delta", text: "첫 줄\n둘" }]);
    expect(first.done).toEqual([{ kind: "assistant", id: 0, text: "첫 줄", attached: false }]);
    expect(first.streaming?.pending).toBe("둘");

    const second = reduceTranscript(first, { type: "text_delta", text: "째 줄\n셋째\n넷" });
    expect(second.done[1]).toEqual({ kind: "assistant", id: 1, text: "둘째 줄\n셋째", attached: true });
    expect(second.streaming?.pending).toBe("넷");
  });

  it("코드 블록 상태가 delta 사이에 이어진다", () => {
    const state = commitStreaming(
      reduceAll([
        { type: "text_delta", text: "```\n" },
        { type: "text_delta", text: "- a\n```\n" },
        { type: "text_delta", text: "- b" },
      ]),
    );
    expect(assistantTexts(state).join("\n")).toBe("```\n- a\n```\n• b");
  });

  it("빈 줄은 다음 내용이 올 때까지 미뤄 응답 끝에 빈 줄을 남기지 않는다", () => {
    const trailing = commitStreaming(reduceAll([{ type: "text_delta", text: "a\n\n" }]));
    expect(assistantTexts(trailing)).toEqual(["a"]);

    const between = commitStreaming(
      reduceAll([
        { type: "text_delta", text: "a\n\n" },
        { type: "text_delta", text: "b" },
      ]),
    );
    expect(assistantTexts(between)).toEqual(["a", "\nb"]);
  });

  it("text_delta 외 이벤트는 streaming을 확정한다", () => {
    const state = reduceAll([{ type: "text_delta", text: "응답" }, toolStart]);
    expect(state.streaming).toBeUndefined();
    expect(state.done[0]).toEqual({ kind: "assistant", id: 0, text: "응답", attached: false });
    expect(state.running).toHaveLength(1);
  });

  it("tool_start는 도구 줄(입력 포함)을 바로 done에 넣고 running에는 실행 중 표시만 둔다", () => {
    const state = reduceAll([toolStart]);
    expect(state.done).toEqual([
      { kind: "tool", id: 0, name: "Read", summary: "a.ts", input: { file_path: "a.ts" } },
    ]);
    expect(state.running).toEqual([{ toolUseId: "t1", name: "Read", summary: "a.ts" }]);
  });

  it("정상으로 끝난 도구는 실행 중 표시만 없앤다", () => {
    const state = reduceAll([toolStart, { type: "tool_end", toolUseId: "t1", isError: false, summary: "ok" }]);
    expect(state.running).toEqual([]);
    expect(state.done).toHaveLength(1);
  });

  it("오류로 끝난 도구는 도구 줄에 붙는 오류 notice를 넣는다", () => {
    const state = reduceAll([toolStart, { type: "tool_end", toolUseId: "t1", isError: true, summary: "없음" }]);
    expect(state.running).toEqual([]);
    expect(state.done[1]).toEqual({ kind: "notice", id: 1, tone: "error", text: "  ⎿ 없음", attached: true });
  });

  it("알 수 없는 toolUseId의 tool_end는 무시한다", () => {
    const state = reduceAll([toolStart, { type: "tool_end", toolUseId: "zz", isError: true, summary: "" }]);
    expect(state.running).toHaveLength(1);
    expect(state.done).toHaveLength(1);
  });

  it("병렬 도구는 끝난 것만 실행 중 표시를 없앤다", () => {
    const state = reduceAll([
      toolStart,
      { ...toolStart, toolUseId: "t2" },
      { type: "tool_end", toolUseId: "t2", isError: false, summary: "" },
    ]);
    expect(state.running.map((tool) => tool.toolUseId)).toEqual(["t1"]);
    expect(state.done).toHaveLength(2);
  });

  it("turn_result는 누적 비용을 갱신하고 비용 dim notice를 넣는다", () => {
    const state = reduceAll([turnResult({ costUsd: 0.0123, totalCostUsd: 0.5, isError: false })]);
    expect(state.sessionCostUsd).toBe(0.5);
    expect(state.done).toEqual([{ kind: "notice", id: 0, tone: "dim", text: "── $0.0123 · 누적 $0.5000" }]);
  });

  it("오류 turn_result는 error notice를 비용 notice 앞에 넣는다", () => {
    const state = reduceAll([
      turnResult({ costUsd: 0, totalCostUsd: 0, isError: true, errorMessage: "boom" }),
    ]);
    expect(state.done.map((item) => (item.kind === "notice" ? [item.tone, item.text] : item.kind))).toEqual([
      ["error", "boom"],
      ["dim", "── $0.0000 · 누적 $0.0000"],
    ]);
  });

  it("credit balance 오류면 크레딧 안내를 하나 더 넣는다", () => {
    const state = reduceAll([
      turnResult({ costUsd: 0, totalCostUsd: 0, isError: true, errorMessage: "Credit balance is too low" }),
    ]);
    expect(state.done[1]).toMatchObject({ kind: "notice", tone: "error", text: CREDIT_HINT });
    expect(state.done).toHaveLength(3);
  });

  it("session_start는 header(실행기·모델)와 model을 설정한다", () => {
    const state = reduceAll([{ type: "session_start", sessionId: "s", runner: "claude-sdk", model: "opus" }]);
    expect(state.model).toBe("opus");
    expect(state.header).toBe("claud3 · claude-sdk · opus");
  });

  it("session_start의 모델이 비었으면(설정 기본값) model을 두지 않고 기본 모델로 보인다", () => {
    const state = reduceAll([{ type: "session_start", sessionId: "s", runner: "claude-sdk", model: "" }]);
    expect(state.model).toBeUndefined();
    expect(state.header).toBe("claud3 · claude-sdk · 기본 모델");
  });

  it("input·thinking_delta는 화면에 아무것도 더하지 않는다(입력은 화면이 이미 그렸다)", () => {
    const state = reduceAll([
      { type: "input", entryId: "e1", text: "안녕", source: "human" },
      { type: "thinking_delta", text: "생각" },
    ]);
    expect(state).toEqual(initialTranscript);
  });

  it("notice(훅 안내)는 info notice 한 줄을 넣는다", () => {
    const state = reduceAll([{ type: "notice", text: "훅 안내" }]);
    expect(state.done).toEqual([{ kind: "notice", id: 0, tone: "info", text: "훅 안내" }]);
  });

  it("permission_mode는 모드를 설정하고 dim notice를 넣는다", () => {
    const state = reduceAll([{ type: "permission_mode", mode: "plan" }]);
    expect(state.permissionMode).toBe("plan");
    expect(state.done).toEqual([
      { kind: "notice", id: 0, tone: "dim", text: `권한 모드: ${describePermissionMode("plan")}` },
    ]);
  });

  it("error는 오류 notice를 넣는다", () => {
    const state = reduceAll([{ type: "error", message: "실패" }]);
    expect(state.done).toEqual([{ kind: "notice", id: 0, tone: "error", text: "오류: 실패" }]);
  });

  it("기록이 없는 세션(resumable false)은 이어서 안내 없이 누적 비용만 넣는다", () => {
    const state = reduceAll([{ type: "session_closed", sessionId: "abc", totalCostUsd: 1.5, resumable: false }]);
    const text = JSON.stringify(state);
    expect(text).not.toContain("--resume");
    expect(text).not.toContain("abc");
    expect(text).toContain("누적 비용 $1.5000");
  });

  it("session_closed는 세션 ID와 누적 비용 info notice를 넣는다", () => {
    const state = reduceAll([{ type: "session_closed", sessionId: "abc", totalCostUsd: 1.5, resumable: true }]);
    expect(state.done).toEqual([
      {
        kind: "notice",
        id: 0,
        tone: "info",
        text: "세션 ID: abc  (이어서: claud3 --resume abc)\n누적 비용 $1.5000",
      },
    ]);
  });

  it("원본 state를 바꾸지 않는다", () => {
    const before = reduceAll([toolStart]);
    const snapshot = structuredClone(before);
    reduceTranscript(before, { type: "tool_end", toolUseId: "t1", isError: false, summary: "" });
    reduceTranscript(before, { type: "text_delta", text: "x" });
    expect(before).toEqual(snapshot);
  });
});

describe("carry_over 이벤트", () => {
  it("이어받은 글의 앞 80자를 한 줄 안내로 넣는다", () => {
    const text = `첫 줄\n${"가".repeat(100)}`;
    const state = reduceAll([{ type: "carry_over", carryOver: { kind: "summary", fromSessionId: "s0", text } }]);

    expect(state.done).toEqual([{ kind: "notice", id: 0, tone: "info", text: `이어받은 대화: 첫 줄 ${"가".repeat(76)}` }]);
  });
});

describe("history 이벤트", () => {
  const AT = "2026-12-15T00:00:00.000Z";
  const entries: RecordEntry[] = [
    { type: "user", id: "u1", at: AT, text: "이전 입력", source: "human" },
    { type: "assistant", id: "a1", at: AT, text: "**이전** 응답" },
    { type: "tool_call", id: "c1", at: AT, toolUseId: "t1", name: "Bash", input: { command: "npm test" } },
    { type: "tool_call", id: "c2", at: AT, toolUseId: "t2", name: "Read", input: { file_path: "x" }, agentId: "a9" },
  ];

  it("기록 항목을 지금 화면 줄(사용자·응답 마크다운·도구 요약)로 그려 history 항목으로 넣는다", () => {
    const state = reduceAll([{ type: "history", entries }]);

    expect(state.done).toEqual([{ kind: "history", id: 0, text: historyLines(entries).join("\n") }]);
    const plainText = stripVTControlCharacters(state.done[0]?.kind === "history" ? state.done[0].text : "");
    expect(plainText).toBe("> 이전 입력\n\n이전 응답\n\n⏺ Bash(npm test)");
    expect(state.nextId).toBe(1);
    expect(HISTORY_HEADER).toContain("이전 대화");
  });

  it("보일 항목이 없으면 history 항목을 넣지 않는다", () => {
    const state = reduceAll([{ type: "history", entries: [{ type: "title", title: "제목" }] }]);
    expect(state.done).toEqual([]);
  });
});

describe("서브에이전트", () => {
  const agentStart: HarnessEvent = { type: "agent_start", agentId: "a1", description: "코드 찾기", agentType: "Explore" };

  it("agent_start는 묶음 줄을 넣는다", () => {
    const state = reduceAll([agentStart]);
    expect(state.done).toEqual([{ kind: "agent", id: 0, depth: 0, agentType: "Explore", description: "코드 찾기" }]);
  });

  it("agentId 있는 tool_start는 메인 도구 줄이 아니라 그 묶음 아래 들여쓴 줄(묶음 설명 붙임)로 넣고 실행 중 표시를 두지 않는다", () => {
    const state = reduceAll([agentStart, { ...toolStart, toolUseId: "t9", agentId: "a1" }]);
    expect(state.done[1]).toEqual({ kind: "agentTool", id: 1, depth: 1, label: "코드 찾기", name: "Read", summary: "a.ts" });
    expect(state.done.some((item) => item.kind === "tool")).toBe(false);
    expect(state.running).toEqual([]);
  });

  it("묶음 설명은 앞 20자만 붙인다", () => {
    const long = "가".repeat(25);
    const state = reduceAll([
      { ...agentStart, description: long },
      { ...toolStart, toolUseId: "t9", agentId: "a1" },
    ]);
    expect(state.done[1]).toMatchObject({ label: `${"가".repeat(20)}…` });
  });

  it("parentAgentId가 있으면 부모 묶음 아래로 한 단계 더 들여쓴다", () => {
    const state = reduceAll([
      agentStart,
      { type: "agent_start", agentId: "a2", description: "더 찾기", agentType: "Explore", parentAgentId: "a1" },
      { ...toolStart, toolUseId: "t9", agentId: "a2" },
    ]);
    expect(state.done[1]).toMatchObject({ kind: "agent", depth: 1, description: "더 찾기" });
    expect(state.done[2]).toMatchObject({ kind: "agentTool", depth: 2, label: "더 찾기" });
  });

  it("서브에이전트 도구 오류와 서브에이전트 실패는 그 묶음 아래 오류 줄로 넣는다", () => {
    const state = reduceAll([
      agentStart,
      { type: "tool_end", toolUseId: "t9", isError: true, summary: "권한 없음", agentId: "a1" },
      { type: "agent_end", agentId: "a1", isError: true },
    ]);
    expect(state.done.slice(1)).toEqual([
      { kind: "agentError", id: 1, depth: 1, label: "코드 찾기", text: "권한 없음" },
      { kind: "agentError", id: 2, depth: 1, label: "코드 찾기", text: AGENT_FAILED_TEXT },
    ]);
  });

  it("서브에이전트의 글·성공한 도구 끝·성공한 끝은 진행 중인 메인 응답을 건드리지 않는다", () => {
    const before = reduceAll([{ type: "text_delta", text: "메인" }, agentStart, { type: "text_delta", text: "중간" }]);
    const state = reduceAll(
      [
        { type: "text_delta", text: "서브 글\n", agentId: "a1" },
        { type: "tool_end", toolUseId: "t9", isError: false, summary: "ok", agentId: "a1" },
        { type: "agent_end", agentId: "a1", isError: false },
      ],
      before,
    );
    expect(state).toEqual(before);
  });
});

describe("todo_update", () => {
  it("할 일 목록을 한 줄 요약 notice로 넣는다", () => {
    const state = reduceAll([
      {
        type: "todo_update",
        items: [
          { text: "a", status: "done" },
          { text: "b", status: "in_progress" },
          { text: "c", status: "pending" },
        ],
      },
    ]);
    expect(state.done).toEqual([{ kind: "notice", id: 0, tone: "dim", text: "할 일 3개 중 1개 완료" }]);
  });
});

describe("턴 진행 표시", () => {
  const usage = (input: number, output: number): HarnessEvent => ({ type: "token_usage", input, cacheRead: 0, cacheWrite: 0, output });

  it("startTurn은 시작 시각을 정하고 토큰을 0으로 둔다", () => {
    const state = startTurn(initialTranscript, 1_000);

    expect(state.turn).toEqual({ startedAt: 1_000, inputTokens: 0, outputTokens: 0 });
  });

  it("이미 진행 중인 턴이면 다시 시작하지 않는다", () => {
    const state = startTurn(startTurn(initialTranscript, 1_000), 5_000);

    expect(state.turn?.startedAt).toBe(1_000);
  });

  it("token_usage는 턴의 토큰을 바꾸고, 진행 중인 응답 줄을 확정하지 않는다", () => {
    const state = reduceAll([{ type: "text_delta", text: "쓰는 중" }, usage(1200, 3)], startTurn(initialTranscript, 0));

    expect(state.turn).toMatchObject({ inputTokens: 1200, outputTokens: 3 });
    expect(state.streaming?.pending).toBe("쓰는 중");
    expect(state.done).toEqual([]);
  });

  it("보낸 토큰은 입력·캐시 읽기·캐시 쓰기를 더한 값이다", () => {
    const state = reduceTranscript(startTurn(initialTranscript, 0), {
      type: "token_usage",
      input: 1000,
      cacheRead: 150,
      cacheWrite: 50,
      output: 7,
    });
    expect(state.turn).toMatchObject({ inputTokens: 1200, outputTokens: 7 });
  });

  it("턴이 없으면 token_usage는 무시한다", () => {
    expect(reduceAll([usage(1, 1)]).turn).toBeUndefined();
  });

  it("turn_result·error·session_closed는 턴을 끝낸다", () => {
    const events: HarnessEvent[] = [
      turnResult({ costUsd: 0, totalCostUsd: 0, isError: false }),
      { type: "error", message: "끊김" },
      { type: "session_closed", sessionId: "s", totalCostUsd: 0, resumable: true },
    ];
    for (const event of events) {
      expect(reduceTranscript(startTurn(initialTranscript, 0), event).turn).toBeUndefined();
    }
  });
});

describe("compact", () => {
  it("compact_start는 진행 중인 턴을 압축 중으로 표시한다", () => {
    const state = reduceTranscript(startTurn(initialTranscript, 0), { type: "compact_start" });
    expect(state.turn?.compacting).toBe(true);
  });

  it("턴이 없으면 compact_start는 턴을 만들지 않는다", () => {
    expect(reduceTranscript(initialTranscript, { type: "compact_start" }).turn).toBeUndefined();
  });

  it("compact_done은 압축 중 표시를 끄고 결과 줄을 남긴다", () => {
    const state = reduceAll(
      [{ type: "compact_start" }, { type: "compact_done", trigger: "manual", preTokens: 152_300, postTokens: 18_100 }],
      startTurn(initialTranscript, 0),
    );
    expect(state.turn?.compacting).toBe(false);
    expect(state.done).toEqual([
      { kind: "notice", id: 0, tone: "info", text: "대화를 압축했습니다 (수동 · 152k → 18.1k 토큰)" },
    ]);
  });

  it("compact_failed는 압축 중 표시를 끄고 오류 줄을 남긴다", () => {
    const state = reduceAll(
      [{ type: "compact_start" }, { type: "compact_failed", message: "too few messages" }],
      startTurn(initialTranscript, 0),
    );
    expect(state.turn?.compacting).toBe(false);
    expect(state.done).toEqual([{ kind: "notice", id: 0, tone: "error", text: "대화 압축 실패: too few messages" }]);
  });
});
