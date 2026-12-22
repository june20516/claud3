import { describe, expect, it } from "vitest";
import { TOOL_RESULT_MAX_CHARS } from "../src/harness/record/types.js";
import type { RecordEntry } from "../src/harness/record/types.js";
import type { HarnessEvent } from "../src/harness/events.js";
import {
  type ChatAction,
  type ChatItem,
  type ChatState,
  carryCardTitle,
  groupLabel,
  initialChatState,
  reduceChat,
  type ToolView,
} from "../src/gui/renderer/chat/state.js";

function run(actions: (ChatAction | HarnessEvent)[], start: ChatState = initialChatState()): ChatState {
  return actions.reduce<ChatState>((state, action) => {
    const isAction =
      ["event", "print", "questionCancelled", "userSent", "sendFailed", "reset", "handoffDone", "greetingFailed"].includes(action.type) || (action.type === "notice" && "level" in action);
    const wrapped: ChatAction = isAction ? (action as ChatAction) : { type: "event", event: action as HarnessEvent };
    return reduceChat(state, wrapped, 1000);
  }, start);
}

const text = (t: string): HarnessEvent => ({ type: "text_delta", text: t });
const think = (t: string): HarnessEvent => ({ type: "thinking_delta", text: t });
const toolStart = (id: string, name: string, input: Record<string, unknown> = {}): HarnessEvent => ({
  type: "tool_start", toolUseId: id, name, summary: `${name} 요약`, input,
});
const toolEnd = (id: string, extra: Partial<Extract<HarnessEvent, { type: "tool_end" }>> = {}): HarnessEvent => ({
  type: "tool_end", toolUseId: id, isError: false, summary: "끝", ...extra,
});
const turnResult = (isError = false): HarnessEvent => ({
  type: "turn_result", usage: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 }, model: "m", costUsd: 0, totalCostUsd: 0, isError,
  ...(isError ? { errorMessage: "실패" } : {}),
});

function personaOf(state: ChatState) {
  const item = state.items.find((i) => i.kind === "persona");
  if (item?.kind !== "persona") throw new Error("persona 없음");
  return item;
}

describe("reduceChat", () => {
  it("reset은 초기 상태로 되돌린다", () => {
    const state = run([text("옛 글"), { type: "notice", text: "알림", level: "info" }, { type: "reset" }]);
    expect(state).toEqual(initialChatState());
  });

  it("생각 → 글 순서에서 monologue가 done이 된다", () => {
    const state = run([think("음"), think("..."), text("답")]);
    expect(personaOf(state).blocks).toEqual([
      { kind: "monologue", text: "음...", done: true },
      { kind: "text", text: "답" },
    ]);
  });

  it("생각·글·도구·생각이 섞인 턴의 블록 배열", () => {
    const state = run([think("a"), text("b"), toolStart("t1", "Read"), toolEnd("t1"), think("c")]);
    expect(personaOf(state).blocks).toEqual([
      { kind: "monologue", text: "a", done: true },
      { kind: "text", text: "b" },
      {
        kind: "tools",
        tools: [{ toolUseId: "t1", name: "Read", summary: "Read 요약", input: {}, status: "ok", result: "끝" }],
      },
      { kind: "monologue", text: "c", done: false },
    ]);
  });

  it("Read 3개 연속은 한 묶음이고 groupLabel이 나온다", () => {
    const state = run([toolStart("1", "Read"), toolStart("2", "Read"), toolStart("3", "Read")]);
    const blocks = personaOf(state).blocks;
    expect(blocks).toHaveLength(1);
    const block = blocks[0];
    if (block?.kind !== "tools") throw new Error();
    expect(groupLabel(block.tools)).toBe("파일 3개 읽음");
  });

  it("읽기·검색이 섞이면 둘을 함께 센다", () => {
    const tools = ["Read", "Grep"].map((name, i): ToolView => ({
      toolUseId: String(i), name, summary: "", input: {}, status: "ok",
    }));
    expect(groupLabel(tools)).toBe("파일 1개 읽음, 검색 1번");
    const two = ["Read", "Read", "Grep"].map((name, i): ToolView => ({
      toolUseId: String(i), name, summary: "", input: {}, status: "ok",
    }));
    expect(groupLabel(two)).toBe("파일 2개 읽음, 검색 1번");
  });

  it("편집이 하나면 라벨이 없다", () => {
    const edit: ToolView = { toolUseId: "e", name: "Edit", summary: "", input: {}, status: "ok" };
    expect(groupLabel([edit])).toBeUndefined();
    const read: ToolView = { toolUseId: "r", name: "Read", summary: "", input: {}, status: "ok" };
    expect(groupLabel([read, edit])).toBeUndefined();
  });

  it("결과는 TOOL_RESULT_MAX_CHARS자로 자른다", () => {
    const state = run([toolStart("1", "Bash"), toolEnd("1", { resultText: "x".repeat(5000) })]);
    const block = personaOf(state).blocks[0];
    if (block?.kind !== "tools") throw new Error();
    expect(block.tools[0]?.result).toHaveLength(TOOL_RESULT_MAX_CHARS);
  });

  it("tool_end isError는 error 상태", () => {
    const state = run([toolStart("1", "Bash"), toolEnd("1", { isError: true })]);
    const block = personaOf(state).blocks[0];
    if (block?.kind !== "tools") throw new Error();
    expect(block.tools[0]?.status).toBe("error");
  });

  it("서브에이전트의 글·생각·도구는 무시하고 agent_start depth를 계산한다", () => {
    const state = run([
      { type: "agent_start", agentId: "a", description: "조사", agentType: "x" },
      { type: "agent_start", agentId: "b", description: "하위", agentType: "x", parentAgentId: "a" },
      { type: "text_delta", text: "무시", agentId: "a" },
      { type: "thinking_delta", text: "무시", agentId: "a" },
      { type: "tool_start", toolUseId: "z", name: "Read", summary: "", input: {}, agentId: "a" },
      { type: "agent_end", agentId: "b", isError: true },
      { type: "agent_end", agentId: "a", isError: false },
    ]);
    expect(state.items).toEqual([
      { kind: "subagent", agentId: "a", description: "조사", depth: 0, status: "done" },
      { kind: "subagent", agentId: "b", description: "하위", depth: 1, status: "failed" },
    ]);
  });

  it("isError turn_result는 마지막 보낸 글을 retryText로 가진 warning", () => {
    const state = run([{ type: "userSent", text: "해줘" }, text("중"), turnResult(true)]);
    const warning = state.items.find((i) => i.kind === "warning");
    expect(warning).toMatchObject({ kind: "warning", text: "실패", retryText: "해줘" });
    expect(state.progress).toBeUndefined();
    expect(personaOf(state).streaming).toBe(false);
  });

  it("error와 compact_failed도 warning(retryText 없음)", () => {
    const state = run([{ type: "error", message: "e" }, { type: "compact_failed", message: "c" }]);
    expect(state.items).toMatchObject([
      { kind: "warning", text: "e" },
      { kind: "warning", text: "c" },
    ]);
    expect(state.items.every((i) => i.kind !== "warning" || i.retryText === undefined)).toBe(true);
  });

  it("compact_done은 compact 항목, compact_start는 progress.compacting", () => {
    const started = run([{ type: "compact_start" }]);
    expect(started.progress?.compacting).toBe(true);
    const state = run([{ type: "compact_done", trigger: "auto", preTokens: 100, postTokens: 20 }], started);
    expect(state.items).toEqual([{ kind: "compact", preTokens: 100, postTokens: 20 }]);
    expect(state.progress?.compacting).toBe(false);
  });

  it("history는 서브에이전트 항목을 빼고 끝에 historyDivider를 둔다", () => {
    const base = { id: "x", at: "t" };
    const entries = [
      { ...base, type: "user", text: "안녕", source: "human" },
      { ...base, type: "assistant", text: "응", agentId: "a" },
      { ...base, type: "assistant", text: "반가워" },
      { ...base, type: "tool_call", toolUseId: "t", name: "Read", input: { file_path: "/a" } },
      { ...base, type: "tool_result", toolUseId: "t", isError: false, text: "내용" },
    ] as unknown as RecordEntry[];
    const state = run([{ type: "history", entries }]);
    expect(state.items.map((i: ChatItem) => i.kind)).toEqual(["user", "persona", "historyDivider"]);
    const persona = personaOf(state);
    expect(persona.streaming).toBe(false);
    expect(persona.blocks[0]).toEqual({ kind: "text", text: "반가워" });
    const tools = persona.blocks[1];
    if (tools?.kind !== "tools") throw new Error();
    expect(tools.tools[0]).toMatchObject({ toolUseId: "t", name: "Read", status: "ok", result: "내용" });
  });

  it("history는 숨은 요약 턴의 응답을 뺀다", () => {
    const at = "2026-01-01T00:00:00.000Z";
    const entries: RecordEntry[] = [
      { type: "user", id: "s", at, text: "요약해줘", source: "injected", tag: "carrySummary" },
      { type: "assistant", id: "a", at, text: "요약" },
      { type: "user", id: "u", at, text: "안녕", source: "human" },
    ];
    const state = run([{ type: "history", entries }]);
    expect(state.items).toMatchObject([{ kind: "user", text: "안녕" }, { kind: "historyDivider" }]);
  });

  it("history는 마지막 100개 항목만 남긴다", () => {
    const entries = Array.from({ length: 150 }, (_, i) => ({
      id: String(i), at: "t", type: "user", text: `m${i}`, source: "human",
    })) as unknown as RecordEntry[];
    const state = run([{ type: "history", entries }]);
    expect(state.items).toHaveLength(101);
    expect(state.items[0]).toMatchObject({ kind: "user", text: "m50" });
  });

  it("todo_update는 완료 개수를 센다", () => {
    const state = run([
      { type: "todo_update", items: [
        { text: "a", status: "done" }, { text: "b", status: "pending" }, { text: "c", status: "in_progress" },
      ] },
    ]);
    expect(state.items).toEqual([{ kind: "todo", done: 1, total: 3 }]);
  });

  it("todo_update는 직전 todo 항목을 갱신한다", () => {
    const one: HarnessEvent = { type: "todo_update", items: [{ text: "a", status: "pending" }] };
    const two: HarnessEvent = { type: "todo_update", items: [{ text: "a", status: "done" }] };
    expect(run([one, text("x"), two]).items.filter((i) => i.kind === "todo")).toHaveLength(1);
  });

  it("token_usage는 progress.tokens, turn_result는 progress를 지운다", () => {
    const sent = run([{ type: "userSent", text: "hi" }]);
    expect(sent.progress).toEqual({ startedAt: 1000, tokens: 0, compacting: false });
    const used = run([{ type: "token_usage", input: 10, cacheRead: 5, cacheWrite: 1, output: 4 }], sent);
    expect(used.progress?.tokens).toBe(20);
    expect(run([turnResult()], used).progress).toBeUndefined();
  });

  it("사람 입력·injected 입력 이벤트는 그리지 않는다", () => {
    const state = run([
      { type: "input", entryId: "1", text: "a", source: "human" },
      { type: "input", entryId: "2", text: "b", source: "injected" },
    ]);
    expect(state.items).toEqual([]);
  });

  it("userSent·print·notice·questionCancelled·notice 이벤트와 session_start", () => {
    const state = run([
      { type: "userSent", text: "hi" },
      { type: "print", text: "출력" },
      { type: "notice", text: "알림", level: "warn" },
      { type: "questionCancelled" },
      { type: "notice", text: "훅 안내" },
      { type: "session_start", sessionId: "s", runner: "r", model: "m" },
    ]);
    expect(state.items).toMatchObject([
      { kind: "user", text: "hi" },
      { kind: "print", text: "출력" },
      { kind: "notice", text: "알림", level: "warn" },
      { kind: "questionCancelled" },
      { kind: "notice", text: "훅 안내", level: "info" },
    ]);
    expect(state.lastInput).toBe("hi");
    expect(state.sessionId).toBe("s");
    const ids = state.items.flatMap((i) => ("id" in i ? [i.id] : []));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("입력 상태를 바꾸지 않는다(불변)", () => {
    const before = run([text("a")]);
    const snapshot = JSON.stringify(before);
    reduceChat(before, { type: "event", event: text("b") }, 1);
    expect(JSON.stringify(before)).toBe(snapshot);
  });

  it("error는 턴을 끝낸다(진행 persona 닫기, progress 제거)", () => {
    const state = run([{ type: "userSent", text: "hi" }, text("중"), { type: "error", message: "끊김" }]);
    expect(state.progress).toBeUndefined();
    expect(personaOf(state).streaming).toBe(false);
    expect(state.items.at(-1)).toMatchObject({ kind: "warning", text: "끊김" });
  });

  it("compact_failed는 compacting을 되돌린다", () => {
    const state = run([{ type: "compact_start" }, { type: "compact_failed", message: "실패" }]);
    expect(state.progress?.compacting).toBe(false);
  });

  it("history는 슬래시 명령 기록·빈 글·공백 assistant를 건너뛴다", () => {
    const base = { id: "x", at: "t" };
    const entries = [
      { ...base, type: "user", text: "<command-name>/x</command-name>", source: "human" },
      { ...base, type: "user", text: "  안녕  ", source: "human" },
      { ...base, type: "assistant", text: "   " },
    ] as unknown as RecordEntry[];
    const state = run([{ type: "history", entries }]);
    expect(state.items).toMatchObject([{ kind: "user", text: "안녕" }, { kind: "historyDivider" }]);
  });

  it("errorMessage 없는 isError turn_result는 기본 문구", () => {
    const event = { ...turnResult(true) } as Extract<HarnessEvent, { type: "turn_result" }>;
    delete event.errorMessage;
    expect(run([event]).items[0]).toMatchObject({ kind: "warning", text: { key: "turnFailed" } });
  });

  it("session_closed는 progress를 지운다", () => {
    const state = run([
      { type: "userSent", text: "hi" },
      { type: "session_closed", sessionId: "s", totalCostUsd: 0, resumable: false },
    ]);
    expect(state.progress).toBeUndefined();
  });
});

describe("reduceChat: 이어받은 글·넘김·그림", () => {
  const carry = (extra: Partial<Extract<HarnessEvent, { type: "carry_over" }>["carryOver"]> = {}): HarnessEvent => ({
    type: "carry_over",
    carryOver: { kind: "handoff", fromSessionId: "s0", text: "글", ...extra },
  });
  const sessionStart: HarnessEvent = { type: "session_start", sessionId: "s1", runner: "r", model: "m" };
  const history = (entries: RecordEntry[]): HarnessEvent => ({ type: "history", entries });
  const inputEvent = (text: string, images?: string[]): HarnessEvent => ({
    type: "input", entryId: "e", text, source: "human", ...(images === undefined ? {} : { images }),
  });
  const user = (text: string, images?: string[]): RecordEntry => ({
    type: "user", id: "u1", at: "t", text, source: "human", ...(images === undefined ? {} : { images }),
  });

  function cardsOf(state: ChatState) {
    return state.items.filter((i): i is Extract<ChatItem, { kind: "carryCard" }> => i.kind === "carryCard");
  }
  function titleOf(state: ChatState): string {
    const [card] = cardsOf(state);
    if (card === undefined) throw new Error("카드 없음");
    return carryCardTitle(card);
  }
  const usersOf = (state: ChatState) => state.items.filter((i) => i.kind === "user");

  it("carry_over는 맨 앞에 카드를 붙인다", () => {
    const state = run([{ type: "userSent", text: "먼저" }, carry({ fromDisplayName: "민준" })]);
    expect(state.items[0]).toMatchObject({ kind: "carryCard", carry: "handoff", fromDisplayName: "민준", text: "글" });
    expect(state.items).toHaveLength(2);
  });

  it("인수인계 카드 제목은 받침에 맞는 조사를 붙인다", () => {
    expect(titleOf(run([carry({ fromDisplayName: "민준" })]))).toBe("민준이 남긴 글");
    expect(titleOf(run([carry({ fromDisplayName: "유리" })]))).toBe("유리가 남긴 글");
  });

  it("표시 이름이 없으면 인격 이름, 둘 다 없거나 요약이면 요약 제목", () => {
    expect(titleOf(run([carry({ fromPersona: "yuri" })]))).toBe("yuri가 남긴 글");
    expect(titleOf(run([carry()]))).toBe("이전 대화 요약");
    expect(titleOf(run([carry({ kind: "summary", fromDisplayName: "민준" })]))).toBe("이전 대화 요약");
  });

  it("새 세션 순서(reset → session_start → carry_over)에서 카드 하나가 남는다", () => {
    const state = run([carry({ text: "옛" }), { type: "reset" }, sessionStart, carry()]);
    expect(cardsOf(state).map((c) => c.text)).toEqual(["글"]);
  });

  it("다시 연 세션 순서(history → carry_over → session_start)에서 카드가 맨 앞에 남는다", () => {
    const state = run([history([user("안녕")]), carry(), sessionStart]);
    expect(state.items.map((i) => i.kind)).toEqual(["carryCard", "user", "historyDivider"]);
  });

  it("carry_over가 두 번 와도 카드는 하나이고 뒤의 것으로 바뀐다", () => {
    const state = run([carry(), carry({ text: "새 글" })]);
    expect(cardsOf(state).map((c) => c.text)).toEqual(["새 글"]);
  });

  it("history의 handoff_out은 구분선이 되고 표시 이름이 없으면 인격 이름을 쓴다", () => {
    const state = run([
      history([
        { type: "handoff_out", id: "h1", at: "t", toPersona: "minjun", toDisplayName: "민준" },
        { type: "handoff_out", id: "h2", at: "t", toPersona: "yuri" },
      ]),
    ]);
    expect(state.items).toMatchObject([
      { kind: "handoffDivider", toDisplayName: "민준" },
      { kind: "handoffDivider", toDisplayName: "yuri" },
      { kind: "historyDivider" },
    ]);
  });

  it("handoffDone은 끝에 구분선을 붙인다", () => {
    const state = run([{ type: "userSent", text: "넘겨" }, { type: "handoffDone", toDisplayName: "민준" }]);
    expect(state.items.at(-1)).toMatchObject({ kind: "handoffDivider", toDisplayName: "민준" });
  });

  it("userSent 뒤 그림이 든 input은 같은 항목에 그림을 붙인다", () => {
    const state = run([{ type: "userSent", text: "이거" }, inputEvent("이거\n\n/tmp/a.txt", ["/a/1.png"])]);
    expect(usersOf(state)).toMatchObject([{ text: "이거", images: ["/a/1.png"] }]);
  });

  it("그림만 보낸 입력도 항목 하나에 그림이 붙는다", () => {
    const state = run([{ type: "userSent", text: "" }, inputEvent("", ["/a/1.png"])]);
    expect(usersOf(state)).toMatchObject([{ text: "", images: ["/a/1.png"] }]);
  });

  it("맞는 userSent가 없는 그림 input은 user 항목을 새로 만든다", () => {
    const state = run([{ type: "userSent", text: "다른 말" }, inputEvent("", ["/a/1.png"])]);
    expect(usersOf(state)).toMatchObject([{ text: "다른 말" }, { text: "", images: ["/a/1.png"] }]);
    expect(usersOf(state)[0]).not.toHaveProperty("images");
  });

  it("history는 그림만 보낸 입력도 보이고 그림 경로를 싣는다", () => {
    const state = run([history([user("", ["/a/1.png"])])]);
    expect(usersOf(state)).toMatchObject([{ text: "", images: ["/a/1.png"] }]);
  });

  it("그림만 보낸 턴이 실패하면 빈 글을 다시 보내는 버튼을 두지 않는다", () => {
    const state = run([{ type: "userSent", text: "" }, turnResult(true)]);
    expect(state.items.at(-1)).toMatchObject({ kind: "warning" });
    expect(state.items.at(-1)).not.toHaveProperty("retryText");
  });

  it("같은 글 둘이 그림을 기다리면 보낸 순서대로 붙는다", () => {
    for (const text of ["이거", ""]) {
      const state = run([
        { type: "userSent", text, imageIds: ["a"] },
        { type: "userSent", text, imageIds: ["b"] },
        inputEvent(text, ["/a/1.png"]),
        inputEvent(text, ["/a/2.png"]),
      ]);
      expect(usersOf(state)).toMatchObject([{ images: ["/a/1.png"] }, { images: ["/a/2.png"] }]);
    }
  });

  it("그림 input은 그림 없이 보낸 같은 글이 아니라 그림을 기다리는 항목에 붙는다", () => {
    const state = run([
      { type: "userSent", text: "이거" },
      { type: "userSent", text: "이거", imageIds: ["a"] },
      { type: "userSent", text: "이거" },
      inputEvent("이거", ["/a/1.png"]),
    ]);
    expect(usersOf(state).map((item) => "images" in item)).toEqual([false, true, false]);
  });

  it("교체 뒤 다시 그린 말(표시 없음)에도 그림이 붙고 항목이 늘지 않는다", () => {
    const state = run([{ type: "userSent", text: "이거" }, inputEvent("이거", ["/a/1.png"])]);
    expect(usersOf(state)).toHaveLength(1);
  });

  it("그림이 있던 턴이 실패하면 같은 그림 id를 다시 보낼 수 있다", () => {
    const withText = run([{ type: "userSent", text: "해", imageIds: ["a"] }, turnResult(true)]);
    expect(withText.items.at(-1)).toMatchObject({ retryText: "해", retryImageIds: ["a"] });
    const imageOnly = run([{ type: "userSent", text: "", imageIds: ["a"] }, turnResult(true)]);
    expect(imageOnly.items.at(-1)).toMatchObject({ retryImageIds: ["a"] });
    expect(imageOnly.items.at(-1)).not.toHaveProperty("retryText");
    const after = run([{ type: "userSent", text: "", imageIds: ["a"] }, { type: "userSent", text: "글만" }, turnResult(true)]);
    expect(after.items.at(-1)).not.toHaveProperty("retryImageIds");
  });

  it("교체 뒤 다시 그린 말은 그림 경로를 함께 그리고, 뒤늦은 같은 input이 와도 항목이 늘지 않는다", () => {
    // main의 input은 대개 비우기(reset) 전에 와서 지워진다. 다시 그린 말에 그림이 실려 있어야 한다
    const resent = run([{ type: "userSent", text: "", images: ["/a/1.png"] }]);
    expect(usersOf(resent)).toMatchObject([{ text: "", images: ["/a/1.png"] }]);
    expect(usersOf(resent)[0]).not.toHaveProperty("awaitingImages");
    const late = run([inputEvent("", ["/a/1.png"])], resent);
    expect(usersOf(late)).toHaveLength(1);
  });

  it("보내기에 실패하면 그 항목은 그림을 기다리지 않아 다음 그림이 옛 항목에 붙지 않는다", () => {
    const state = run([
      { type: "userSent", text: "", imageIds: ["a"] },
      { type: "sendFailed" },
      { type: "userSent", text: "", imageIds: ["b"] },
      inputEvent("", ["/b.png"]),
    ]);
    const users = usersOf(state);
    expect(users).toHaveLength(2);
    expect(users[0]).not.toHaveProperty("awaitingImages");
    expect(users[0]).not.toHaveProperty("images");
    expect(users[1]).toMatchObject({ images: ["/b.png"] });
  });

  it("앱이 넣은 입력(인수인계 턴) 뒤 실패하면 사용자의 이전 말을 다시 보내지 않는다", () => {
    const state = run([
      { type: "userSent", text: "앞 말", imageIds: ["a"] },
      turnResult(false),
      { type: "input", entryId: "e9", text: "인수인계 지시", source: "injected" },
      turnResult(true),
    ]);
    expect(state.items.at(-1)).toMatchObject({ kind: "warning" });
    expect(state.items.at(-1)).not.toHaveProperty("retryText");
    expect(state.items.at(-1)).not.toHaveProperty("retryImageIds");
  });

  it("greetingFailed는 다시 시도 경고를 붙인다", () => {
    const state = run([{ type: "greetingFailed" }]);
    expect(state.items).toMatchObject([{ kind: "warning", text: { key: "greetingFailed" }, retryGreeting: true }]);
  });
});
