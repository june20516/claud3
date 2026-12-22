// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { HarnessEvent } from "../src/harness/events.js";
import { ChatWindow } from "../src/gui/renderer/chat/ChatWindow.js";
import { t } from "../src/gui/renderer/messages.js";
import { SidePanel } from "../src/gui/renderer/side/SidePanel.js";
import type { SideOpenRequest } from "../src/gui/renderer/side/layout.js";
import { initialSideState } from "../src/gui/renderer/side/state.js";
import { defaultPanels, type AppApi, type MainToRenderer, type PanelsState, type WindowState } from "../src/gui/shared/ipc.js";
import { fakeManageApi } from "./fakeManageApi.js";

afterEach(cleanup);

const WIDE = 1600;
let savedWidth = 0;
beforeEach(() => {
  savedWidth = window.innerWidth;
  window.innerWidth = WIDE;
});
afterEach(() => {
  window.innerWidth = savedWidth;
});

function resizeWindow(width: number): void {
  act(() => {
    window.innerWidth = width;
    window.dispatchEvent(new Event("resize"));
  });
}

describe("SidePanel", () => {
  const renderPanel = (panels: PanelsState = defaultPanels(), extra: { plan?: string; autoCollapsed?: boolean } = {}) => {
    const onPanels = vi.fn();
    const onToggle = vi.fn();
    const state = { ...initialSideState("/p"), ...(extra.plan === undefined ? {} : { plan: extra.plan }) };
    render(
      <SidePanel state={state} panels={panels} autoCollapsed={extra.autoCollapsed ?? false}
        onPanels={onPanels} onToggle={onToggle} tabs={{ cost: () => <p>비용 내용</p> }} />,
    );
    return { onPanels, onToggle };
  };

  it("탭 여섯 개를 순서대로 보이고 계획 탭은 계획이 없으면 없다", () => {
    renderPanel();
    const names = screen.getAllByRole("tab").map((tab) => tab.textContent);
    expect(names).toEqual([t("sideTabSummary"), t("sideTabDiff"), t("sideTabFiles"), t("sideTabGenerated"), t("sideTabWork"), t("sideTabCost")]);
  });

  it("계획이 있으면 계획 탭이 끝에 있다", () => {
    renderPanel(defaultPanels(), { plan: "계획 글" });
    const tabs = screen.getAllByRole("tab");
    expect(tabs.at(-1)?.textContent).toBe(t("sideTabPlan"));
  });

  it("내용이 없는 탭은 아직 없어요, 내용이 있는 탭은 그 내용", () => {
    renderPanel({ ...defaultPanels(), sideTab: "diff" });
    expect(screen.getByText(t("sideEmpty"))).toBeTruthy();
    cleanup();
    renderPanel({ ...defaultPanels(), sideTab: "cost" });
    expect(screen.getByText("비용 내용")).toBeTruthy();
    expect(screen.queryByText(t("sideEmpty"))).toBeNull();
  });

  it("탭을 누르면 sideTab을 저장한다", () => {
    const { onPanels } = renderPanel();
    fireEvent.click(screen.getByRole("tab", { name: t("sideTabFiles") }));
    expect(onPanels).toHaveBeenCalledWith({ ...defaultPanels(), sideTab: "files" }, true);
  });

  it("선택된 탭은 aria-selected", () => {
    renderPanel({ ...defaultPanels(), sideTab: "work" });
    expect(screen.getByRole("tab", { name: t("sideTabWork") }).getAttribute("aria-selected")).toBe("true");
  });

  it("계획 탭이 기억돼 있는데 계획이 없으면 요약을 보인다", () => {
    renderPanel({ ...defaultPanels(), sideTab: "plan" });
    expect(screen.getByRole("tab", { name: t("sideTabSummary") }).getAttribute("aria-selected")).toBe("true");
  });

  it("접혀 있으면 손잡이만 있고, 누르면 onToggle", () => {
    const { onToggle } = renderPanel({ ...defaultPanels(), sideCollapsed: true });
    expect(screen.queryByRole("tab")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: t("sideExpand") }));
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it("자동 접힘도 손잡이만 보인다", () => {
    renderPanel(defaultPanels(), { autoCollapsed: true });
    expect(screen.queryByRole("tab")).toBeNull();
    expect(screen.getByRole("button", { name: t("sideExpand") })).toBeTruthy();
  });

  it("머리의 접기 버튼은 onToggle", () => {
    const { onToggle } = renderPanel();
    fireEvent.click(screen.getByRole("button", { name: t("sideCollapse") }));
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it("왼쪽 경계를 끌면 폭을 바꾸고 놓을 때 한 번 저장한다", () => {
    const { onPanels } = renderPanel();
    fireEvent.mouseDown(screen.getByTestId("side-resize"), { clientX: 1000 });
    fireEvent.mouseMove(window, { clientX: 980 });
    fireEvent.mouseMove(window, { clientX: 960 });
    expect(onPanels).toHaveBeenLastCalledWith({ ...defaultPanels(), sideWidth: 400 }, false);
    expect(onPanels.mock.calls.every(([, save]) => save === false)).toBe(true);
    fireEvent.mouseUp(window);
    expect(onPanels).toHaveBeenLastCalledWith({ ...defaultPanels(), sideWidth: 400 }, true);
  });

  it("탭 줄은 선택 탭만 tabIndex 0이고 방향키·Home·End로 옮기며 저장한다, 탭과 내용은 id로 이어진다", () => {
    const { onPanels } = renderPanel({ ...defaultPanels(), sideTab: "diff" });
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((tab) => tab.tabIndex)).toEqual([-1, 0, -1, -1, -1, -1]);
    const selected = screen.getByRole("tab", { name: t("sideTabDiff") });
    const panel = screen.getByRole("tabpanel");
    expect(selected.getAttribute("aria-controls")).toBe(panel.id);
    expect(panel.getAttribute("aria-labelledby")).toBe(selected.id);
    fireEvent.keyDown(selected, { key: "ArrowRight" });
    expect(onPanels).toHaveBeenLastCalledWith({ ...defaultPanels(), sideTab: "files" }, true);
    fireEvent.keyDown(selected, { key: "ArrowLeft" });
    expect(onPanels).toHaveBeenLastCalledWith({ ...defaultPanels(), sideTab: "summary" }, true);
    fireEvent.keyDown(selected, { key: "End" });
    expect(onPanels).toHaveBeenLastCalledWith({ ...defaultPanels(), sideTab: "cost" }, true);
    fireEvent.keyDown(selected, { key: "Home" });
    expect(onPanels).toHaveBeenLastCalledWith({ ...defaultPanels(), sideTab: "summary" }, true);
  });

  it("폭 손잡이는 키보드로 잡히고 좌우 방향키로 16px씩 바꿔 저장한다", () => {
    const { onPanels } = renderPanel();
    const handle = screen.getByRole("separator");
    expect(handle.tabIndex).toBe(0);
    expect(handle.getAttribute("aria-orientation")).toBe("vertical");
    expect(handle.getAttribute("aria-valuenow")).toBe("360");
    expect(handle.getAttribute("aria-valuemin")).toBe("280");
    expect(handle.getAttribute("aria-valuemax")).toBe(String(Math.floor(WIDE * 0.45)));
    fireEvent.keyDown(handle, { key: "ArrowLeft" });
    expect(onPanels).toHaveBeenLastCalledWith({ ...defaultPanels(), sideWidth: 376 }, true);
    fireEvent.keyDown(handle, { key: "ArrowRight" });
    expect(onPanels).toHaveBeenLastCalledWith({ ...defaultPanels(), sideWidth: 344 }, true);
  });

  it("접기 버튼으로 접으면 펼치기 손잡이로, 펼치면 선택 탭으로 포커스가 간다", () => {
    const onToggle = vi.fn();
    const props = { state: initialSideState("/p"), autoCollapsed: false, onPanels: vi.fn(), onToggle, tabs: {} };
    const { rerender } = render(<SidePanel {...props} panels={{ ...defaultPanels(), sideTab: "work" }} />);
    fireEvent.click(screen.getByRole("button", { name: t("sideCollapse") }));
    rerender(<SidePanel {...props} panels={{ ...defaultPanels(), sideTab: "work", sideCollapsed: true }} />);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: t("sideExpand") }));
    fireEvent.click(screen.getByRole("button", { name: t("sideExpand") }));
    rerender(<SidePanel {...props} panels={{ ...defaultPanels(), sideTab: "work" }} />);
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: t("sideTabWork") }));
    expect(onToggle).toHaveBeenCalledTimes(2);
  });

  it("열기 요청은 그 탭 내용에만 넘기고, 사용자가 탭을 바꾸면 다시 넘기지 않는다", () => {
    const diffTab = vi.fn((_request?: SideOpenRequest) => <p>diff 내용</p>);
    const filesTab = vi.fn((_request?: SideOpenRequest) => <p>파일 내용</p>);
    const request: SideOpenRequest = { tab: "diff", path: "/p/a.ts", toolUseId: "t1" };
    const panels = { ...defaultPanels(), sideTab: "diff" as const };
    const props = { state: initialSideState("/p"), autoCollapsed: false, onPanels: vi.fn(), onToggle: vi.fn(), request,
      tabs: { diff: diffTab, files: filesTab } };
    const { rerender } = render(<SidePanel {...props} panels={panels} />);
    expect(diffTab).toHaveBeenLastCalledWith(request);
    rerender(<SidePanel {...props} panels={{ ...panels, sideTab: "files" }} />);
    expect(filesTab).toHaveBeenLastCalledWith(undefined);
    fireEvent.click(screen.getByRole("tab", { name: t("sideTabDiff") }));
    rerender(<SidePanel {...props} panels={panels} />);
    expect(diffTab).toHaveBeenLastCalledWith(undefined);
  });

  it("끄는 폭은 최소 280으로 자른다", () => {
    const { onPanels } = renderPanel();
    fireEvent.mouseDown(screen.getByTestId("side-resize"), { clientX: 1000 });
    fireEvent.mouseMove(window, { clientX: 1300 });
    expect(onPanels).toHaveBeenLastCalledWith({ ...defaultPanels(), sideWidth: 280 }, false);
  });
});

// ── ChatWindow 연결 ──

const baseState: WindowState = {
  windowId: 1,
  cwd: "/p",
  cwdLabel: "~/p",
  persona: { name: "a", displayName: "에이", summary: "", color: "#123", face: "(^_^)" },
  mode: "default",
  phase: "chat",
  migrating: false,
  busy: false,
};

interface FakeApi extends AppApi {
  emit(message: MainToRenderer): void;
}

function fakeApi(): FakeApi {
  const listeners = new Set<(message: MainToRenderer) => void>();
  const fn = <R,>(result: R) => vi.fn(async (..._args: unknown[]) => result);
  return {
    emit(message) {
      act(() => {
        for (const listener of listeners) listener(message);
      });
    },
    on(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    ready: fn(undefined),
    send: fn(undefined),
    interrupt: fn(undefined),
    compact: fn(undefined),
    setMode: fn(undefined),
    setModel: fn(undefined),
    listModels: fn([]),
    runCommand: fn(undefined),
    answerPermission: fn(undefined),
    answerQuestion: fn(undefined),
    listSessions: fn([]),
    listPersonas: fn([]),
    newConversation: fn(undefined),
    continueWithPersona: fn(undefined),
    resolveCarryFailure: fn(undefined),
    retryGreeting: fn(undefined),
    prepareAttachment: fn({ ok: false, name: "", reason: "" }),
    attachmentThumb: fn(undefined),
    openSession: fn(undefined),
    readHistory: fn([]),
    appendHistory: fn(undefined),
    listRecentProjects: fn([]),
    openProject: fn(undefined),
    removeRecentProject: fn(undefined),
    retryApiKey: fn(undefined),
    setPanels: fn(undefined),
    findInPage: fn(undefined),
    stopFindInPage: fn(undefined),
    listDir: fn({ entries: [], more: 0 }),
    readFile: fn({ kind: "error", reason: "unreadable" }),
    openPath: fn(false),
    revealPath: fn(false),
    pathsExist: fn([]),
    costDetail: fn({ sessionUsd: 0, today: { usd: 0 }, month: { usd: 0 }, startingCreditUsd: 0, remainingUsd: 0, remainingConfirmed: false, syncState: "disabled", rows: [], readFailed: false }),
    setStartingCredit: fn({ ok: true }),
    ...fakeManageApi(),
    pathForFile: () => "",
  };
}

function setup(panels?: PanelsState) {
  const api = fakeApi();
  render(<ChatWindow api={api} />);
  api.emit({ channel: "window:state", state: baseState });
  api.emit({ channel: "persona:display", display: baseState.persona });
  if (panels !== undefined) api.emit({ channel: "panels:state", panels });
  return api;
}

const event = (api: FakeApi, value: HarnessEvent): void => api.emit({ channel: "session:event", event: value });

function selectedTab(): string | null {
  return screen.getAllByRole("tab").find((tab) => tab.getAttribute("aria-selected") === "true")?.textContent ?? null;
}

describe("ChatWindow 보조 패널", () => {
  it("대화 창 오른쪽에 보조 패널이 펼쳐져 있다", () => {
    setup();
    expect(screen.getByTestId("side-panel")).toBeTruthy();
    expect(selectedTab()).toBe(t("sideTabSummary"));
  });

  it("ui:open toggleSidePanel(⌥⌘B·메뉴)은 접힘을 뒤집어 저장한다", () => {
    const api = setup();
    api.emit({ channel: "ui:open", target: "toggleSidePanel" });
    expect(api.setPanels).toHaveBeenLastCalledWith({ ...defaultPanels(), sideCollapsed: true });
    expect(screen.queryByRole("tab")).toBeNull();
    api.emit({ channel: "ui:open", target: "toggleSidePanel" });
    expect(api.setPanels).toHaveBeenLastCalledWith({ ...defaultPanels(), sideCollapsed: false });
    expect(screen.getAllByRole("tab").length).toBeGreaterThan(0);
  });

  it("도구 줄의 diff 보기는 diff 탭을 연다(접혀 있으면 펼쳐 저장)", () => {
    const api = setup({ ...defaultPanels(), sideCollapsed: true });
    event(api, { type: "tool_start", toolUseId: "t1", name: "Edit", summary: "a.ts", input: { file_path: "/p/a.ts", old_string: "a", new_string: "b" } });
    fireEvent.click(screen.getByRole("button", { name: t("toolOpenDiff") }));
    expect(api.setPanels).toHaveBeenLastCalledWith({ ...defaultPanels(), sideCollapsed: false, sideTab: "diff" });
    expect(selectedTab()).toBe(t("sideTabDiff"));
  });

  it("diff 보기는 diff 탭에서 그 수정을 보인다", () => {
    const api = setup();
    event(api, { type: "tool_start", toolUseId: "t1", name: "Edit", summary: "a.ts", input: { file_path: "/p/a.ts", old_string: "옛 줄", new_string: "새 줄" } });
    fireEvent.click(screen.getByRole("button", { name: t("toolOpenDiff") }));
    const panel = screen.getByTestId("side-panel");
    expect(within(panel).getByTestId("diff-file-path").textContent).toBe("a.ts");
    expect(within(panel).getByText("새 줄")).toBeTruthy();
  });

  it("파일 탭은 창의 api로 프로젝트 루트를 읽는다", async () => {
    const api = setup({ ...defaultPanels(), sideTab: "files" });
    await act(async () => {});
    expect(api.listDir).toHaveBeenCalledWith("/p");
  });

  it("window:state의 projectRoot가 cwd와 다르면 파일 탭은 projectRoot를 읽고, diff 경로도 그 기준이다", async () => {
    const api = setup({ ...defaultPanels(), sideTab: "files" });
    api.emit({ channel: "window:state", state: { ...baseState, cwd: "/p/sub", projectRoot: "/p" } });
    await act(async () => {});
    expect(api.listDir).toHaveBeenLastCalledWith("/p");
    event(api, { type: "tool_start", toolUseId: "t1", name: "Edit", summary: "a.ts", input: { file_path: "a.ts", old_string: "a", new_string: "b" } });
    fireEvent.click(screen.getByRole("button", { name: t("toolOpenDiff") }));
    expect(within(screen.getByTestId("side-panel")).getByTestId("diff-file-path").textContent).toBe("sub/a.ts");
  });

  it("수정 도구가 아니면 diff 보기가 없다", () => {
    const api = setup();
    event(api, { type: "tool_start", toolUseId: "t1", name: "Bash", summary: "ls", input: { command: "ls" } });
    expect(screen.queryByRole("button", { name: t("toolOpenDiff") })).toBeNull();
  });

  it("계획 카드가 오면 계획 탭이 생기고 전체 보기는 계획 탭을 연다", () => {
    const api = setup();
    expect(screen.queryByRole("tab", { name: t("sideTabPlan") })).toBeNull();
    api.emit({ channel: "permission:request", id: 1, request: { toolName: "submit_plan", summary: "", plan: { text: "1. 고친다" } } });
    expect(screen.getByRole("tab", { name: t("sideTabPlan") })).toBeTruthy();
    fireEvent.click(within(screen.getByTestId("card")).getByRole("button", { name: t("planOpenFull") }));
    expect(api.setPanels).toHaveBeenLastCalledWith({ ...defaultPanels(), sideTab: "plan" });
    expect(selectedTab()).toBe(t("sideTabPlan"));
  });

  it("conversation:reset이면 계획 탭이 사라진다", () => {
    const api = setup();
    api.emit({ channel: "permission:request", id: 1, request: { toolName: "submit_plan", summary: "", plan: { text: "계획" } } });
    api.emit({ channel: "conversation:reset" });
    expect(screen.queryByRole("tab", { name: t("sideTabPlan") })).toBeNull();
  });

  it("창이 좁아져 대화 영역이 480보다 좁으면 화면만 접고 setPanels를 부르지 않는다", () => {
    const api = setup();
    // 인격 280 + 보조 360 + 대화 480 = 1120
    resizeWindow(1119);
    expect(screen.queryByRole("tab")).toBeNull();
    expect(api.setPanels).not.toHaveBeenCalled();
    resizeWindow(1120);
    expect(screen.getAllByRole("tab").length).toBeGreaterThan(0);
    expect(api.setPanels).not.toHaveBeenCalled();
  });

  it("자동 접힘 중 열기 요청이 오면 보인다", () => {
    const api = setup();
    resizeWindow(1000);
    event(api, { type: "tool_start", toolUseId: "t1", name: "Write", summary: "b.ts", input: { file_path: "/p/b.ts", content: "x" } });
    fireEvent.click(screen.getByRole("button", { name: t("toolOpenDiff") }));
    expect(selectedTab()).toBe(t("sideTabDiff"));
    // 다시 넓어졌다 좁아지면 자동 접힘이 돌아온다
    resizeWindow(1400);
    resizeWindow(1000);
    expect(screen.queryByRole("tab")).toBeNull();
  });

  it("자동 접힘 중 손잡이를 누르면 보이고, 기억한 접힘 값은 그대로다", () => {
    const api = setup();
    resizeWindow(1000);
    fireEvent.click(screen.getByRole("button", { name: t("sideExpand") }));
    expect(screen.getAllByRole("tab").length).toBeGreaterThan(0);
    expect(api.setPanels).not.toHaveBeenCalled();
  });

  it("탭을 누르면 sideTab을 저장한다", () => {
    const api = setup();
    fireEvent.click(screen.getByRole("tab", { name: t("sideTabWork") }));
    expect(api.setPanels).toHaveBeenLastCalledWith({ ...defaultPanels(), sideTab: "work" });
  });
});
