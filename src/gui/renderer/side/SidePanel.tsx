import { useEffect, useRef, type ReactNode } from "react";

import { SIDE_TABS, type PanelsState, type SideTab } from "../../shared/ipc.js";
import { t } from "../messages.js";
import { clampSideWidth, type SideOpenRequest } from "./layout.js";
import type { SidePanelState } from "./state.js";

const TAB_LABEL = {
  summary: "sideTabSummary",
  diff: "sideTabDiff",
  files: "sideTabFiles",
  generated: "sideTabGenerated",
  work: "sideTabWork",
  cost: "sideTabCost",
  plan: "sideTabPlan",
} as const satisfies Record<SideTab, string>;

export interface SidePanelProps {
  state: SidePanelState;
  panels: PanelsState;
  /** 창이 좁아 화면만 접은 상태(저장하지 않는다) */
  autoCollapsed: boolean;
  /** 마지막 열기 요청. 새 객체가 올 때마다 그 탭을 탭 줄에 보이게 한다 */
  request?: SideOpenRequest;
  onPanels(next: PanelsState, save: boolean): void;
  /** 접기·펴기(▶·◀). 저장 여부와 자동 접힘 처리는 부르는 쪽이 정한다 */
  onToggle(): void;
  /** 탭별 내용. 없는 탭은 "아직 없어요" */
  tabs: Partial<Record<SideTab, ReactNode>>;
}

/** 이 세션에 보일 탭: 계획 탭은 계획이 있을 때만 */
function visibleTabs(state: SidePanelState): SideTab[] {
  return SIDE_TABS.filter((tab) => tab !== "plan" || state.plan !== undefined);
}

/** 대화 창 오른쪽 보조 패널: 탭 줄, 폭 끌기, 접기. 탭 내용은 tabs로 받는다 */
export function SidePanel(props: SidePanelProps) {
  const { state, panels, autoCollapsed, request, onPanels, onToggle, tabs } = props;
  const panelsRef = useRef(panels);
  panelsRef.current = panels;
  const tabStrip = useRef<HTMLDivElement>(null);
  const dragCleanup = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => dragCleanup.current?.(), []);

  const shownTabs = visibleTabs(state);
  const selected = shownTabs.includes(panels.sideTab) ? panels.sideTab : "summary";

  // 열기 요청이 오면 선택된 탭이 탭 줄 밖으로 넘어가 있어도 보이게
  useEffect(() => {
    if (request === undefined) return;
    const tab = tabStrip.current?.querySelector('[aria-selected="true"]');
    if (tab instanceof HTMLElement) tab.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [request]);

  if (panels.sideCollapsed || autoCollapsed) {
    return (
      <button type="button" className="side-handle" data-testid="side-handle" aria-label={t("sideExpand")} title={t("sideExpand")} onClick={onToggle}>
        ◀
      </button>
    );
  }

  /** 왼쪽 경계를 끈다: 끄는 동안은 화면만, 놓을 때 한 번 저장 */
  const startDrag = (event: React.MouseEvent): void => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = panels.sideWidth;
    let lastWidth: number | undefined;
    const onMove = (move: MouseEvent): void => {
      lastWidth = clampSideWidth(startWidth - (move.clientX - startX), window.innerWidth);
      onPanels({ ...panelsRef.current, sideWidth: lastWidth }, false);
    };
    const stop = (): void => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", stop);
      dragCleanup.current = undefined;
      if (lastWidth !== undefined) onPanels({ ...panelsRef.current, sideWidth: lastWidth }, true);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", stop);
    dragCleanup.current = stop;
  };

  const content = tabs[selected];

  return (
    <aside className="side-panel" data-testid="side-panel" style={{ width: clampSideWidth(panels.sideWidth, window.innerWidth) }}>
      <div className="side-resize" data-testid="side-resize" role="separator" aria-label={t("sideResize")} onMouseDown={startDrag} />
      <div className="side-head">
        <div className="side-tabs" role="tablist" aria-label={t("sideTabs")} ref={tabStrip}>
          {shownTabs.map((tab) => (
            <button key={tab} type="button" role="tab" className="side-tab" aria-selected={tab === selected}
              onClick={() => { if (tab !== panels.sideTab) onPanels({ ...panels, sideTab: tab }, true); }}>
              {t(TAB_LABEL[tab])}
            </button>
          ))}
        </div>
        <button type="button" className="side-collapse" aria-label={t("sideCollapse")} title={t("sideCollapse")} onClick={onToggle}>▶</button>
      </div>
      <div className="side-body" role="tabpanel">
        {content ?? <p className="side-empty">{t("sideEmpty")}</p>}
      </div>
    </aside>
  );
}
