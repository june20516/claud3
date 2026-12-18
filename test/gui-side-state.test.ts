import { describe, expect, it } from "vitest";
import type { HarnessEvent } from "../src/harness/events.js";
import type { RecordEntry } from "../src/harness/record/types.js";
import {
  editedFiles,
  editsOf,
  initialSideState,
  reduceSide,
  touched,
  type SideAction,
  type SidePanelState,
} from "../src/gui/renderer/side/state.js";

const CWD = "/p";

function run(actions: SideAction[], start: SidePanelState = initialSideState(CWD)): SidePanelState {
  return actions.reduce(reduceSide, start);
}

function ev(event: HarnessEvent, at = 1): SideAction {
  return { type: "event", event, at };
}

function toolStart(toolUseId: string, name: string, input: Record<string, unknown>, agentId?: string): HarnessEvent {
  return { type: "tool_start", toolUseId, name, summary: `${name} 요약`, input, ...(agentId ? { agentId } : {}) };
}

function toolEnd(toolUseId: string, isError = false, agentId?: string): HarnessEvent {
  return { type: "tool_end", toolUseId, isError, summary: "끝", ...(agentId ? { agentId } : {}) };
}

describe("sidePanelState", () => {
  it("실패한 수정은 뺀다", () => {
    const s = run([
      ev(toolStart("a", "Edit", { file_path: "/p/x.ts", old_string: "a", new_string: "b" })),
      ev(toolEnd("a", true)),
      ev(toolStart("b", "Edit", { file_path: "/p/y.ts", old_string: "a", new_string: "b" })),
      ev(toolEnd("b")),
    ]);
    expect(s.edits.map((e) => [e.path, e.status])).toEqual([["/p/y.ts", "ok"]]);
  });

  it("상대 경로는 cwd 기준 절대 경로로 정리한다", () => {
    const s = run([ev(toolStart("a", "Write", { file_path: "src/../lib/./z.ts", content: "x" }))]);
    expect(s.edits[0]?.path).toBe("/p/lib/z.ts");
  });

  it("서브에이전트 안 수정도 모은다", () => {
    const s = run([
      ev({ type: "agent_start", agentId: "g1", description: "조사", agentType: "x" }),
      ev(toolStart("a", "Edit", { file_path: "/p/x.ts", old_string: "a", new_string: "b" }, "g1")),
      ev(toolEnd("a", false, "g1")),
    ]);
    expect(s.edits).toHaveLength(1);
    expect(s.agents[0]?.tools).toEqual([{ toolUseId: "a", name: "Edit", summary: "Edit 요약", status: "ok" }]);
  });

  it("MultiEdit의 줄 수를 합치고 running은 세지 않는다", () => {
    const s = run([
      ev(
        toolStart("a", "MultiEdit", {
          file_path: "/p/x.ts",
          edits: [
            { old_string: "a", new_string: "b" },
            { old_string: "c", new_string: "d\ne" },
          ],
        }),
        10,
      ),
      ev(toolEnd("a")),
      ev(toolStart("b", "Edit", { file_path: "/p/x.ts", old_string: "q", new_string: "r" }), 20),
    ]);
    expect(editedFiles(s)).toEqual([{ path: "/p/x.ts", count: 1, added: 3, removed: 2, lastAt: 10 }]);
    expect(editsOf(s, "/p/x.ts").map((e) => e.at)).toEqual([10, 20]);
    expect(editedFiles(s, { includeRunning: true })).toEqual([{ path: "/p/x.ts", count: 2, added: 4, removed: 3, lastAt: 20 }]);
  });

  it("created가 tool_start보다 먼저 와도 뒤에 와도 생성물이 된다", () => {
    const before = run([
      { type: "created", toolUseId: "w" },
      ev(toolStart("w", "Write", { file_path: "/p/new.ts", content: "x" }), 5),
    ]);
    expect(before.generated).toEqual([{ path: "/p/new.ts", at: 5 }]);
    const after = run([
      ev(toolStart("w", "Write", { file_path: "/p/new.ts", content: "x" }), 5),
      { type: "created", toolUseId: "w" },
    ]);
    expect(after.generated).toEqual([{ path: "/p/new.ts", at: 5 }]);
  });

  it("이미 있는 생성물은 시각만 바꾼다", () => {
    const s = run([
      { type: "created", toolUseId: "w1" },
      ev(toolStart("w1", "Write", { file_path: "/p/new.ts", content: "x" }), 5),
      { type: "created", toolUseId: "w2" },
      ev(toolStart("w2", "Write", { file_path: "/p/new.ts", content: "y" }), 9),
    ]);
    expect(s.generated).toEqual([{ path: "/p/new.ts", at: 9 }]);
  });

  it("읽은 파일은 중복 없이 처음 읽은 순서로 모은다", () => {
    const s = run([
      ev(toolStart("a", "Read", { file_path: "/p/a.ts" })),
      ev(toolStart("b", "Grep", { pattern: "x", path: "/p/dir" })),
      ev(toolStart("c", "Glob", { pattern: "*.ts" })),
      ev(toolStart("d", "Read", { file_path: "/p/a.ts" })),
    ]);
    expect(s.read).toEqual(["/p/a.ts", "/p/dir"]);
    expect(touched(s).read.has("/p/dir")).toBe(true);
  });

  it("todo_update와 plan을 담는다", () => {
    const s = run([
      ev({ type: "todo_update", items: [{ text: "a", status: "done" }] }),
      { type: "plan", text: "계획" },
    ]);
    expect(s.todos).toEqual([{ text: "a", status: "done" }]);
    expect(s.plan).toBe("계획");
  });

  it("부모 agent 정보를 담고 agent_end가 상태를 정한다", () => {
    const s = run(
      [
        ev({ type: "agent_start", agentId: "g1", description: "a", agentType: "x" }, 1),
        ev({ type: "agent_start", agentId: "g2", description: "b", agentType: "x", parentAgentId: "g1" }, 2),
        ev({ type: "agent_end", agentId: "g2", isError: true }, 3),
      ],
    );
    expect(s.agents[1]).toMatchObject({ parentAgentId: "g1", status: "failed", startedAt: 2, endedAt: 3 });
    expect(s.agents[0]?.status).toBe("running");
  });

  it("turn_result가 턴을 닫고 남은 agent를 done으로 둔다", () => {
    const s = run([
      ev({ type: "input", entryId: "i", text: "hi", source: "human" }),
      ev({ type: "agent_start", agentId: "g1", description: "a", agentType: "x" }),
      ev({
        type: "turn_result",
        usage: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 },
        model: "m",
        costUsd: 0,
        totalCostUsd: 0,
        isError: false,
      }, 7),
    ]);
    expect(s.turnOpen).toBe(false);
    expect(s.agents[0]).toMatchObject({ status: "done", endedAt: 7 });
  });

  it("history로 다시 만들고 생성물을 어림한다", () => {
    const base = { at: "2026-01-01T00:00:00.000Z" };
    const entries: RecordEntry[] = [
      { id: "1", ...base, type: "tool_call", toolUseId: "r", name: "Read", input: { file_path: "/p/old.ts" } },
      { id: "2", ...base, type: "tool_call", toolUseId: "w1", name: "Write", input: { file_path: "/p/old.ts", content: "x" } },
      { id: "3", ...base, type: "tool_call", toolUseId: "w2", name: "Write", input: { file_path: "/p/fresh.ts", content: "x" } },
      { id: "4", ...base, type: "tool_call", toolUseId: "e", name: "Edit", input: { file_path: "/p/bad.ts", old_string: "a", new_string: "b" } },
      { id: "5", ...base, type: "tool_result", toolUseId: "e", isError: true, text: "x" },
      { id: "6", ...base, type: "tool_call", toolUseId: "t1", name: "update_todos", input: { items: [{ text: "a", status: "pending" }] } },
      { id: "7", ...base, type: "tool_call", toolUseId: "t2", name: "update_todos", input: { items: [{ text: "b", status: "done" }] } },
      { id: "8", ...base, type: "tool_call", toolUseId: "t3", name: "update_todos", input: { nope: 1 } },
      { id: "9", ...base, type: "tool_call", toolUseId: "s", name: "Edit", input: { file_path: "/p/sub.ts", old_string: "a", new_string: "b" }, agentId: "g" },
    ];
    const dirty = run([ev({ type: "agent_start", agentId: "z", description: "z", agentType: "x" })]);
    const s = run([ev({ type: "history", entries })], dirty);
    const t = Date.parse(base.at);
    expect(s.agents).toEqual([]);
    expect(s.read).toEqual(["/p/old.ts"]);
    expect(s.generated).toEqual([{ path: "/p/fresh.ts", at: t }]);
    expect(s.edits.map((e) => e.path)).toEqual(["/p/old.ts", "/p/fresh.ts", "/p/sub.ts"]);
    expect(s.todos).toEqual([{ text: "b", status: "done" }]);
  });

  it("reset은 cwd·root만 두고 비우고, cwd는 cwd·root만 바꾼다", () => {
    const s = run([
      ev(toolStart("a", "Read", { file_path: "/p/a.ts" })),
      { type: "cwd", cwd: "/q/sub", root: "/q" },
    ]);
    expect(s.cwd).toBe("/q/sub");
    expect(s.root).toBe("/q");
    expect(s.read).toHaveLength(1);
    expect(reduceSide(s, { type: "reset" })).toEqual(initialSideState("/q/sub", "/q"));
  });

  it("root를 주지 않으면 cwd를 루트로 쓴다. 도구의 상대 경로는 루트가 아니라 cwd 기준이다", () => {
    expect(initialSideState("/p").root).toBe("/p");
    const s = run([ev(toolStart("a", "Write", { file_path: "x.ts", content: "x" }))], initialSideState("/p/sub", "/p"));
    expect(s.edits[0]?.path).toBe("/p/sub/x.ts");
  });

  it("실패한 Write는 같은 경로의 앞선 성공 생성물을 지우지 않는다", () => {
    const s = run([
      { type: "created", toolUseId: "w1" },
      ev(toolStart("w1", "Write", { file_path: "/p/new.ts", content: "x" }), 1),
      ev(toolEnd("w1")),
      { type: "created", toolUseId: "w2" },
      ev(toolStart("w2", "Write", { file_path: "/p/new.ts", content: "y" }), 2),
      ev(toolEnd("w2", true)),
    ]);
    expect(s.generated.map((g) => g.path)).toEqual(["/p/new.ts"]);
  });

  it("createdIds는 끝나면 비고, 끝난 뒤의 created는 기억하지 않는다", () => {
    const a = run([
      { type: "created", toolUseId: "w" },
      ev(toolStart("w", "Write", { file_path: "/p/n.ts", content: "x" })),
      ev(toolEnd("w")),
    ]);
    expect(a.createdIds).toEqual([]);
    const b = run([
      ev(toolStart("w", "Write", { file_path: "/p/n.ts", content: "x" })),
      ev(toolEnd("w")),
      { type: "created", toolUseId: "w" },
    ]);
    expect(b.createdIds).toEqual([]);
    expect(b.generated).toHaveLength(1);
    expect(reduceSide(a, ev({ type: "history", entries: [] })).createdIds).toEqual([]);
  });

  it("실시간 이벤트와 history로 만든 상태가 같다", () => {
    const at = "2026-01-01T00:00:00.000Z";
    const t = Date.parse(at);
    const todo = { items: [{ text: "a", status: "done" }] };
    const live = run([
      ev(toolStart("r", "Read", { file_path: "/p/r.ts" }), t),
      ev(toolEnd("r"), t),
      ev(toolStart("e", "Edit", { file_path: "/p/r.ts", old_string: "a", new_string: "b" }), t),
      ev(toolEnd("e"), t),
      ev(toolStart("w", "Write", { file_path: "/p/w.ts", content: "x" }), t),
      ev(toolEnd("w"), t),
      ev(toolStart("f", "Edit", { file_path: "/p/f.ts", old_string: "a", new_string: "b" }), t),
      ev(toolEnd("f", true), t),
      ev(toolStart("t", "update_todos", todo), t),
      ev({ type: "todo_update", items: [{ text: "a", status: "done" }] }, t),
    ]);
    const call = (id: string, name: string, input: Record<string, unknown>): RecordEntry => ({ id, at, type: "tool_call", toolUseId: id, name, input });
    const entries: RecordEntry[] = [
      call("r", "Read", { file_path: "/p/r.ts" }),
      call("e", "Edit", { file_path: "/p/r.ts", old_string: "a", new_string: "b" }),
      call("w", "Write", { file_path: "/p/w.ts", content: "x" }),
      call("f", "Edit", { file_path: "/p/f.ts", old_string: "a", new_string: "b" }),
      { id: "fr", at, type: "tool_result", toolUseId: "f", isError: true, text: "x" },
      call("t", "update_todos", todo),
    ];
    const replay = run([ev({ type: "history", entries })]);
    const pick = (s: SidePanelState) => ({
      edits: s.edits.map((e) => [e.path, e.status, e.tool]),
      read: s.read,
      todos: s.todos,
    });
    expect(pick(replay)).toEqual(pick(live));
  });

  it("입력 상태를 바꾸지 않는다", () => {
    const start = run([
      ev(toolStart("a", "Edit", { file_path: "/p/x.ts", old_string: "a", new_string: "b" })),
      ev({ type: "agent_start", agentId: "g", description: "d", agentType: "x" }),
    ]);
    const copy = structuredClone(start);
    const actions: SideAction[] = [
      ev(toolEnd("a")),
      ev({ type: "agent_end", agentId: "g", isError: false }),
      { type: "created", toolUseId: "a" },
      { type: "plan", text: "p" },
      ev({ type: "history", entries: [] }),
    ];
    for (const action of actions) {
      reduceSide(start, action);
    }
    expect(start).toEqual(copy);
  });

  it("path 없는 Grep은 read에 넣지 않는다", () => {
    expect(run([ev(toolStart("g", "Grep", { pattern: "x" }))]).read).toEqual([]);
  });

  it("실패한 Write 뒤의 created는 생성물이 아니고 턴이 끝나면 id를 비운다", () => {
    const s = run([
      ev(toolStart("w", "Write", { file_path: "/p/n.ts", content: "x" })),
      ev(toolEnd("w", true)),
      { type: "created", toolUseId: "w" },
    ]);
    expect(s.generated).toEqual([]);
    const done = reduceSide(
      s,
      ev({
        type: "turn_result",
        usage: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 },
        model: "m",
        costUsd: 0,
        totalCostUsd: 0,
        isError: false,
      }),
    );
    expect(done.createdIds).toEqual([]);
  });
});
