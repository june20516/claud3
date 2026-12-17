import { useContext, useEffect, useRef, type DragEvent, type KeyboardEvent, type ReactNode } from "react";

import type { CostBrief, PanelsState, SideTab, SummaryBlockId, SummaryBlockState } from "../../shared/ipc.js";
import { t } from "../messages.js";
import { relativePath } from "./fileTree.js";
import { OpenSideContext } from "./layout.js";
import { editedFiles, touched, type SidePanelState } from "./state.js";

export interface SummaryTabProps {
  state: SidePanelState;
  panels: PanelsState;
  /** 비용 요약. 없으면 비용 블록은 "아직 없어요" */
  cost?: CostBrief;
  onPanels(next: PanelsState, save: boolean): void;
}

/** 블록마다 보여 줄 최근 항목 수 */
const RECENT_COUNT = 3;
/** 계획 블록에 보일 줄 수 */
const PLAN_LINES = 3;

const BLOCK_TITLE = {
  diff: "sideTabDiff",
  work: "sideTabWork",
  cost: "sideTabCost",
  generated: "sideTabGenerated",
  files: "sideTabFiles",
  plan: "sideTabPlan",
} as const satisfies Record<SummaryBlockId, string>;

/** 블록 id와 "크게 보기"로 여는 탭은 이름이 같다 */
const BLOCK_TAB: Record<SummaryBlockId, SideTab> = {
  diff: "diff",
  work: "work",
  cost: "cost",
  generated: "generated",
  files: "files",
  plan: "plan",
};

/** 금액 문구(대략). 비용 탭의 금액 형식 함수가 생기면 그쪽으로 합친다 */
function approxUsd(usd: number): string {
  return `$${usd.toFixed(2)}`;
}

/** 블록 하나의 내용. 비어 있으면 body가 undefined */
function blockBody(id: SummaryBlockId, state: SidePanelState, cost: CostBrief | undefined): ReactNode | undefined {
  switch (id) {
    case "diff": {
      const files = editedFiles(state, { includeRunning: true });
      if (files.length === 0) return undefined;
      return (
        <>
          <p className="summary-line">{t("summaryDiffCount", { count: files.length })}</p>
          {files.slice(0, RECENT_COUNT).map((file) => (
            <div key={file.path} className="summary-row" data-testid="summary-row">
              <span className="side-row-path">{relativePath(state.cwd, file.path)}</span>
              <span className="side-row-meta">{t("diffAdded", { added: file.added, removed: file.removed })}</span>
            </div>
          ))}
        </>
      );
    }
    case "work": {
      const running = state.agents.filter((agent) => agent.status === "running");
      if (state.todos.length === 0 && running.length === 0) return undefined;
      const done = state.todos.filter((todo) => todo.status === "done").length;
      return (
        <>
          {state.todos.length === 0 ? null : (
            <p className="summary-line">{t("workTodoSummary", { total: state.todos.length, done })}</p>
          )}
          {state.todos.filter((todo) => todo.status === "in_progress").map((todo, index) => (
            <div key={`todo-${index}`} className="summary-row"><span className="summary-text">{todo.text}</span></div>
          ))}
          {running.map((agent) => (
            <div key={agent.agentId} className="summary-row">
              <span className="summary-text">{agent.description}</span>
              <span className="side-row-meta">{t("summaryAgentsRunning")}</span>
            </div>
          ))}
        </>
      );
    }
    case "cost":
      if (cost === undefined) return undefined;
      return (
        <>
          <p className="summary-line">{t("summaryCostSession", { amount: approxUsd(cost.sessionUsd) })}</p>
          <p className="summary-line">{t("summaryCostToday", { amount: approxUsd(cost.todayUsd) })}</p>
        </>
      );
    case "generated": {
      if (state.generated.length === 0) return undefined;
      const recent = [...state.generated].sort((a, b) => b.at - a.at).slice(0, RECENT_COUNT);
      return (
        <>
          <p className="summary-line">{t("summaryGeneratedCount", { count: state.generated.length })}</p>
          {recent.map((item) => (
            <div key={item.path} className="summary-row" data-testid="summary-row">
              <span className="side-row-path">{relativePath(state.cwd, item.path)}</span>
            </div>
          ))}
        </>
      );
    }
    case "files": {
      const { read, edited } = touched(state);
      const count = new Set([...read, ...edited]).size;
      return count === 0 ? undefined : <p className="summary-line">{t("summaryFilesCount", { count })}</p>;
    }
    case "plan": {
      if (state.plan === undefined || state.plan.trim() === "") return undefined;
      return <p className="summary-plan">{state.plan.split("\n").slice(0, PLAN_LINES).join("\n")}</p>;
    }
  }
}

/** from 자리의 블록을 to 자리로 옮긴 새 목록 */
function moved(blocks: SummaryBlockState[], from: number, to: number): SummaryBlockState[] {
  const next = [...blocks];
  const [item] = next.splice(from, 1);
  if (item !== undefined) next.splice(to, 0, item);
  return next;
}

/** 요약 탭: 다른 탭의 핵심을 블록으로 잇는다. 접힘·순서는 앱 전체로 저장한다 */
export function SummaryTab({ state, panels, cost, onPanels }: SummaryTabProps) {
  const openSide = useContext(OpenSideContext);
  const root = useRef<HTMLDivElement>(null);
  const dragging = useRef<SummaryBlockId | undefined>(undefined);
  /** 순서를 바꾼 뒤 제목 포커스를 되돌려 줄 블록 */
  const pendingFocus = useRef<SummaryBlockId | undefined>(undefined);

  // 블록이 옮겨지면 DOM 이동으로 포커스가 풀릴 수 있어 그 블록 제목에 다시 준다
  useEffect(() => {
    const id = pendingFocus.current;
    if (id === undefined) return;
    pendingFocus.current = undefined;
    root.current?.querySelector<HTMLElement>(`[data-testid="summary-title-${id}"]`)?.focus();
  }, [panels.summaryBlocks]);

  const save = (summaryBlocks: SummaryBlockState[]): void => onPanels({ ...panels, summaryBlocks }, true);

  const toggle = (id: SummaryBlockId): void =>
    save(panels.summaryBlocks.map((b) => (b.id === id ? { ...b, collapsed: !b.collapsed } : b)));

  const moveTo = (id: SummaryBlockId, to: number): void => {
    const from = panels.summaryBlocks.findIndex((b) => b.id === id);
    if (from === -1 || to < 0 || to >= panels.summaryBlocks.length || to === from) return;
    pendingFocus.current = id;
    save(moved(panels.summaryBlocks, from, to));
  };

  const onTitleKey = (event: KeyboardEvent, id: SummaryBlockId): void => {
    if (!event.altKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
    event.preventDefault();
    const from = panels.summaryBlocks.findIndex((b) => b.id === id);
    moveTo(id, from + (event.key === "ArrowUp" ? -1 : 1));
  };

  const onDragStart = (event: DragEvent, id: SummaryBlockId): void => {
    dragging.current = id;
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", id);
    }
  };

  const onDrop = (event: DragEvent, target: SummaryBlockId): void => {
    const id = dragging.current;
    dragging.current = undefined;
    if (id === undefined) return;
    event.preventDefault();
    moveTo(id, panels.summaryBlocks.findIndex((b) => b.id === target));
  };

  return (
    <div className="side-summary" ref={root}>
      {panels.summaryBlocks.map(({ id, collapsed }) => {
        const body = blockBody(id, state, cost);
        const empty = body === undefined;
        return (
          <section key={id} className="summary-block" data-testid={`summary-block-${id}`} data-block-id={id} data-empty={empty}
            onDragOver={(event) => { if (dragging.current !== undefined) event.preventDefault(); }}
            onDrop={(event) => onDrop(event, id)}>
            <div className="summary-head" data-testid="summary-head" draggable
              onDragStart={(event) => onDragStart(event, id)} onDragEnd={() => { dragging.current = undefined; }}>
              <button type="button" className="summary-title" data-testid={`summary-title-${id}`} aria-expanded={!collapsed}
                title={collapsed ? t("summaryExpand") : t("summaryCollapse")}
                onClick={() => toggle(id)} onKeyDown={(event) => onTitleKey(event, id)}>
                <span className="tree-twisty" aria-hidden="true">{collapsed ? "›" : "⌄"}</span>
                {t(BLOCK_TITLE[id])}
              </button>
              {empty ? <span className="side-row-meta">{t("sideEmpty")}</span> : null}
              <button type="button" className="summary-full" onClick={() => openSide?.({ tab: BLOCK_TAB[id] })}>
                {t("summaryOpenFull")}
              </button>
            </div>
            {empty || collapsed ? null : <div className="summary-body">{body}</div>}
          </section>
        );
      })}
    </div>
  );
}
