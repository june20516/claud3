import { editDiff } from "../../../diffModel.js";
import type { HarnessEvent, TodoStatus } from "../../../harness/events.js";
import { isRecord } from "../../../harness/guards.js";
import type { RecordEntry } from "../../../harness/record/types.js";

export interface EditRecord {
  toolUseId: string;
  path: string;
  at: number;
  tool: string;
  input: Record<string, unknown>;
  status: "running" | "ok";
}

export interface AgentView {
  agentId: string;
  parentAgentId?: string;
  description: string;
  status: "running" | "done" | "failed";
  startedAt: number;
  endedAt?: number;
  tools: { toolUseId: string; name: string; summary: string; status: "running" | "ok" | "error" }[];
}

export interface SidePanelState {
  /** 도구 입력의 상대 경로를 풀 기준(세션 cwd) */
  cwd: string;
  /** 파일 트리·상대 경로 표시 기준(프로젝트 루트, 모르면 cwd) */
  root: string;
  edits: EditRecord[];
  read: string[];
  generated: { path: string; at: number }[];
  todos: { text: string; status: TodoStatus }[];
  agents: AgentView[];
  plan?: string;
  turnOpen: boolean;
  /** main이 알려 온 새 파일 Write의 toolUseId. tool_start보다 먼저 올 수 있어 기억해 둔다 */
  createdIds: string[];
}

export type SideAction =
  | { type: "event"; event: HarnessEvent; at: number }
  | { type: "created"; toolUseId: string }
  | { type: "plan"; text: string }
  | { type: "reset" }
  | { type: "cwd"; cwd: string; root: string };

const EDIT_TOOLS = new Set(["Edit", "MultiEdit", "Write"]);
const TODO_STATUSES: readonly string[] = ["pending", "in_progress", "done"];

export function initialSideState(cwd: string, root: string = cwd): SidePanelState {
  return { cwd, root, edits: [], read: [], generated: [], todos: [], agents: [], turnOpen: false, createdIds: [] };
}

/** 순수 문자열로 경로를 정리한다(renderer는 node:path를 쓸 수 없다). */
function resolvePath(cwd: string, path: string): string {
  const full = path.startsWith("/") ? path : `${cwd}/${path}`;
  const parts: string[] = [];
  for (const part of full.split("/")) {
    if (part === "" || part === ".") {
      continue;
    }
    if (part === "..") {
      parts.pop();
    } else {
      parts.push(part);
    }
  }
  return `/${parts.join("/")}`;
}

function stringField(input: Record<string, unknown>, key: string): string | undefined {
  const value = input[key];
  return typeof value === "string" && value !== "" ? value : undefined;
}

/** 읽기 도구(Read·Grep·Glob)가 본 경로. 경로 입력이 없으면 undefined. */
function readPathOf(cwd: string, name: string, input: Record<string, unknown>): string | undefined {
  const raw = name === "Read" ? stringField(input, "file_path") : name === "Grep" || name === "Glob" ? stringField(input, "path") : undefined;
  return raw === undefined ? undefined : resolvePath(cwd, raw);
}

function addRead(state: SidePanelState, name: string, input: Record<string, unknown>): SidePanelState {
  const path = readPathOf(state.cwd, name, input);
  if (path === undefined) {
    return state;
  }
  return state.read.includes(path) ? state : { ...state, read: [...state.read, path] };
}

function addGenerated(generated: SidePanelState["generated"], path: string, at: number): SidePanelState["generated"] {
  return generated.some((g) => g.path === path)
    ? generated.map((g) => (g.path === path ? { path, at } : g))
    : [...generated, { path, at }];
}

function startTool(
  state: SidePanelState,
  at: number,
  toolUseId: string,
  name: string,
  summary: string,
  input: Record<string, unknown>,
  agentId: string | undefined,
): SidePanelState {
  let next = state;
  if (agentId !== undefined) {
    next = {
      ...next,
      agents: next.agents.map((a) =>
        a.agentId === agentId ? { ...a, tools: [...a.tools, { toolUseId, name, summary, status: "running" }] } : a,
      ),
    };
  }
  if (EDIT_TOOLS.has(name)) {
    const raw = stringField(input, "file_path");
    if (raw !== undefined) {
      const path = resolvePath(next.cwd, raw);
      next = { ...next, edits: [...next.edits, { toolUseId, path, at, tool: name, input, status: "running" }] };
      if (name === "Write" && next.createdIds.includes(toolUseId)) {
        next = { ...next, generated: addGenerated(next.generated, path, at) };
      }
    }
    return next;
  }
  return addRead(next, name, input);
}

function endTool(state: SidePanelState, toolUseId: string, isError: boolean, agentId: string | undefined): SidePanelState {
  let next = state;
  if (agentId !== undefined) {
    next = {
      ...next,
      agents: next.agents.map((a) => ({
        ...a,
        tools: a.tools.map((t) => (t.toolUseId === toolUseId ? { ...t, status: isError ? "error" : "ok" } : t)),
      })),
    };
  }
  const edit = next.edits.find((e) => e.toolUseId === toolUseId);
  if (edit === undefined) {
    return next;
  }
  const wasCreated = next.createdIds.includes(toolUseId);
  const createdIds = next.createdIds.filter((id) => id !== toolUseId);
  if (!isError) {
    return { ...next, createdIds, edits: next.edits.map((e) => (e.toolUseId === toolUseId ? { ...e, status: "ok" } : e)) };
  }
  const edits = next.edits.filter((e) => e.toolUseId !== toolUseId);
  // 같은 경로에 앞서 성공한 Write가 남아 있으면 그 생성물은 둔다
  const keep = edits.some((e) => e.path === edit.path && e.tool === "Write" && e.status === "ok");
  const generated = wasCreated && !keep ? next.generated.filter((g) => g.path !== edit.path) : next.generated;
  return { ...next, createdIds, edits, generated };
}

function parseTodos(input: unknown): SidePanelState["todos"] | undefined {
  if (!isRecord(input) || !Array.isArray(input.items)) {
    return undefined;
  }
  const todos: SidePanelState["todos"] = [];
  for (const item of input.items) {
    if (!isRecord(item) || typeof item.text !== "string" || typeof item.status !== "string" || !TODO_STATUSES.includes(item.status)) {
      return undefined;
    }
    todos.push({ text: item.text, status: item.status as TodoStatus });
  }
  return todos;
}

/** 기록 항목에서 상태를 다시 만든다. 서브에이전트 목록은 만들지 않는다. */
function fromHistory(cwd: string, root: string, entries: RecordEntry[]): SidePanelState {
  let state = initialSideState(cwd, root);
  const failed = new Set<string>();
  const seen = new Set<string>();
  let todos: SidePanelState["todos"] = [];
  for (const entry of entries) {
    if (entry.type === "tool_result" && entry.isError) {
      failed.add(entry.toolUseId);
    }
  }
  for (const entry of entries) {
    if (entry.type !== "tool_call" || failed.has(entry.toolUseId)) {
      continue;
    }
    const input = isRecord(entry.input) ? entry.input : {};
    const at = Date.parse(entry.at);
    const time = Number.isNaN(at) ? 0 : at;
    if (entry.name === "update_todos") {
      todos = parseTodos(entry.input) ?? todos;
      continue;
    }
    if (EDIT_TOOLS.has(entry.name)) {
      const raw = stringField(input, "file_path");
      if (raw === undefined) {
        continue;
      }
      const path = resolvePath(cwd, raw);
      const fresh = entry.name === "Write" && !seen.has(path);
      seen.add(path);
      state = {
        ...state,
        edits: [...state.edits, { toolUseId: entry.toolUseId, path, at: time, tool: entry.name, input, status: "ok" }],
        generated: fresh ? addGenerated(state.generated, path, time) : state.generated,
      };
      continue;
    }
    state = addRead(state, entry.name, input);
    const readPath = readPathOf(cwd, entry.name, input);
    if (readPath !== undefined) {
      seen.add(readPath);
    }
  }
  return { ...state, todos };
}

function reduceEvent(state: SidePanelState, event: HarnessEvent, at: number): SidePanelState {
  switch (event.type) {
    case "input":
    case "text_delta":
      return state.turnOpen ? state : { ...state, turnOpen: true };
    case "tool_start":
      return startTool({ ...state, turnOpen: true }, at, event.toolUseId, event.name, event.summary, event.input, event.agentId);
    case "tool_end":
      return endTool(state, event.toolUseId, event.isError, event.agentId);
    case "agent_start":
      return {
        ...state,
        turnOpen: true,
        agents: [
          ...state.agents,
          {
            agentId: event.agentId,
            ...(event.parentAgentId === undefined ? {} : { parentAgentId: event.parentAgentId }),
            description: event.description,
            status: "running",
            startedAt: at,
            tools: [],
          },
        ],
      };
    case "agent_end":
      return {
        ...state,
        agents: state.agents.map((a) =>
          a.agentId === event.agentId ? { ...a, status: event.isError ? "failed" : "done", endedAt: at } : a,
        ),
      };
    case "todo_update":
      return { ...state, todos: event.items };
    case "turn_result":
      return {
        ...state,
        turnOpen: false,
        // main은 created를 tool_start보다 먼저 보내므로, 턴이 끝날 때 남은 id는 짝이 없는 것이다
        createdIds: [],
        agents: state.agents.map((a) => (a.status === "running" ? { ...a, status: "done", endedAt: at } : a)),
      };
    case "history":
      return fromHistory(state.cwd, state.root, event.entries);
    default:
      return state;
  }
}

export function reduceSide(state: SidePanelState, action: SideAction): SidePanelState {
  switch (action.type) {
    case "event":
      return reduceEvent(state, action.event, action.at);
    case "created": {
      const edit = state.edits.find((e) => e.toolUseId === action.toolUseId && e.tool === "Write");
      if (edit !== undefined) {
        // 이미 시작된 Write면 바로 넣는다. 끝난 뒤에 온 알림은 기억하지 않는다
        const next = edit.status === "running" ? { ...state, createdIds: [...state.createdIds, action.toolUseId] } : state;
        return { ...next, generated: addGenerated(state.generated, edit.path, edit.at) };
      }
      return state.createdIds.includes(action.toolUseId) ? state : { ...state, createdIds: [...state.createdIds, action.toolUseId] };
    }
    case "plan":
      return { ...state, plan: action.text };
    case "reset":
      return initialSideState(state.cwd, state.root);
    case "cwd":
      return { ...state, cwd: action.cwd, root: action.root };
  }
}

/**
 * 파일별 수정 요약(최근순). 기본은 running을 세지 않는다.
 * diff 탭은 결과를 모르는 수정도 보이므로(spec 4.3) includeRunning을 켠다.
 */
export function editedFiles(
  state: SidePanelState,
  options: { includeRunning?: boolean } = {},
): { path: string; count: number; added: number; removed: number; lastAt: number }[] {
  const byPath = new Map<string, { path: string; count: number; added: number; removed: number; lastAt: number }>();
  for (const edit of state.edits) {
    if (edit.status !== "ok" && options.includeRunning !== true) {
      continue;
    }
    const diff = editDiff(edit.tool, edit.input);
    const row = byPath.get(edit.path) ?? { path: edit.path, count: 0, added: 0, removed: 0, lastAt: 0 };
    row.count += 1;
    row.added += diff?.added ?? 0;
    row.removed += diff?.removed ?? 0;
    row.lastAt = Math.max(row.lastAt, edit.at);
    byPath.set(edit.path, row);
  }
  return [...byPath.values()].sort((a, b) => b.lastAt - a.lastAt);
}

/** 그 경로의 수정을 시각순으로. */
export function editsOf(state: SidePanelState, path: string): EditRecord[] {
  return state.edits.filter((e) => e.path === path).sort((a, b) => a.at - b.at);
}

export function touched(state: SidePanelState): { read: Set<string>; edited: Set<string> } {
  return { read: new Set(state.read), edited: new Set(state.edits.map((e) => e.path)) };
}
