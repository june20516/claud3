import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import { SIDE_TABS, type PanelsState, type SideTab } from "../../shared/ipc.js";
import { t } from "../messages.js";
import { clampSideWidth, SIDE_MIN_WIDTH, sideMaxWidth, type SideOpenRequest } from "./layout.js";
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
  /** 탭별 내용. 그 탭을 연 요청(path·toolUseId·agentId)이 아직 살아 있으면 받는다. 없는 탭은 "아직 없어요" */
  tabs: Partial<Record<SideTab, SideTabRender>>;
}

/** 탭 내용 그리기. request는 이 탭을 연 요청이고, 사용자가 탭을 바꾼 뒤에는 undefined */
export type SideTabRender = (request: SideOpenRequest | undefined) => ReactNode;

/** 폭 손잡이를 방향키로 바꿀 때 한 번에 바뀌는 폭(px) */
const RESIZE_KEY_STEP = 16;

/** 탭 줄 방향키: 지금 탭 위치에서 옮겨 갈 위치. 탭 줄 키가 아니면 undefined */
function nextTabIndex(key: string, index: number, count: number): number | undefined {
  switch (key) {
    case "ArrowRight":
      return (index + 1) % count;
    case "ArrowLeft":
      return (index - 1 + count) % count;
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return undefined;
  }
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
  const idPrefix = useId();
  const tabId = (tab: SideTab): string => `${idPrefix}-tab-${tab}`;
  const panelId = `${idPrefix}-panel`;
  const handleRef = useRef<HTMLButtonElement>(null);
  /** 접기·펴기 버튼을 누른 뒤 다음 모양에서 포커스를 줄 곳 */
  const pendingFocus = useRef<"handle" | "tab" | undefined>(undefined);
  const collapsed = panels.sideCollapsed || autoCollapsed;
  /** 사용자가 탭을 직접 바꿔 다 쓴 요청. 탭으로 돌아와도 다시 적용하지 않는다 */
  const [usedRequest, setUsedRequest] = useState<SideOpenRequest | undefined>(undefined);

  const shownTabs = visibleTabs(state);
  const selected = shownTabs.includes(panels.sideTab) ? panels.sideTab : "summary";

  // 열기 요청이 오면 선택된 탭이 탭 줄 밖으로 넘어가 있어도 보이게
  useEffect(() => {
    if (request === undefined) return;
    const tab = tabStrip.current?.querySelector('[aria-selected="true"]');
    if (tab instanceof HTMLElement) tab.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [request]);

  // 접으면 펼치기 손잡이로, 펼치면 선택 탭으로 포커스를 옮긴다(키보드 사용자가 길을 잃지 않게)
  useEffect(() => {
    const target = pendingFocus.current;
    if (target === "handle" && collapsed) {
      pendingFocus.current = undefined;
      handleRef.current?.focus();
    } else if (target === "tab" && !collapsed) {
      pendingFocus.current = undefined;
      tabStrip.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
    }
  }, [collapsed]);

  const toggleWithFocus = (target: "handle" | "tab"): void => {
    pendingFocus.current = target;
    onToggle();
  };

  if (collapsed) {
    return (
      <button type="button" ref={handleRef} className="side-handle" data-testid="side-handle" aria-label={t("sideExpand")} title={t("sideExpand")}
        onClick={() => toggleWithFocus("tab")}>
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

  const selectTab = (tab: SideTab): void => {
    if (request !== undefined) setUsedRequest(request);
    if (tab !== panels.sideTab) onPanels({ ...panels, sideTab: tab }, true);
  };

  /** 탭 줄 키보드: 좌우 방향키·Home·End로 탭을 옮겨 고르고 그 탭에 포커스 */
  const onTabKey = (event: React.KeyboardEvent): void => {
    const index = nextTabIndex(event.key, shownTabs.indexOf(selected), shownTabs.length);
    const tab = index === undefined ? undefined : shownTabs[index];
    if (tab === undefined) return;
    event.preventDefault();
    selectTab(tab);
    document.getElementById(tabId(tab))?.focus();
  };

  const maxWidth = sideMaxWidth(window.innerWidth);
  const shownWidth = clampSideWidth(panels.sideWidth, window.innerWidth);

  /** 폭 손잡이 키보드: 왼쪽은 넓게, 오른쪽은 좁게(패널이 오른쪽에 있으므로). 키마다 저장 */
  const onResizeKey = (event: React.KeyboardEvent): void => {
    const delta = event.key === "ArrowLeft" ? RESIZE_KEY_STEP : event.key === "ArrowRight" ? -RESIZE_KEY_STEP : 0;
    if (delta === 0) return;
    event.preventDefault();
    onPanels({ ...panels, sideWidth: clampSideWidth(shownWidth + delta, window.innerWidth) }, true);
  };

  const liveRequest = request !== undefined && request !== usedRequest && request.tab === selected ? request : undefined;
  const content = tabs[selected]?.(liveRequest);

  return (
    <aside className="side-panel" data-testid="side-panel" style={{ width: shownWidth }}>
      <div className="side-resize" data-testid="side-resize" role="separator" tabIndex={0} aria-label={t("sideResize")}
        aria-orientation="vertical" aria-valuenow={shownWidth} aria-valuemin={SIDE_MIN_WIDTH} aria-valuemax={maxWidth}
        onMouseDown={startDrag} onKeyDown={onResizeKey} />
      <div className="side-head">
        <div className="side-tabs" role="tablist" aria-label={t("sideTabs")} ref={tabStrip}>
          {shownTabs.map((tab) => (
            <button key={tab} id={tabId(tab)} type="button" role="tab" className="side-tab" aria-selected={tab === selected}
              aria-controls={panelId} tabIndex={tab === selected ? 0 : -1} onKeyDown={onTabKey} onClick={() => selectTab(tab)}>
              {t(TAB_LABEL[tab])}
            </button>
          ))}
        </div>
        <button type="button" className="side-collapse" aria-label={t("sideCollapse")} title={t("sideCollapse")} onClick={() => toggleWithFocus("handle")}>▶</button>
      </div>
      <div className="side-body" id={panelId} role="tabpanel" aria-labelledby={tabId(selected)}>
        {content ?? <p className="side-empty">{t("sideEmpty")}</p>}
      </div>
    </aside>
  );
}
