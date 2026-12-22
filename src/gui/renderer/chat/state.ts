/** 대화 상태 리듀서 (I/O·React 없음). main이 보낸 `HarnessEvent`를 대화 목록으로 바꾼다. */

import { subjectParticle, type CarryOver } from "../../../harness/carryOver.js";
import type { HarnessEvent } from "../../../harness/events.js";
import { summarizeToolInput } from "../../../harness/toolSummary.js";
import { getLanguage, t, type UiText } from "../messages.js";
import { userText, visibleEntries } from "../../../historyFilter.js";
import { TOOL_RESULT_MAX_CHARS } from "../../../harness/record/types.js";
import type { RecordEntry } from "../../../harness/record/types.js";

export interface ToolView {
  toolUseId: string;
  name: string;
  summary: string;
  input: Record<string, unknown>;
  status: "running" | "ok" | "error";
  result?: string;
}

export type PersonaBlock =
  | { kind: "text"; text: string }
  | { kind: "monologue"; text: string; done: boolean }
  | { kind: "tools"; tools: ToolView[] };

export type ChatItem =
  /** images: 저장된 그림 경로. awaitingImages: 그림과 함께 보냈고 main의 input이 아직 안 왔다 */
  | { kind: "user"; id: string; text: string; images?: string[]; awaitingImages?: true }
  | { kind: "persona"; id: string; blocks: PersonaBlock[]; streaming: boolean }
  | { kind: "subagent"; agentId: string; description: string; depth: number; status: "running" | "done" | "failed" }
  | { kind: "todo"; done: number; total: number }
  | { kind: "compact"; preTokens: number; postTokens?: number }
  /** retryText·retryImageIds: 다시 보낼 것. retryGreeting: 첫 인사를 다시 청하는 버튼을 둔다 */
  | { kind: "warning"; id: string; text: UiText; retryText?: string; retryImageIds?: string[]; retryGreeting?: true }
  | { kind: "print"; id: string; text: string }
  | { kind: "notice"; id: string; text: UiText; level: "info" | "warn" }
  | { kind: "questionCancelled"; id: string }
  | { kind: "historyDivider" }
  /** 이전 세션에서 이어받은 글. 대화 목록 맨 앞에 하나만 둔다 */
  | { kind: "carryCard"; id: string; carry: CarryOver["kind"]; fromDisplayName?: string; text: string }
  | { kind: "handoffDivider"; id: string; toDisplayName: string };

export interface ChatState {
  items: ChatItem[];
  progress?: { startedAt: number; tokens: number; compacting: boolean };
  lastInput?: string;
  lastImageIds?: string[];
  sessionId?: string;
  /** 항목 id를 순수하게 만들기 위한 카운터 */
  seq: number;
}

export type ChatAction =
  | { type: "event"; event: HarnessEvent }
  | { type: "print"; text: string }
  | { type: "notice"; text: UiText; level: "info" | "warn" }
  | { type: "questionCancelled" }
  /** imageIds: 그림과 함께 보냈다(경로는 main의 input이 알려 준다). images: 이미 아는 그림 경로(교체 뒤 다시 그린 말) */
  | { type: "userSent"; text: string; imageIds?: string[]; images?: string[] }
  /** 마지막 보내기가 main에 닿지 않았다: 그 말은 그림 경로를 받지 못한다 */
  | { type: "sendFailed" }
  /** 다른 인격에게 넘겼다(main의 carry:handoffDone) */
  | { type: "handoffDone"; toDisplayName: string }
  /** 새 인격의 첫 마디를 받지 못했다(main의 greeting:failed) */
  | { type: "greetingFailed" }
  /** 빈 새 대화(main의 conversation:reset) */
  | { type: "reset" };

/** 이전 대화로 보여 줄 최대 항목 수 */
const HISTORY_ITEM_LIMIT = 100;

export function initialChatState(): ChatState {
  return { items: [], seq: 0 };
}

const READ_TOOLS = new Set(["Read"]);
const SEARCH_TOOLS = new Set(["Grep", "Glob"]);

/** 읽기·검색 도구만 2개 이상 묶였을 때의 한 줄 요약. 그 밖에는 undefined */
export function groupLabel(tools: ToolView[]): string | undefined {
  if (tools.length < 2) return undefined;
  const reads = tools.filter((tool) => READ_TOOLS.has(tool.name)).length;
  const searches = tools.filter((tool) => SEARCH_TOOLS.has(tool.name)).length;
  if (reads + searches !== tools.length) return undefined;
  const parts = [];
  if (reads > 0) parts.push(t("groupRead", { count: reads }));
  if (searches > 0) parts.push(t("groupSearch", { count: searches }));
  return parts.join(", ");
}

/** 이어받은 글 카드의 제목. 인수인계이고 넘긴 쪽 이름을 알 때만 이름을 쓴다 */
export function carryCardTitle(item: Extract<ChatItem, { kind: "carryCard" }>): string {
  const name = item.fromDisplayName;
  if (item.carry !== "handoff" || name === undefined) return t("carrySummaryTitle");
  // 조사는 한국어 문구에만 붙는다
  const particle = getLanguage() === "ko" ? subjectParticle(name) : "";
  return t("carryHandoffTitle", { name, particle });
}

function nextId(state: ChatState): [string, ChatState] {
  return [`c${state.seq}`, { ...state, seq: state.seq + 1 }];
}

function pushItem(state: ChatState, make: (id: string) => ChatItem): ChatState {
  const [id, next] = nextId(state);
  return { ...next, items: [...next.items, make(id)] };
}

function replaceLast(items: ChatItem[], item: ChatItem): ChatItem[] {
  return [...items.slice(0, -1), item];
}

function finishMonologue(blocks: PersonaBlock[]): PersonaBlock[] {
  const last = blocks.at(-1);
  return last?.kind === "monologue" && !last.done ? [...blocks.slice(0, -1), { ...last, done: true }] : blocks;
}

/** 진행 중인 persona 항목의 블록을 바꾼다. 마지막 항목이 진행 중 persona가 아니면 새로 만든다 */
function updatePersona(state: ChatState, change: (blocks: PersonaBlock[]) => PersonaBlock[]): ChatState {
  const last = state.items.at(-1);
  if (last?.kind === "persona" && last.streaming) {
    return { ...state, items: replaceLast(state.items, { ...last, blocks: change(last.blocks) }) };
  }
  return pushItem(state, (id) => ({ kind: "persona", id, blocks: change([]), streaming: true }));
}

function appendText(state: ChatState, text: string): ChatState {
  return updatePersona(state, (blocks) => {
    const closed = finishMonologue(blocks);
    const last = closed.at(-1);
    return last?.kind === "text"
      ? [...closed.slice(0, -1), { kind: "text", text: last.text + text }]
      : [...closed, { kind: "text", text }];
  });
}

function appendThinking(state: ChatState, text: string): ChatState {
  return updatePersona(state, (blocks) => {
    const last = blocks.at(-1);
    return last?.kind === "monologue" && !last.done
      ? [...blocks.slice(0, -1), { ...last, text: last.text + text }]
      : [...blocks, { kind: "monologue", text, done: false }];
  });
}

function appendTool(state: ChatState, tool: ToolView): ChatState {
  return updatePersona(state, (blocks) => {
    const closed = finishMonologue(blocks);
    const last = closed.at(-1);
    return last?.kind === "tools"
      ? [...closed.slice(0, -1), { kind: "tools", tools: [...last.tools, tool] }]
      : [...closed, { kind: "tools", tools: [tool] }];
  });
}

function updateTool(state: ChatState, toolUseId: string, change: (tool: ToolView) => ToolView): ChatState {
  const items = state.items.map((item): ChatItem => {
    if (item.kind !== "persona") return item;
    const blocks = item.blocks.map((block): PersonaBlock => {
      if (block.kind !== "tools" || !block.tools.some((tool) => tool.toolUseId === toolUseId)) return block;
      return { ...block, tools: block.tools.map((tool) => (tool.toolUseId === toolUseId ? change(tool) : tool)) };
    });
    return { ...item, blocks };
  });
  return { ...state, items };
}

/** 진행 중 persona 항목을 닫는다(혼잣말도 끝 처리) */
function closeStreaming(state: ChatState): ChatState {
  const items = state.items.map((item): ChatItem =>
    item.kind === "persona" && item.streaming
      ? { ...item, blocks: finishMonologue(item.blocks), streaming: false }
      : item,
  );
  return { ...state, items };
}

function withoutProgress(state: ChatState): ChatState {
  const { progress: _progress, ...rest } = state;
  return rest;
}

function setSubagentStatus(state: ChatState, agentId: string, status: "done" | "failed"): ChatState {
  const items = state.items.map((item): ChatItem =>
    item.kind === "subagent" && item.agentId === agentId ? { ...item, status } : item,
  );
  return { ...state, items };
}

function addWarning(state: ChatState, text: UiText, retry: { retryText?: string; retryImageIds?: string[] } = {}): ChatState {
  return pushItem(state, (id) => ({ kind: "warning", id, text, ...retry }));
}

/** 마지막으로 보낸 것 중 다시 보낼 수 있는 것. 그림만 보냈으면 글은 두지 않는다 */
function lastSent({ lastInput, lastImageIds }: ChatState): { retryText?: string; retryImageIds?: string[] } {
  return {
    ...(lastInput === undefined || lastInput === "" ? {} : { retryText: lastInput }),
    ...(lastImageIds === undefined ? {} : { retryImageIds: lastImageIds }),
  };
}

function setTodo(state: ChatState, done: number, total: number): ChatState {
  // 직전 사용자 입력 뒤에 이미 todo가 있으면 그 항목을 갱신한다
  const lastUser = state.items.findLastIndex((item) => item.kind === "user");
  const existing = state.items.findLastIndex((item) => item.kind === "todo");
  if (existing > lastUser) {
    return { ...state, items: state.items.map((item, index) => (index === existing ? { kind: "todo", done, total } : item)) };
  }
  return { ...state, items: [...state.items, { kind: "todo", done, total }] };
}

/** 다시 연 세션은 history 뒤에, 새 세션은 session_start 뒤에 온다. 어느 쪽이든 맨 앞에 둔다 */
function setCarryCard(state: ChatState, carryOver: CarryOver): ChatState {
  const [id, next] = nextId(state);
  const fromDisplayName = carryOver.fromDisplayName ?? carryOver.fromPersona;
  const card: ChatItem = {
    kind: "carryCard",
    id,
    carry: carryOver.kind,
    text: carryOver.text,
    ...(fromDisplayName === undefined ? {} : { fromDisplayName }),
  };
  return { ...next, items: [card, ...next.items.filter((item) => item.kind !== "carryCard")] };
}

function addHandoffDivider(state: ChatState, toDisplayName: string): ChatState {
  return pushItem(state, (id) => ({ kind: "handoffDivider", id, toDisplayName }));
}

/**
 * 그림 경로는 main이 낸 input에만 있으므로, userSent가 먼저 그려 둔 항목에 붙인다.
 * 같은 글·같은 그림을 이미 보이는 항목(교체 뒤 다시 그린 말)이 있으면 아무것도 하지 않는다.
 * 그림을 기다리는 항목 중 가장 오래된 것이 먼저다. 표시가 없는 항목(교체 뒤 다시 그린 말)은 마지막 것을 쓴다.
 * main은 글 끝에 첨부 파일 경로를 덧붙일 수 있다. 맞는 항목이 없으면 새로 만든다.
 */
function attachImages(state: ChatState, text: string, images: string[]): ChatState {
  const matches = (item: ChatItem): item is Extract<ChatItem, { kind: "user" }> =>
    item.kind === "user" && item.images === undefined && (text === item.text || text.startsWith(`${item.text}\n\n`));
  const awaiting = state.items.findIndex((item) => matches(item) && item.awaitingImages === true);
  // 교체 뒤 다시 그린 말이 이미 같은 그림을 들고 있으면 늦게 온 input은 새 항목이 아니다
  const alreadyShown = state.items.some(
    (item) =>
      item.kind === "user" &&
      item.images !== undefined &&
      item.images.join("\n") === images.join("\n") &&
      (text === item.text || text.startsWith(`${item.text}\n\n`)),
  );
  if (awaiting === -1 && alreadyShown) return state;
  const index = awaiting !== -1 ? awaiting : state.items.findLastIndex(matches);
  if (index === -1) {
    return pushItem(state, (id) => ({ kind: "user", id, text: text.trim(), images }));
  }
  return {
    ...state,
    items: state.items.map((item, at): ChatItem => {
      if (at !== index || item.kind !== "user") return item;
      const { awaitingImages: _awaiting, ...rest } = item;
      return { ...rest, images };
    }),
  };
}

/** 그림을 기다리는 가장 최근 항목의 표시를 지운다(input이 오지 않을 말이 다음 그림을 가로채지 않게) */
function stopAwaitingImages(state: ChatState): ChatState {
  const index = state.items.findLastIndex((item) => item.kind === "user" && item.awaitingImages === true);
  if (index === -1) return state;
  return {
    ...state,
    items: state.items.map((item, at): ChatItem => {
      if (at !== index || item.kind !== "user") return item;
      const { awaitingImages: _awaiting, ...rest } = item;
      return rest;
    }),
  };
}

function withTruncated(text: string): string {
  return Array.from(text).slice(0, TOOL_RESULT_MAX_CHARS).join("");
}

/**
 * 기록 항목을 대화 항목으로 바꾼다(최대 100개, 끝에 구분선).
 * 전제: items를 통째로 대체하므로 세션 시작·교체 직후에만 온다(대화 호스트가 ready·replace 때 보냄).
 */
function historyItems(state: ChatState, entries: readonly RecordEntry[]): ChatState {
  let current = state;
  let persona: Extract<ChatItem, { kind: "persona" }> | undefined;
  const items: ChatItem[] = [];
  const openPersona = (): Extract<ChatItem, { kind: "persona" }> => {
    if (persona === undefined) {
      const [id, next] = nextId(current);
      current = next;
      persona = { kind: "persona", id, blocks: [], streaming: false };
      items.push(persona);
    }
    return persona;
  };
  for (const entry of visibleEntries(entries)) {
    if (entry.type === "user") {
      const images = entry.images !== undefined && entry.images.length > 0 ? entry.images : undefined;
      // 그림만 보낸 입력은 글이 비어도 보인다
      const text = userText(entry.text) ?? (images !== undefined && entry.text.trim() === "" ? "" : undefined);
      if (text === undefined) continue;
      persona = undefined;
      const [id, next] = nextId(current);
      current = next;
      items.push({ kind: "user", id, text, ...(images === undefined ? {} : { images }) });
    } else if (entry.type === "handoff_out") {
      persona = undefined;
      const [id, next] = nextId(current);
      current = next;
      items.push({ kind: "handoffDivider", id, toDisplayName: entry.toDisplayName ?? entry.toPersona });
    } else if (entry.type === "assistant") {
      if (entry.text.trim() === "") continue;
      const target = openPersona();
      const last = target.blocks.at(-1);
      target.blocks =
        last?.kind === "text"
          ? [...target.blocks.slice(0, -1), { kind: "text", text: `${last.text}\n\n${entry.text}` }]
          : [...target.blocks, { kind: "text", text: entry.text }];
    } else if (entry.type === "tool_call") {
      const target = openPersona();
      const input = typeof entry.input === "object" && entry.input !== null ? (entry.input as Record<string, unknown>) : {};
      const tool: ToolView = { toolUseId: entry.toolUseId, name: entry.name, summary: summarizeToolInput(entry.name, input), input, status: "ok" };
      const last = target.blocks.at(-1);
      target.blocks =
        last?.kind === "tools"
          ? [...target.blocks.slice(0, -1), { kind: "tools", tools: [...last.tools, tool] }]
          : [...target.blocks, { kind: "tools", tools: [tool] }];
    }
  }
  // 도구 결과는 보이는 기록 항목이 아니므로 따로 맞춘다
  for (const entry of entries) {
    if (entry.type !== "tool_result" || entry.agentId !== undefined) continue;
    for (const item of items) {
      if (item.kind !== "persona") continue;
      item.blocks = item.blocks.map((block): PersonaBlock =>
        block.kind === "tools"
          ? {
              ...block,
              tools: block.tools.map((tool) =>
                tool.toolUseId === entry.toolUseId
                  ? { ...tool, status: entry.isError ? "error" : "ok", result: withTruncated(entry.text) }
                  : tool,
              ),
            }
          : block,
      );
    }
  }
  const visible = items.slice(-HISTORY_ITEM_LIMIT);
  return { ...current, items: [...visible, { kind: "historyDivider" }] };
}

function reduceEvent(state: ChatState, event: HarnessEvent, now: number): ChatState {
  switch (event.type) {
    case "session_start":
      return { ...state, sessionId: event.sessionId };
    case "text_delta":
      return event.agentId === undefined ? appendText(state, event.text) : state;
    case "thinking_delta":
      return event.agentId === undefined ? appendThinking(state, event.text) : state;
    case "tool_start":
      if (event.agentId !== undefined) return state;
      return appendTool(state, {
        toolUseId: event.toolUseId, name: event.name, summary: event.summary, input: event.input, status: "running",
      });
    case "tool_end":
      if (event.agentId !== undefined) return state;
      return updateTool(state, event.toolUseId, (tool) => ({
        ...tool,
        status: event.isError ? "error" : "ok",
        result: withTruncated(event.resultText ?? event.summary),
      }));
    case "agent_start": {
      const parent = state.items.find((item) => item.kind === "subagent" && item.agentId === event.parentAgentId);
      const depth = parent?.kind === "subagent" ? parent.depth + 1 : 0;
      return {
        ...state,
        items: [
          ...state.items,
          { kind: "subagent", agentId: event.agentId, description: event.description, depth, status: "running" },
        ],
      };
    }
    case "agent_end":
      return setSubagentStatus(state, event.agentId, event.isError ? "failed" : "done");
    case "token_usage":
      return state.progress === undefined
        ? state
        : {
            ...state,
            progress: { ...state.progress, tokens: event.input + event.cacheRead + event.cacheWrite + event.output },
          };
    case "compact_start":
      return {
        ...state,
        progress: { startedAt: state.progress?.startedAt ?? now, tokens: state.progress?.tokens ?? 0, compacting: true },
      };
    case "compact_done": {
      const progress = state.progress === undefined ? undefined : { ...state.progress, compacting: false };
      const item: ChatItem = {
        kind: "compact",
        preTokens: event.preTokens,
        ...(event.postTokens === undefined ? {} : { postTokens: event.postTokens }),
      };
      return { ...state, items: [...state.items, item], ...(progress === undefined ? {} : { progress }) };
    }
    case "compact_failed": {
      const progress = state.progress === undefined ? undefined : { ...state.progress, compacting: false };
      const next = addWarning(state, event.message);
      return progress === undefined ? next : { ...next, progress };
    }
    case "error":
      // 오류는 턴을 끝낸다(터미널 화면과 같다)
      return addWarning(withoutProgress(closeStreaming(state)), event.message);
    case "notice":
      return pushItem(state, (id) => ({ kind: "notice", id, text: event.text, level: "info" }));
    case "todo_update": {
      const done = event.items.filter((item) => item.status === "done").length;
      return setTodo(state, done, event.items.length);
    }
    case "turn_result": {
      const rest = withoutProgress(closeStreaming(state));
      return event.isError ? addWarning(rest, event.errorMessage ?? { key: "turnFailed" }, lastSent(state)) : rest;
    }
    case "history":
      return historyItems(state, event.entries);
    case "session_closed":
      return withoutProgress(closeStreaming(state));
    case "input": {
      if (event.source === "injected") {
        // 앱이 넣은 턴(인수인계 등)이 실패하면 사용자의 이전 말을 다시 보내면 안 된다
        const { lastInput: _input, lastImageIds: _images, ...rest } = state;
        return rest;
      }
      // 그림 없는 입력은 userSent가 이미 그렸다
      return event.images !== undefined ? attachImages(state, event.text, event.images) : state;
    }
    case "carry_over":
      return setCarryCard(state, event.carryOver);
    case "permission_mode":
      return state;
  }
}

export function reduceChat(state: ChatState, action: ChatAction, now: number): ChatState {
  switch (action.type) {
    case "event":
      return reduceEvent(state, action.event, now);
    case "print":
      return pushItem(state, (id) => ({ kind: "print", id, text: action.text }));
    case "notice":
      return pushItem(state, (id) => ({ kind: "notice", id, text: action.text, level: action.level }));
    case "questionCancelled":
      return pushItem(state, (id) => ({ kind: "questionCancelled", id }));
    case "userSent": {
      const closed = closeStreaming(state);
      const imageIds = action.imageIds !== undefined && action.imageIds.length > 0 ? action.imageIds : undefined;
      const images = action.images !== undefined && action.images.length > 0 ? action.images : undefined;
      const added = pushItem(closed, (id) => ({
        kind: "user",
        id,
        text: action.text,
        ...(images !== undefined ? { images } : imageIds === undefined ? {} : { awaitingImages: true as const }),
      }));
      const { lastImageIds: _previous, ...rest } = added;
      return {
        ...rest,
        lastInput: action.text,
        ...(imageIds === undefined ? {} : { lastImageIds: imageIds }),
        progress: { startedAt: now, tokens: 0, compacting: false },
      };
    }
    case "sendFailed":
      return stopAwaitingImages(state);
    case "handoffDone":
      return addHandoffDivider(state, action.toDisplayName);
    case "greetingFailed":
      return pushItem(state, (id) => ({ kind: "warning", id, text: { key: "greetingFailed" }, retryGreeting: true }));
    case "reset":
      return initialChatState();
  }
}
