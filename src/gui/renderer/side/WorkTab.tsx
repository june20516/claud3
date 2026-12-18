import { useEffect, useRef, useState } from "react";

import type { TodoStatus } from "../../../harness/events.js";
import { t } from "../messages.js";
import type { SideOpenRequest } from "./layout.js";
import type { AgentView, SidePanelState } from "./state.js";

const TODO_MARK: Record<TodoStatus, string> = { pending: "○", in_progress: "◐", done: "●" };
const TODO_LABEL = { pending: "workTodoPending", in_progress: "workTodoInProgress", done: "workTodoDone" } as const;
const AGENT_STATUS = { running: "workAgentRunning", done: "workAgentDone", failed: "workAgentFailed" } as const;
const TOOL_MARK = { running: "…", ok: "✓", error: "✗" } as const;

/** 경과 시간 문구: 1분 미만은 "N초", 그 위는 "M분 N초" */
function elapsedLabel(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return m === 0 ? t("workElapsedSec", { s }) : t("workElapsedMin", { m, s });
}

/** 부른 서브에이전트 바로 아래에 오게 깊이 우선으로 펼친 줄. 부모를 모르면 맨 위로 본다 */
function agentRows(agents: AgentView[]): { agent: AgentView; depth: number }[] {
  const ids = new Set(agents.map((a) => a.agentId));
  const rows: { agent: AgentView; depth: number }[] = [];
  const visit = (parent: string | undefined, depth: number): void => {
    for (const agent of agents) {
      const owner = agent.parentAgentId !== undefined && ids.has(agent.parentAgentId) ? agent.parentAgentId : undefined;
      if (owner !== parent) continue;
      rows.push({ agent, depth });
      visit(agent.agentId, depth + 1);
    }
  };
  visit(undefined, 0);
  return rows;
}

/** 작업 탭: 할 일 목록과 서브에이전트(들여쓰기·상태·경과 시간·펼치면 도구 줄) */
export function WorkTab({ state, request }: { state: SidePanelState; request?: SideOpenRequest }) {
  const [now, setNow] = useState(() => Date.now());
  /** 사용자가 펼침·접음을 바꾼 줄. 없으면 진행 중이면 펼침 */
  const [overrides, setOverrides] = useState<Record<string, boolean>>({});
  const list = useRef<HTMLDivElement>(null);
  const anyRunning = state.agents.some((a) => a.status === "running");

  // 진행 중인 서브에이전트가 있을 때만 1초마다 다시 그린다
  useEffect(() => {
    if (!anyRunning) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [anyRunning]);

  // 다른 곳에서 그 서브에이전트를 열면 펼치고 보이게
  useEffect(() => {
    const agentId = request?.agentId;
    if (agentId === undefined) return;
    setOverrides((prev) => ({ ...prev, [agentId]: true }));
    const rows = list.current?.querySelectorAll<HTMLElement>("[data-agent-id]") ?? [];
    [...rows].find((row) => row.dataset.agentId === agentId)?.scrollIntoView?.({ block: "nearest" });
  }, [request]);

  if (state.todos.length === 0 && state.agents.length === 0) return <p className="side-empty">{t("sideEmpty")}</p>;

  const done = state.todos.filter((todo) => todo.status === "done").length;

  return (
    <div className="side-work" ref={list}>
      {state.todos.length === 0 ? null : (
        <section className="side-section">
          <h3 className="side-section-title">
            {t("workTodosTitle")} <span className="side-row-meta">{t("workTodoSummary", { total: state.todos.length, done })}</span>
          </h3>
          <ul className="todo-list">
            {state.todos.map((todo, index) => (
              <li key={index} className={`todo ${todo.status}`}>
                <span className="todo-mark" data-testid="todo-mark" role="img" aria-label={t(TODO_LABEL[todo.status])}>{TODO_MARK[todo.status]}</span>
                <span>{todo.text}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {state.agents.length === 0 ? null : (
        <section className="side-section">
          <h3 className="side-section-title">{t("workAgentsTitle")}</h3>
          {agentRows(state.agents).map(({ agent, depth }) => {
            const open = overrides[agent.agentId] ?? agent.status === "running";
            return (
              <div key={agent.agentId} className="agent" data-testid="agent-row" data-agent-id={agent.agentId} data-depth={depth}
                style={{ marginLeft: depth * 14 }}>
                <button type="button" className={`agent-line ${agent.status}`} data-testid="agent-toggle" aria-expanded={open}
                  onClick={() => setOverrides((prev) => ({ ...prev, [agent.agentId]: !open }))}>
                  <span className="tree-twisty" aria-hidden="true">{open ? "⌄" : "›"}</span>
                  <span className="agent-desc">{agent.description}</span>
                  <span className="side-row-meta">{t(AGENT_STATUS[agent.status])}</span>
                  <span className="side-row-meta">{elapsedLabel((agent.endedAt ?? now) - agent.startedAt)}</span>
                </button>
                {open ? (
                  <div className="agent-tools">
                    {agent.tools.map((tool) => (
                      <div key={tool.toolUseId} className={`tool-line ${tool.status}`}>
                        <span className="tool-name">{tool.name}</span>
                        <span className="tool-target">{tool.summary}</span>
                        <span className="tool-status">{TOOL_MARK[tool.status]}</span>
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            );
          })}
        </section>
      )}
    </div>
  );
}
