// @vitest-environment jsdom
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { HarnessEvent } from "../src/harness/events.js";
import { ChatWindow } from "../src/gui/renderer/chat/ChatWindow.js";
import { setLanguage } from "../src/gui/renderer/messages.js";
import { DEFAULT_PANELS, type AppApi, type CarryState, type MainToRenderer, type PersonaCard, type WindowState } from "../src/gui/shared/ipc.js";
import { effectiveShortcuts } from "../src/gui/shared/shortcuts.js";
import { fakeManageApi } from "./fakeManageApi.js";

afterEach(() => {
  cleanup();
  setLanguage("ko");
});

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

const card = (name: string): PersonaCard => ({ name, displayName: name, summary: "", color: "#000", face: "(-_-)" });

const settings = { showThinking: true, language: "ko" as const, shortcuts: effectiveShortcuts() };

interface FakeApi extends AppApi {
  emit(message: MainToRenderer): void;
  calls: string[];
}

function fakeApi(overrides: Partial<AppApi> = {}): FakeApi {
  const listeners = new Set<(message: MainToRenderer) => void>();
  const calls: string[] = [];
  const track = <A extends unknown[], R>(name: string, result: R) =>
    vi.fn(async (..._args: A) => {
      calls.push(name);
      return result;
    });
  const api: FakeApi = {
    calls,
    emit(message) {
      act(() => {
        for (const listener of listeners) listener(message);
      });
    },
    on(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    ready: track("ready", undefined),
    send: track("send", undefined),
    interrupt: track("interrupt", undefined),
    compact: track("compact", undefined),
    setMode: track("setMode", undefined),
    setModel: track("setModel", undefined),
    listModels: track("listModels", []),
    runCommand: track("runCommand", undefined),
    answerPermission: track("answerPermission", undefined),
    answerQuestion: track("answerQuestion", undefined),
    listSessions: track("listSessions", []),
    listPersonas: track("listPersonas", [card("a")]),
    newConversation: track("newConversation", undefined),
    continueWithPersona: track("continueWithPersona", undefined),
    resolveCarryFailure: track("resolveCarryFailure", undefined),
    retryGreeting: track("retryGreeting", undefined),
    prepareAttachment: track("prepareAttachment", { ok: false, name: "", reason: "" }),
    attachmentThumb: track("attachmentThumb", undefined),
    openSession: track("openSession", undefined),
    readHistory: track("readHistory", []),
    appendHistory: track("appendHistory", undefined),
    listRecentProjects: track("listRecentProjects", []),
    openProject: track("openProject", undefined),
    removeRecentProject: track("removeRecentProject", undefined),
    retryApiKey: track("retryApiKey", undefined),
    setPanels: track("setPanels", undefined),
    findInPage: track("findInPage", undefined),
    stopFindInPage: track("stopFindInPage", undefined),
    listDir: track("listDir", { entries: [], more: 0 }),
    readFile: track("readFile", { kind: "error", reason: "unreadable" }),
    openPath: track("openPath", false),
    revealPath: track("revealPath", false),
    pathsExist: track("pathsExist", []),
    costDetail: track("costDetail", { sessionUsd: 0, today: { usd: 0 }, month: { usd: 0 }, startingCreditUsd: 0, remainingUsd: 0, remainingConfirmed: false, syncState: "disabled", rows: [], readFailed: false }),
    setStartingCredit: track("setStartingCredit", { ok: true }),
    ...fakeManageApi(),
    pathForFile: () => "",
    ...overrides,
  };
  return api;
}

function setup(state: Partial<WindowState> = {}, overrides: Partial<AppApi> = {}) {
  const api = fakeApi(overrides);
  render(<ChatWindow api={api} />);
  api.emit({ channel: "window:state", state: { ...baseState, ...state } });
  return api;
}

const event = (api: FakeApi, value: HarnessEvent): void => api.emit({ channel: "session:event", event: value });

const turnResult: HarnessEvent = {
  type: "turn_result",
  usage: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 },
  model: "m",
  costUsd: 0,
  totalCostUsd: 0,
  isError: false,
};

function textarea(): HTMLTextAreaElement {
  const box = document.querySelector("textarea");
  if (box === null) throw new Error("입력창 없음");
  return box;
}

function type(text: string): void {
  fireEvent.change(textarea(), { target: { value: text } });
  fireEvent.keyDown(textarea(), { key: "Enter" });
}

describe("ChatWindow", () => {
  it("마운트하면 ready를 한 번 부르고 session:event 글이 대화에 보인다", () => {
    const api = setup();
    expect(api.ready).toHaveBeenCalledTimes(1);
    event(api, { type: "text_delta", text: "안녕하세요" });
    expect(screen.getByText("안녕하세요")).toBeTruthy();
  });

  it("보낸 글은 send와 appendHistory로 가고 대화에 보인다", async () => {
    const api = setup();
    type("hello");
    await waitFor(() => expect(api.send).toHaveBeenCalledWith("hello", [], []));
    expect(api.appendHistory).toHaveBeenCalledWith("hello");
    expect(screen.getByText("hello")).toBeTruthy();
  });

  it("/로 시작하면 runCommand로 보낸다", async () => {
    const api = setup();
    type("/cost");
    await waitFor(() => expect(api.runCommand).toHaveBeenCalledWith("/cost"));
    expect(api.send).not.toHaveBeenCalled();
  });

  it("busy 중 보낸 글은 들고 있다가 turn_result 뒤 한 번 보낸다", async () => {
    const api = setup({ busy: true });
    type("다음 일");
    expect(api.send).not.toHaveBeenCalled();
    expect(screen.getByText("대기 중")).toBeTruthy();
    event(api, turnResult);
    await waitFor(() => expect(api.send).toHaveBeenCalledTimes(1));
    expect(api.send).toHaveBeenCalledWith("다음 일", [], []);
    event(api, turnResult);
    expect(api.send).toHaveBeenCalledTimes(1);
  });

  it("권한 카드가 떠 있을 때 입력은 거절한 뒤 다음 입력으로 보낸다", async () => {
    const api = setup({ busy: true });
    api.emit({ channel: "permission:request", id: 7, request: { toolName: "Bash", summary: "ls" } });
    expect(screen.getByTestId("card")).toBeTruthy();
    expect(screen.getByText("거절하고 지시로 보내집니다")).toBeTruthy();
    type("대신 테스트만");
    await waitFor(() => expect(api.send).toHaveBeenCalledWith("대신 테스트만", [], []));
    expect(api.answerPermission).toHaveBeenCalledWith(7, "deny");
    expect(api.calls.filter((name) => name === "answerPermission" || name === "send")).toEqual(["answerPermission", "send"]);
    expect(screen.queryByTestId("card")).toBeNull();
  });

  it("질문 카드에 입력하면 그 질문의 직접 쓴 답이 된다", async () => {
    const api = setup({ busy: true });
    api.emit({
      channel: "question:request",
      id: 3,
      request: {
        source: "ask_user",
        questions: [{ question: "질문", header: "", options: [{ label: "A", description: "" }], multiSelect: false }],
      },
    });
    type("직접 답");
    await waitFor(() => expect(api.answerQuestion).toHaveBeenCalledWith(3, { 질문: "직접 답" }));
    expect(api.send).not.toHaveBeenCalled();
    expect(screen.queryByTestId("card")).toBeNull();
  });

  it("request:cancel이 오면 카드가 사라지고 질문이었으면 취소 항목이 남는다", () => {
    const api = setup({ busy: true });
    api.emit({
      channel: "question:request",
      id: 4,
      request: { source: "ask_user", questions: [{ question: "q", header: "", options: [], multiSelect: false }] },
    });
    api.emit({ channel: "request:cancel", id: 4 });
    expect(screen.queryByTestId("card")).toBeNull();
    expect(screen.getByText("질문이 취소됐어요")).toBeTruthy();

    api.emit({ channel: "permission:request", id: 5, request: { toolName: "Bash", summary: "ls" } });
    api.emit({ channel: "request:cancel", id: 5 });
    expect(screen.queryByTestId("card")).toBeNull();
    expect(screen.getAllByText("질문이 취소됐어요")).toHaveLength(1);
  });

  it("카드가 없으면 Esc는 interrupt, ⇧Tab은 다음 권한 모드", () => {
    const api = setup({ busy: true });
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(api.interrupt).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(document.body, { key: "Tab", code: "Tab", shiftKey: true });
    expect(api.setMode).toHaveBeenCalledWith("acceptEdits");
  });

  it("settings:changed의 단축키 표로 권한 모드를 바꾼다", () => {
    const api = setup();
    const shortcuts = effectiveShortcuts({ cyclePermissionMode: "Shift+Alt+M" });
    api.emit({ channel: "settings:changed", settings: { ...settings, shortcuts } });
    fireEvent.keyDown(document.body, { key: "Tab", code: "Tab", shiftKey: true });
    expect(api.setMode).not.toHaveBeenCalled();
    fireEvent.keyDown(document.body, { key: "Â", code: "KeyM", shiftKey: true, altKey: true, isComposing: true });
    expect(api.setMode).not.toHaveBeenCalled();
    const handled = !fireEvent.keyDown(document.body, { key: "Â", code: "KeyM", shiftKey: true, altKey: true });
    expect(handled).toBe(true);
    expect(api.setMode).toHaveBeenCalledWith("acceptEdits");
  });

  it("권한 모드 단축키를 해제했으면 ⇧Tab은 아무것도 하지 않는다", () => {
    const api = setup();
    api.emit({ channel: "settings:changed", settings: { ...settings, shortcuts: effectiveShortcuts({ cyclePermissionMode: "" }) } });
    const handled = !fireEvent.keyDown(document.body, { key: "Tab", code: "Tab", shiftKey: true });
    expect(handled).toBe(false);
    expect(api.setMode).not.toHaveBeenCalled();
  });

  it("한글 조합 중 Esc·⇧Tab은 무시한다", () => {
    const api = setup({ busy: true });
    fireEvent.keyDown(document.body, { key: "Escape", isComposing: true });
    fireEvent.keyDown(document.body, { key: "Tab", code: "Tab", shiftKey: true, keyCode: 229 });
    expect(api.interrupt).not.toHaveBeenCalled();
    expect(api.setMode).not.toHaveBeenCalled();
  });

  it("카드가 받은 Esc는 interrupt로 다시 처리하지 않는다", async () => {
    const api = setup({ busy: true });
    api.emit({ channel: "permission:request", id: 8, request: { toolName: "Bash", summary: "ls" } });
    fireEvent.keyDown(screen.getByTestId("card"), { key: "Escape" });
    await waitFor(() => expect(api.answerPermission).toHaveBeenCalledWith(8, "deny"));
    expect(api.interrupt).not.toHaveBeenCalled();
  });

  it("showThinking을 끄면 혼잣말 블록·말풍선이 사라지고 다시 켜면 보인다", () => {
    const api = setup();
    api.emit({ channel: "persona:display", display: baseState.persona });
    event(api, { type: "thinking_delta", text: "음 이건 어렵네" });
    expect(screen.getAllByText("음 이건 어렵네")).toHaveLength(2);
    expect(screen.getByTestId("monologue-bubble")).toBeTruthy();
    api.emit({ channel: "settings:changed", settings: { ...settings, showThinking: false } });
    expect(screen.queryByText("음 이건 어렵네")).toBeNull();
    expect(screen.queryByTestId("monologue-bubble")).toBeNull();
    api.emit({ channel: "settings:changed", settings: { ...settings, showThinking: true } });
    expect(screen.getAllByText("음 이건 어렵네")).toHaveLength(2);
  });

  it("말풍선은 응답 글이 시작되면 지운다", () => {
    const api = setup();
    api.emit({ channel: "persona:display", display: baseState.persona });
    event(api, { type: "thinking_delta", text: "생각 중." });
    expect(screen.getByTestId("monologue-bubble")).toBeTruthy();
    event(api, { type: "text_delta", text: "답" });
    expect(screen.queryByTestId("monologue-bubble")).toBeNull();
  });

  it("busy일 때 ui:open newConversation은 ConfirmStop을 먼저 띄우고, 멈추고 시작이면 interrupt 뒤 인격 시트", async () => {
    const api = setup({ busy: true });
    api.emit({ channel: "ui:open", target: "newConversation" });
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    expect(screen.queryByTestId("persona-sheet")).toBeNull();
    fireEvent.click(screen.getByText("멈추고 시작"));
    await waitFor(() => expect(screen.getByTestId("persona-sheet")).toBeTruthy());
    expect(api.interrupt).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText("a"));
    await waitFor(() => expect(api.newConversation).toHaveBeenCalledWith("a", false, false));
  });

  it("busy가 아니면 ui:open newConversation은 바로 인격 시트를 연다", async () => {
    const api = setup();
    api.emit({ channel: "ui:open", target: "newConversation" });
    await waitFor(() => expect(screen.getByTestId("persona-sheet")).toBeTruthy());
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("ui:open togglePersonaPanel은 setPanels로 접힘을 저장하고, 패널 더블클릭도 같은 경로다", () => {
    const api = setup();
    api.emit({ channel: "persona:display", display: baseState.persona });
    api.emit({ channel: "ui:open", target: "togglePersonaPanel" });
    expect(api.setPanels).toHaveBeenCalledTimes(1);
    expect(api.setPanels).toHaveBeenLastCalledWith({ ...DEFAULT_PANELS, personaCollapsed: true });
    const portrait = screen.getByTestId("persona-portrait");
    // 접힌 초상화는 대화 스크롤 밖, 대화 영역 위에 떠 있다
    expect(screen.getByTestId("chat-scroll").contains(portrait)).toBe(false);
    expect(portrait.parentElement?.classList.contains("chat-main")).toBe(true);
    fireEvent.doubleClick(portrait);
    expect(api.setPanels).toHaveBeenCalledTimes(2);
    expect(api.setPanels).toHaveBeenLastCalledWith({ ...DEFAULT_PANELS, personaCollapsed: false });
  });

  it("떠 있는 초상화를 옮기면 portrait 비율로 저장하고 Enter로 패널을 편다", () => {
    // jsdom은 배치를 하지 않으므로 대화 영역 크기를 정해 둔다(초상화 크기는 0)
    const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
    const height = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
    // 입력 영역은 대화 영역 위에서 500px 아래(초상화 아래 경계)
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return DOMRect.fromRect({ x: 0, y: this.classList.contains("chat-bottom") ? 500 : 0, width: 0, height: 0 });
    });
    try {
      const api = setup();
      api.emit({ channel: "persona:display", display: baseState.persona });
      api.emit({ channel: "panels:state", panels: { ...DEFAULT_PANELS, personaCollapsed: true, portrait: { x: 0.25, y: 0.5 } } });
      const portrait = screen.getByTestId("persona-portrait");
      // ⇧← 는 왼쪽 가장자리 가운데 자리로
      fireEvent.keyDown(portrait, { key: "ArrowLeft", shiftKey: true });
      expect(api.setPanels).toHaveBeenLastCalledWith({ ...DEFAULT_PANELS, personaCollapsed: true, portrait: { x: 0, y: 0.5 } });
      fireEvent.keyDown(portrait, { key: "Enter" });
      expect(api.setPanels).toHaveBeenLastCalledWith({ ...DEFAULT_PANELS, personaCollapsed: false, portrait: { x: 0, y: 0.5 } });
    } finally {
      width.mockRestore();
      height.mockRestore();
      rect.mockRestore();
    }
  });

  it("panels:state를 받으면 저장된 폭·접힘으로 그리고 setPanels는 부르지 않는다", () => {
    const api = setup();
    api.emit({ channel: "persona:display", display: baseState.persona });
    api.emit({ channel: "panels:state", panels: { ...DEFAULT_PANELS, personaWidth: 320, personaCollapsed: true } });
    expect(screen.getByTestId("persona-portrait")).toBeTruthy();
    expect(api.setPanels).not.toHaveBeenCalled();
  });

  it("패널 폭 끌기는 놓을 때 한 번 저장한다", () => {
    const api = setup();
    api.emit({ channel: "persona:display", display: baseState.persona });
    fireEvent.mouseDown(screen.getByTestId("panel-resize"), { clientX: 100 });
    fireEvent.mouseMove(window, { clientX: 120 });
    fireEvent.mouseMove(window, { clientX: 140 });
    expect(api.setPanels).not.toHaveBeenCalled();
    fireEvent.mouseUp(window);
    expect(api.setPanels).toHaveBeenCalledTimes(1);
    expect(api.setPanels).toHaveBeenCalledWith({ ...DEFAULT_PANELS, personaWidth: 320, personaCollapsed: false });
  });

  it("빈 화면의 새 인격 만들기는 명령 뒤 새로 생긴 인격으로 새 대화를 연다", async () => {
    const lists = [[card("a")], [card("a"), card("b")]];
    const listPersonas = vi.fn(async () => lists.shift() ?? []);
    const api = setup({ phase: "empty" }, { listPersonas });
    await waitFor(() => expect(screen.getByTestId("empty-screen")).toBeTruthy());
    fireEvent.click(screen.getByText("새 인격 만들기"));
    await waitFor(() => expect(api.newConversation).toHaveBeenCalledWith("b", false, false));
    expect(api.runCommand).toHaveBeenCalledWith("/persona-create");
  });

  it("새로 생긴 인격이 없으면 새 대화를 열지 않는다", async () => {
    const api = setup({ phase: "empty" });
    await waitFor(() => expect(screen.getByTestId("empty-screen")).toBeTruthy());
    fireEvent.click(screen.getByText("새 인격 만들기"));
    await waitFor(() => expect(api.runCommand).toHaveBeenCalledWith("/persona-create"));
    await waitFor(() => expect(api.listPersonas).toHaveBeenCalledTimes(2));
    expect(api.newConversation).not.toHaveBeenCalled();
  });

  it("빈 화면은 세션 목록을 읽어 보인다", async () => {
    const listSessions = vi.fn(async () => [{ sessionId: "s1", title: "지난 일", lastModified: 0, resumable: true }]);
    const api = setup({ phase: "empty" }, { listSessions });
    await waitFor(() => expect(screen.getByText("지난 일")).toBeTruthy());
    fireEvent.click(screen.getByText("지난 일"));
    expect(api.openSession).toHaveBeenCalledWith("s1", false);
  });

  it("오류 화면은 오류 문구와 다른 인격으로 열기(인격 시트)를 보인다", async () => {
    setup({ phase: "error", errorMessage: "인격을 열지 못했어요" });
    expect(screen.getByText("인격을 열지 못했어요")).toBeTruthy();
    fireEvent.click(screen.getByText("다른 인격으로 열기"));
    await waitFor(() => expect(screen.getByTestId("persona-sheet")).toBeTruthy());
  });

  it("시작 질문 중에는 질문 카드를 시트 모양으로 보이고 입력창을 잠근다", () => {
    const api = setup({ phase: "startup" });
    api.emit({
      channel: "question:request",
      id: 9,
      request: { source: "startup", questions: [{ question: "신뢰할까요?", header: "", options: [{ label: "신뢰", description: "" }], multiSelect: false }] },
    });
    expect(screen.getByTestId("card").className).toContain("sheet");
    expect(textarea().disabled).toBe(true);
  });

  it("ui:open find는 찾기 줄을 열고 Enter로 찾고 Esc로 닫는다", async () => {
    const api = setup();
    api.emit({ channel: "ui:open", target: "find" });
    const input = screen.getByRole("searchbox");
    fireEvent.change(input, { target: { value: "x" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(api.findInPage).toHaveBeenCalledWith("x", true);
    api.emit({ channel: "find:result", matches: 3, active: 1 });
    expect(screen.getByText("1/3")).toBeTruthy();
    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    expect(api.findInPage).toHaveBeenLastCalledWith("x", false);
    fireEvent.keyDown(input, { key: "Escape" });
    expect(api.stopFindInPage).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(api.interrupt).not.toHaveBeenCalled();
  });

  it("ui:open focusInput은 입력창에 포커스를 준다", () => {
    const api = setup();
    api.emit({ channel: "ui:open", target: "focusInput" });
    expect(document.activeElement).toBe(textarea());
  });

  it("위로 스크롤한 상태에서 새 글이 오면 '새 응답 ↓'을 보이고 누르면 바닥으로", () => {
    const api = setup();
    const scroller = screen.getByTestId("chat-scroll");
    Object.defineProperty(scroller, "scrollHeight", { configurable: true, value: 1000 });
    Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 300 });
    scroller.scrollTop = 100;
    fireEvent.scroll(scroller);
    event(api, { type: "text_delta", text: "새 글" });
    fireEvent.click(screen.getByText("새 응답 ↓"));
    expect(scroller.scrollTop).toBe(1000);
    expect(screen.queryByText("새 응답 ↓")).toBeNull();
  });

  it("바닥에서 40px 안이면 새 글을 따라가고 버튼을 보이지 않는다", () => {
    const api = setup();
    const scroller = screen.getByTestId("chat-scroll");
    Object.defineProperty(scroller, "scrollHeight", { configurable: true, value: 1000 });
    Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 300 });
    scroller.scrollTop = 670;
    fireEvent.scroll(scroller);
    event(api, { type: "text_delta", text: "새 글" });
    expect(screen.queryByText("새 응답 ↓")).toBeNull();
    expect(scroller.scrollTop).toBe(1000);
  });

  it("실패한 턴의 다시 보내기는 그 입력을 다시 보낸다", async () => {
    const api = setup();
    type("해 줘");
    await waitFor(() => expect(api.send).toHaveBeenCalledTimes(1));
    event(api, { ...turnResult, isError: true, errorMessage: "끊겼어요" });
    fireEvent.click(screen.getByText("다시 보내기"));
    await waitFor(() => expect(api.send).toHaveBeenCalledTimes(2));
    expect(api.send).toHaveBeenLastCalledWith("해 줘", [], []);
  });

  it("오류 화면에서도 입력창은 열려 있고 질문 카드가 있으면 입력이 그 질문의 답이 된다", async () => {
    const api = setup({ phase: "error", errorMessage: "열지 못함" });
    expect(textarea().disabled).toBe(false);
    api.emit({
      channel: "question:request",
      id: 11,
      request: { source: "command", questions: [{ question: "이름은?", header: "", options: [], multiSelect: false }] },
    });
    type("유리");
    await waitFor(() => expect(api.answerQuestion).toHaveBeenCalledWith(11, { "이름은?": "유리" }));
  });

  it("카드가 떠 있으면 입력창 Esc는 턴을 끊지 않고 ■ 버튼은 끊는다", () => {
    const api = setup({ busy: true });
    api.emit({ channel: "permission:request", id: 12, request: { toolName: "Bash", summary: "ls" } });
    fireEvent.keyDown(textarea(), { key: "Escape" });
    expect(api.interrupt).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText("중단"));
    expect(api.interrupt).toHaveBeenCalledTimes(1);
  });

  it("접힌 초상화에도 혼잣말 말풍선을 보인다", () => {
    const api = setup();
    api.emit({ channel: "persona:display", display: baseState.persona });
    api.emit({ channel: "panels:state", panels: { ...DEFAULT_PANELS, personaCollapsed: true } });
    event(api, { type: "thinking_delta", text: "고민 중" });
    expect(screen.getByTestId("monologue-bubble").textContent).toBe("고민 중");
  });

  it("진행 줄이 처음 생길 때도 바닥이면 따라간다", () => {
    const api = setup();
    const scroller = screen.getByTestId("chat-scroll");
    Object.defineProperty(scroller, "scrollHeight", { configurable: true, value: 1000 });
    Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 300 });
    scroller.scrollTop = 700;
    fireEvent.scroll(scroller);
    Object.defineProperty(scroller, "scrollHeight", { configurable: true, value: 1200 });
    event(api, { type: "compact_start" });
    expect(scroller.scrollTop).toBe(1200);
  });

  it("conversation:resent는 비운 뒤 새 대화의 사용자 줄로 남는다", async () => {
    const api = setup({ busy: true });
    event(api, { type: "text_delta", text: "옛 대화 글" });
    api.emit({ channel: "conversation:reset" });
    api.emit({ channel: "conversation:resent", items: [{ text: "교체 중 보낸 말" }] });
    expect(screen.queryByText("옛 대화 글")).toBeNull();
    expect(screen.getByText("교체 중 보낸 말")).toBeTruthy();
  });

  it("conversation:reset이 오면 대화·카드·대기 메시지를 비우고, 그 뒤 history는 그대로 그린다", async () => {
    const api = setup({ busy: true });
    event(api, { type: "text_delta", text: "옛 대화 글" });
    type("다음 일");
    api.emit({ channel: "permission:request", id: 1, request: { toolName: "Bash", summary: "ls" } });
    expect(screen.getByText("대기 중")).toBeTruthy();
    expect(screen.getByTestId("card")).toBeTruthy();
    api.emit({ channel: "conversation:reset" });
    expect(screen.queryByText("옛 대화 글")).toBeNull();
    expect(screen.queryByTestId("card")).toBeNull();
    expect(screen.queryByText("대기 중")).toBeNull();
    // 비운 대기 메시지는 새 대화의 턴 끝에 보내지 않는다
    event(api, turnResult);
    expect(api.send).not.toHaveBeenCalled();
    // 새 대화의 요청은 같은 id라도 받는다(옛 카드가 남지 않았으므로)
    api.emit({ channel: "permission:request", id: 1, request: { toolName: "Bash", summary: "pwd" } });
    expect(screen.getByTestId("card")).toBeTruthy();
    event(api, { type: "history", entries: [{ type: "user", id: "e1", at: "2026-12-17T00:00:00Z", text: "이전 질문", source: "human" }] });
    expect(screen.getByText("이전 질문")).toBeTruthy();
  });

  it("입력창에 쓰는 중 카드가 떠도 포커스를 빼앗지 않아 치던 키가 결정이 되지 않는다", () => {
    const api = setup({ busy: true });
    textarea().focus();
    const typeKeys = (): void => {
      for (const k of ["1", "2", "3"]) fireEvent.keyDown(document.activeElement ?? document.body, { key: k });
    };
    api.emit({
      channel: "permission:request",
      id: 21,
      request: { toolName: "Bash", summary: "ls", alwaysAllow: { label: "ls 항상 허용" } } as never,
    });
    expect(document.activeElement).toBe(textarea());
    typeKeys();
    api.emit({ channel: "request:cancel", id: 21 });
    api.emit({ channel: "permission:request", id: 22, request: { toolName: "ExitPlanMode", summary: "계획", plan: { text: "할 일" } } as never });
    expect(document.activeElement).toBe(textarea());
    typeKeys();
    api.emit({ channel: "request:cancel", id: 22 });
    api.emit({
      channel: "question:request",
      id: 23,
      request: { source: "ask_user", questions: [{ question: "q", header: "", options: [{ label: "A", description: "" }], multiSelect: false }] },
    });
    expect(document.activeElement).toBe(textarea());
    typeKeys();
    expect(api.answerPermission).not.toHaveBeenCalled();
    expect(api.answerQuestion).not.toHaveBeenCalled();
  });

  it("입력창에 포커스가 없으면 카드가 포커스를 받아 숫자 키로 고른다", async () => {
    const api = setup({ busy: true });
    (document.activeElement as HTMLElement | null)?.blur();
    api.emit({ channel: "permission:request", id: 31, request: { toolName: "Bash", summary: "ls" } });
    expect(document.activeElement).toBe(screen.getByTestId("card"));
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "1" });
    await waitFor(() => expect(api.answerPermission).toHaveBeenCalledWith(31, "allow"));
  });

  it("command:print와 notice를 대화에 그린다", () => {
    const api = setup();
    api.emit({ channel: "command:print", text: "비용 $0.10" });
    api.emit({ channel: "notice", text: "알림 줄", level: "warn" });
    expect(screen.getByText("비용 $0.10")).toBeTruthy();
    expect(screen.getByText("알림 줄")).toBeTruthy();
  });
});

describe("ChatWindow 이어가기", () => {
  const carry = (api: FakeApi, state: CarryState): void => api.emit({ channel: "carry:state", state });
  // 빈 화면에도 같은 이름의 버튼이 있어 메뉴 줄 안에서 찾는다(■는 입력창)
  const menu = (name: string): HTMLButtonElement =>
    within(document.querySelector(".chat-menu") as HTMLElement).getByRole("button", { name }) as HTMLButtonElement;

  it("요약 중이면 진행 줄을 보이고 보내기를 막다가 idle이면 푼다", async () => {
    const api = setup();
    carry(api, { phase: "summarizing" });
    expect(screen.getByText("요약 중")).toBeTruthy();
    expect(screen.getByText("이어가는 중이에요")).toBeTruthy();
    type("hello");
    expect(api.send).not.toHaveBeenCalled();
    expect(api.appendHistory).not.toHaveBeenCalled();
    expect(textarea().value).toBe("hello");
    carry(api, { phase: "idle" });
    expect(screen.queryByText("요약 중")).toBeNull();
    expect(screen.queryByText("이어가는 중이에요")).toBeNull();
    fireEvent.keyDown(textarea(), { key: "Enter" });
    await waitFor(() => expect(api.send).toHaveBeenCalledWith("hello", [], []));
  });

  it("이어가는 중 Esc와 ■는 interrupt", () => {
    const api = setup();
    carry(api, { phase: "summarizing" });
    fireEvent.keyDown(textarea(), { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "중단" }));
    expect(api.interrupt).toHaveBeenCalledTimes(2);
  });

  it("handoff 중에도 막고, 턴 진행 줄이 없을 때만 넘기는 중 줄을 그린다", () => {
    const api = setup();
    carry(api, { phase: "handoff", toDisplayName: "비" });
    expect(screen.getByText("비에게 넘기는 중")).toBeTruthy();
    type("hello");
    expect(api.send).not.toHaveBeenCalled();
    event(api, { type: "compact_start" });
    expect(screen.queryByText("비에게 넘기는 중")).toBeNull();
    expect(screen.getAllByRole("status")).toHaveLength(1);
  });

  it("넘긴 뒤 첫 마디 동안은 넘기는 중 문구를 숨기고 입력은 계속 막는다", async () => {
    const api = setup();
    carry(api, { phase: "handoff", toDisplayName: "비" });
    api.emit({ channel: "carry:handoffDone", toDisplayName: "비" });
    api.emit({ channel: "conversation:reset" });
    expect(screen.queryByText("비에게 넘기는 중")).toBeNull();
    type("hello");
    expect(api.send).not.toHaveBeenCalled();
    carry(api, { phase: "idle" });
    fireEvent.keyDown(textarea(), { key: "Enter" });
    await waitFor(() => expect(api.send).toHaveBeenCalledWith("hello", [], []));
    event(api, turnResult);
    carry(api, { phase: "handoff", toDisplayName: "씨" });
    expect(screen.getByText("씨에게 넘기는 중")).toBeTruthy();
  });

  it.each<CarryState>([{ phase: "summarizing" }, { phase: "failed", kind: "summary" }])(
    "$phase 동안 새 대화·세션 열기·압축을 막는다",
    async (state) => {
      const api = setup();
      carry(api, state);
      for (const name of ["새 대화…", "이전 세션", "압축"]) expect(menu(name).disabled).toBe(true);
      api.emit({ channel: "ui:open", target: "newConversation" });
      api.emit({ channel: "ui:open", target: "sessionSheet" });
      api.emit({ channel: "ui:open", target: "compact" });
      await act(async () => {});
      expect(api.listPersonas).not.toHaveBeenCalled();
      expect(api.listSessions).not.toHaveBeenCalled();
      expect(screen.queryByRole("dialog")).toBeNull();
      carry(api, { phase: "idle" });
      expect(menu("새 대화…").disabled).toBe(false);
    },
  );

  it("열려 있던 시트는 이어가기가 시작되면 닫는다", async () => {
    const api = setup();
    fireEvent.click(menu("새 대화…"));
    await screen.findByTestId("persona-sheet");
    carry(api, { phase: "summarizing" });
    expect(screen.queryByTestId("persona-sheet")).toBeNull();
  });

  it("실패하면 실패 시트를 보이고 고른 답을 보낸다", () => {
    const api = setup();
    carry(api, { phase: "failed", kind: "handoff" });
    expect(screen.getByRole("alertdialog", { name: "인수인계를 쓰지 못했어요" })).toBeTruthy();
    fireEvent.click(screen.getByText("다시 시도"));
    expect(api.resolveCarryFailure).toHaveBeenCalledWith("retry");
    carry(api, { phase: "idle" });
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("넘겼다는 메시지는 구분선이 된다", () => {
    const api = setup();
    api.emit({ channel: "carry:handoffDone", toDisplayName: "비" });
    expect(screen.getByText("비에게 넘겼어요")).toBeTruthy();
  });

  it("carry_over는 접힌 카드가 된다", () => {
    const api = setup();
    event(api, { type: "carry_over", carryOver: { kind: "summary", fromSessionId: "s", text: "요약 본문" } });
    expect(screen.getByRole("button", { name: "이전 대화 요약" })).toBeTruthy();
    expect(screen.queryByText("요약 본문")).toBeNull();
  });

  it("첫 인사 실패 블록의 다시 시도는 retryGreeting", () => {
    const api = setup();
    api.emit({ channel: "greeting:failed" });
    expect(screen.getByText("첫 인사를 받지 못했어요")).toBeTruthy();
    fireEvent.click(screen.getByText("다시 시도"));
    expect(api.retryGreeting).toHaveBeenCalledTimes(1);
    expect(api.send).not.toHaveBeenCalled();
  });

  it("지금 세션이 있으면 이어받기를 켜고 새 대화를 연다", async () => {
    const api = setup({ hasRecord: true });
    fireEvent.click(menu("새 대화…"));
    fireEvent.click(await screen.findByRole("checkbox", { name: "지금 대화 이어받기" }));
    fireEvent.click(screen.getByTestId("persona-sheet").querySelector(".sheet-item") as HTMLElement);
    expect(api.newConversation).toHaveBeenCalledWith("a", false, true);
  });

  it.each<Partial<WindowState>>([{ phase: "empty" }, { phase: "chat" }, { phase: "chat", hasRecord: false }])(
    "세션 기록이 없으면(%j) 이어받기는 비활성",
    async (state) => {
      setup(state);
      fireEvent.click(menu("새 대화…"));
      const toggle = (await screen.findByRole("checkbox", { name: "지금 대화 이어받기" })) as HTMLInputElement;
      expect(toggle.disabled).toBe(true);
    },
  );

  it("멈추고 시작을 고르면 대기시킨 말을 거둬 턴이 끝나도 보내지 않는다", async () => {
    const api = setup({ busy: true });
    type("대기 말");
    api.emit({ channel: "ui:open", target: "newConversation" });
    fireEvent.click(await screen.findByText("멈추고 시작"));
    event(api, { ...turnResult, isError: true });
    await screen.findByTestId("persona-sheet");
    expect(api.send).not.toHaveBeenCalled();
  });

  it("멈추고 시작을 고르면 대기시킨 말은 보내지 않고 입력창으로 돌아온다", async () => {
    const api = setup({ busy: true });
    type("대기 말");
    expect(textarea().value).toBe("");
    api.emit({ channel: "ui:open", target: "newConversation" });
    fireEvent.click(await screen.findByText("멈추고 시작"));
    event(api, { ...turnResult, isError: true });
    await screen.findByTestId("persona-sheet");
    expect(api.send).not.toHaveBeenCalled();
    expect(textarea().value).toBe("대기 말");
    expect(screen.queryByText("대기 중")).toBeNull();
  });

  it("멈추고 시작할 때 입력창에 쓰던 글이 있으면 그 뒤에 줄을 바꿔 대기 말을 잇는다", async () => {
    const api = setup({ busy: true });
    type("대기 말");
    fireEvent.change(textarea(), { target: { value: "쓰던 글" } });
    api.emit({ channel: "ui:open", target: "newConversation" });
    fireEvent.click(await screen.findByText("멈추고 시작"));
    await screen.findByTestId("persona-sheet");
    expect(textarea().value).toBe("쓰던 글\n대기 말");
  });

  it("멈추고 시작할 때 입력창에 명령을 쓰던 중이면 대기 말을 그 앞에 두어 명령으로 읽히지 않게 한다", async () => {
    const api = setup({ busy: true });
    type("대기 말");
    fireEvent.change(textarea(), { target: { value: "/cost" } });
    api.emit({ channel: "ui:open", target: "newConversation" });
    fireEvent.click(await screen.findByText("멈추고 시작"));
    await screen.findByTestId("persona-sheet");
    expect(textarea().value).toBe("대기 말\n/cost");
  });

  it("멈추고 시작하면 대기시킨 파일 경로 칩도 돌아와 다시 보낼 때 실린다", async () => {
    const api = setup({ busy: true }, { pathForFile: () => "/x/b.txt" });
    const area = textarea().parentElement as HTMLElement;
    const dropped = createEvent.drop(area);
    Object.defineProperty(dropped, "dataTransfer", { value: { files: [new File(["x"], "b.txt")] } });
    fireEvent(area, dropped);
    expect(screen.getByText("b.txt")).toBeTruthy();
    type("봐 줘");
    expect(screen.queryByText("b.txt")).toBeNull();
    api.emit({ channel: "ui:open", target: "newConversation" });
    fireEvent.click(await screen.findByText("멈추고 시작"));
    await screen.findByTestId("persona-sheet");
    expect(screen.getByText("b.txt")).toBeTruthy();
    api.emit({ channel: "window:state", state: { ...baseState, busy: false } });
    fireEvent.click(within(screen.getByTestId("persona-sheet")).getByRole("button", { name: "닫기" }));
    fireEvent.keyDown(textarea(), { key: "Enter" });
    await waitFor(() => expect(api.send).toHaveBeenCalledWith("봐 줘", ["/x/b.txt"], []));
  });

  it("이어가기가 시작되면 대기시킨 말을 거둔다", () => {
    const api = setup({ busy: true });
    type("대기 말");
    carry(api, { phase: "summarizing" });
    event(api, turnResult);
    expect(api.send).not.toHaveBeenCalled();
  });

  it("이어가는 중에도 질문 카드에는 입력창으로 답할 수 있다", async () => {
    const api = setup({ busy: true });
    carry(api, { phase: "summarizing" });
    api.emit({
      channel: "question:request",
      id: 41,
      request: {
        source: "ask_user",
        questions: [{ question: "질문", header: "", options: [{ label: "A", description: "" }], multiSelect: false }],
      },
    });
    type("직접 답");
    await waitFor(() => expect(api.answerQuestion).toHaveBeenCalledWith(41, { 질문: "직접 답" }));
    expect(api.send).not.toHaveBeenCalled();
  });

  it("이어가는 중의 권한 카드에서는 입력창 글로 거절·전송하지 않는다", async () => {
    const api = setup({ busy: true });
    carry(api, { phase: "handoff", toDisplayName: "비" });
    api.emit({ channel: "permission:request", id: 42, request: { toolName: "Bash", summary: "ls" } });
    type("이 말");
    await act(async () => {});
    expect(api.answerPermission).not.toHaveBeenCalled();
    expect(api.send).not.toHaveBeenCalled();
    expect(screen.getByTestId("card")).toBeTruthy();
  });

  it("세션 항목에서 다른 인격과 이어가기", async () => {
    const api = setup({}, {
      listSessions: vi.fn(async () => [{ sessionId: "s9", title: "옛 대화", lastModified: 0, resumable: true, persona: "b" }]),
      listPersonas: vi.fn(async () => [card("a"), card("b"), card("c")]),
    });
    fireEvent.click(menu("이전 세션"));
    fireEvent.click(await screen.findByRole("button", { name: "더 보기" }));
    fireEvent.click(screen.getByText("다른 인격과 이어가기"));
    const sheet = screen.getByTestId("persona-sheet");
    const names = Array.from(sheet.querySelectorAll(".sheet-name"), (node) => node.textContent);
    expect(names).toEqual(["a", "c"]);
    fireEvent.click(within(sheet).getByText("c"));
    expect(api.continueWithPersona).toHaveBeenCalledWith("s9", "c");
  });
});

describe("ChatWindow: 그림", () => {
  const image = () => new File([new Uint8Array([1])], "image.png", { type: "image/png" });
  const ready = { ok: true, kind: "image", id: "id1", name: "붙여넣은 그림", thumb: "data:," } as const;

  it("붙여넣은 그림은 id로 보내고, 실패한 턴의 다시 보내기도 같은 id를 보낸다", async () => {
    const api = setup({}, { prepareAttachment: vi.fn(async () => ready) });
    fireEvent.paste(textarea(), { clipboardData: { files: [image()], getData: () => "" } });
    await waitFor(() => expect(document.querySelector(".input-chip img")).not.toBeNull());
    fireEvent.keyDown(textarea(), { key: "Enter" });
    await waitFor(() => expect(api.send).toHaveBeenCalledWith("", [], ["id1"]));
    expect(api.appendHistory).not.toHaveBeenCalled();
    event(api, { ...turnResult, isError: true });
    fireEvent.click(screen.getByRole("button", { name: "다시 보내기" }));
    expect(api.send).toHaveBeenCalledTimes(2);
    expect(api.send).toHaveBeenLastCalledWith("", [], ["id1"]);
  });

  it("교체 중 보낸 그림 말이 다시 그려진 뒤 턴이 실패하면 다시 보내기가 같은 그림 id를 보낸다", async () => {
    const api = setup();
    api.emit({ channel: "conversation:reset" });
    api.emit({ channel: "conversation:resent", items: [{ text: "이거 봐", images: ["/a/1.png"], imageIds: ["id1"] }] });
    event(api, { ...turnResult, isError: true });
    fireEvent.click(screen.getByRole("button", { name: "다시 보내기" }));
    await waitFor(() => expect(api.send).toHaveBeenCalledTimes(1));
    expect(api.send).toHaveBeenLastCalledWith("이거 봐", [], ["id1"]);
  });

  it("멈추고 시작하면 대기시킨 그림 말의 글과 그림 칩이 입력창으로 돌아온다", async () => {
    const api = setup({ busy: true }, { prepareAttachment: vi.fn(async () => ready) });
    fireEvent.paste(textarea(), { clipboardData: { files: [image()], getData: () => "" } });
    await waitFor(() => expect(document.querySelector(".input-chip img")).not.toBeNull());
    type("이거");
    expect(document.querySelector(".input-chip img")).toBeNull();
    api.emit({ channel: "ui:open", target: "newConversation" });
    fireEvent.click(await screen.findByText("멈추고 시작"));
    await screen.findByTestId("persona-sheet");
    expect(api.send).not.toHaveBeenCalled();
    expect(textarea().value).toBe("이거");
    const chip = document.querySelector(".input-chip.ready");
    expect(chip?.querySelector("img")?.getAttribute("src")).toBe("data:,");
    expect(chip?.textContent).toContain("붙여넣은 그림");
    // 돌아온 칩은 다음 보내기에 같은 id로 실린다
    api.emit({ channel: "window:state", state: { ...baseState, busy: false } });
    fireEvent.click(within(screen.getByTestId("persona-sheet")).getByRole("button", { name: "닫기" }));
    fireEvent.keyDown(textarea(), { key: "Enter" });
    await waitFor(() => expect(api.send).toHaveBeenCalledWith("이거", [], ["id1"]));
  });

  it("되돌릴 그림이 5장 제한을 넘으면 넘는 것은 칩으로 달지 않고 몇 장인지 알린다", async () => {
    let next = 0;
    const prepareAttachment = vi.fn(async () => ({ ...ready, id: `id${next++}` }));
    const api = setup({ busy: true }, { prepareAttachment });
    fireEvent.paste(textarea(), { clipboardData: { files: [image(), image(), image(), image(), image()], getData: () => "" } });
    await waitFor(() => expect(document.querySelectorAll(".input-chip.ready").length).toBe(5));
    type("많이");
    fireEvent.paste(textarea(), { clipboardData: { files: [image()], getData: () => "" } });
    await waitFor(() => expect(document.querySelectorAll(".input-chip.ready").length).toBe(1));
    api.emit({ channel: "ui:open", target: "newConversation" });
    fireEvent.click(await screen.findByText("멈추고 시작"));
    await screen.findByTestId("persona-sheet");
    expect(document.querySelectorAll(".input-chip.ready").length).toBe(5);
    expect(screen.getByText("그림 1장은 5장 제한을 넘어 되돌리지 못했어요. 다시 붙여 주세요")).toBeTruthy();
  });

  it("응답 중에 붙인 그림은 대기했다가 턴이 끝나면 보낸다", async () => {
    const api = setup({ busy: true }, { prepareAttachment: vi.fn(async () => ready) });
    fireEvent.paste(textarea(), { clipboardData: { files: [image()], getData: () => "" } });
    await waitFor(() => expect(document.querySelector(".input-chip img")).not.toBeNull());
    type("이거");
    expect(api.send).not.toHaveBeenCalled();
    event(api, turnResult);
    expect(api.send).toHaveBeenCalledWith("이거", [], ["id1"]);
  });

  it("응답 중에 그림만 대기시키면 대기 칩에 그림 장수를 보인다", async () => {
    setup({ busy: true }, { prepareAttachment: vi.fn(async () => ready) });
    fireEvent.paste(textarea(), { clipboardData: { files: [image()], getData: () => "" } });
    await waitFor(() => expect(document.querySelector(".input-chip img")).not.toBeNull());
    fireEvent.keyDown(textarea(), { key: "Enter" });
    expect(document.querySelector(".input-chip.queued")?.textContent).toContain("그림 1장");
  });

  it("같은 경로의 썸네일은 한 번만 읽는다", async () => {
    const attachmentThumb = vi.fn(async () => "data:image/png;base64,AA");
    const api = setup({}, { attachmentThumb });
    const user = (id: string) => ({ type: "user" as const, id, at: "t", text: id, source: "human" as const, images: ["/a.png"] });
    event(api, { type: "history", entries: [user("u1"), user("u2")] });
    await waitFor(() => expect(document.querySelectorAll(".message.user img").length).toBe(2));
    expect(attachmentThumb).toHaveBeenCalledTimes(1);
    expect(attachmentThumb).toHaveBeenCalledWith("/a.png");
  });
});

describe("ChatWindow 언어", () => {
  it("창이 열린 동안 언어가 바뀌면 메뉴 줄·입력창·권한 모드 설명을 다시 그린다", async () => {
    const api = fakeApi();
    render(<ChatWindow api={api} />);
    api.emit({ channel: "window:state", state: baseState });
    fireEvent.click(screen.getByTestId("mode-button"));
    expect(screen.getByRole("button", { name: "이전 세션" })).toBeTruthy();
    api.emit({ channel: "settings:changed", settings: { ...settings, language: "en" } });
    expect(screen.getByRole("button", { name: "Past sessions" })).toBeTruthy();
    expect(screen.getByPlaceholderText("Type a message")).toBeTruthy();
    expect(screen.getByText("Ask before risky tools")).toBeTruthy();
    api.emit({ channel: "settings:changed", settings });
    expect(screen.getByRole("button", { name: "이전 세션" })).toBeTruthy();
    expect(screen.getByText("위험한 도구는 매번 묻기")).toBeTruthy();
    await act(async () => {});
  });
});

describe("ChatWindow 이미 생긴 줄의 언어", () => {
  const toEnglish = (api: FakeApi): void => api.emit({ channel: "settings:changed", settings: { ...settings, language: "en" } });

  const open = (overrides: Partial<AppApi> = {}): FakeApi => {
    const api = fakeApi(overrides);
    render(<ChatWindow api={api} />);
    api.emit({ channel: "window:state", state: baseState });
    return api;
  };

  const drop = (file: File): void => {
    const box = document.querySelector(".input-box");
    if (box === null) throw new Error("입력창이 없다");
    fireEvent.drop(box, { dataTransfer: { files: [file] } });
  };

  it("첫 인사 실패 경고의 본문과 버튼이 함께 바뀐다", async () => {
    const api = open();
    api.emit({ channel: "greeting:failed" });
    expect(screen.getByRole("alert").textContent).toContain("첫 인사를 받지 못했어요");
    toEnglish(api);
    expect(screen.getByRole("alert").textContent).toBe("No greeting receivedRetry");
    await act(async () => {});
  });

  it("오류 문구 없는 턴 실패 경고가 바뀐다", async () => {
    const api = open();
    api.emit({
      channel: "session:event",
      event: { type: "turn_result", isError: true, usage: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 }, model: "m", costUsd: 0, totalCostUsd: 0 },
    });
    toEnglish(api);
    expect(screen.getByRole("alert").textContent).toContain("Response failed");
    await act(async () => {});
  });

  it("너무 큰 그림 칩의 이름과 사유가 바뀐다", async () => {
    const api = open();
    const file = new File(["x"], "image.png", { type: "image/png" });
    Object.defineProperty(file, "size", { value: 21 * 1024 * 1024 });
    const box = screen.getByPlaceholderText("메시지를 입력하세요");
    fireEvent.paste(box, { clipboardData: { getData: () => "", files: [file] } });
    await screen.findByText("그림이 너무 커요");
    toEnglish(api);
    expect(screen.getByText("Image is too large")).toBeTruthy();
    expect(screen.getByText("Pasted image")).toBeTruthy();
  });

  it("읽지 못한 그림 칩의 사유가 바뀐다", async () => {
    const api = open({ prepareAttachment: async () => { throw new Error("x"); } });
    drop(new File(["x"], "a.png", { type: "image/png" }));
    await screen.findByText("읽을 수 없는 그림이에요");
    toEnglish(api);
    expect(screen.getByText("Unreadable image")).toBeTruthy();
  });
});
