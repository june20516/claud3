// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { setLanguage } from "../src/gui/renderer/messages.js";
import { StartWindow } from "../src/gui/renderer/start/StartWindow.js";
import type { AppApi, MainToRenderer, RecentProject, WindowState } from "../src/gui/shared/ipc.js";
import { effectiveShortcuts } from "../src/gui/shared/shortcuts.js";
import { fakeManageApi } from "./fakeManageApi.js";

afterEach(() => {
  cleanup();
  setLanguage("ko");
});

const baseState: WindowState = {
  windowId: 1,
  cwd: "/Users/me",
  cwdLabel: "~",
  persona: { name: "", displayName: "", summary: "", color: "", face: "" },
  mode: "default",
  phase: "startup",
  migrating: false,
  busy: false,
};

const projects: RecentProject[] = [
  { path: "/Users/me/work/alpha", label: "alpha", pathLabel: "~/work/alpha", lastUsedAt: "2026-12-16T09:30:00.000Z", lastPersona: "mio", missing: false },
  { path: "/Users/me/gone", label: "gone", pathLabel: "~/gone", lastUsedAt: "2026-12-01T09:30:00.000Z", missing: true },
];

interface FakeApi extends AppApi {
  emit(message: MainToRenderer): void;
}

function fakeApi(overrides: Partial<AppApi> = {}): FakeApi {
  const listeners = new Set<(message: MainToRenderer) => void>();
  const stub = <R,>(result: R) => vi.fn(async (..._args: unknown[]) => result);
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
    ready: stub(undefined),
    send: stub(undefined),
    interrupt: stub(undefined),
    compact: stub(undefined),
    setMode: stub(undefined),
    setModel: stub(undefined),
    listModels: stub([]),
    runCommand: stub(undefined),
    answerPermission: stub(undefined),
    answerQuestion: stub(undefined),
    listSessions: stub([]),
    listPersonas: stub([]),
    newConversation: stub(undefined),
    continueWithPersona: stub(undefined),
    resolveCarryFailure: stub(undefined),
    retryGreeting: stub(undefined),
    prepareAttachment: stub({ ok: false, name: "", reason: "" }),
    attachmentThumb: stub(undefined),
    openSession: stub(undefined),
    readHistory: stub([]),
    appendHistory: stub(undefined),
    listRecentProjects: stub(projects),
    openProject: stub(undefined),
    removeRecentProject: stub(undefined),
    retryApiKey: stub(undefined),
    setPanels: stub(undefined),
    findInPage: stub(undefined),
    stopFindInPage: stub(undefined),
    listDir: stub({ entries: [], more: 0 }),
    readFile: stub({ kind: "error", reason: "unreadable" }),
    openPath: stub(false),
    revealPath: stub(false),
    pathsExist: stub([]),
    costDetail: stub({ sessionUsd: 0, today: { usd: 0 }, month: { usd: 0 }, startingCreditUsd: 0, remainingUsd: 0, remainingConfirmed: false, syncState: "disabled", rows: [], readFailed: false }),
    setStartingCredit: stub({ ok: true }),
    ...fakeManageApi(),
    pathForFile: () => "/p",
    ...overrides,
  };
}

function setup(state: Partial<WindowState> = {}, overrides: Partial<AppApi> = {}) {
  const api = fakeApi(overrides);
  const view = render(<StartWindow api={api} />);
  api.emit({ channel: "window:state", state: { ...baseState, ...state } });
  return { api, view };
}

describe("StartWindow", () => {
  it("마운트하면 ready를 부르고, loading이면 시작 중 문구를 보인다", () => {
    const { api } = setup({ phase: "loading" });
    expect(api.ready).toHaveBeenCalledTimes(1);
    expect(screen.getByText("시작하는 중이에요")).toBeTruthy();
  });

  it("최근 프로젝트의 이름·~ 경로·마지막 인격을 보이고, 항목 메뉴 목록에서 빼기는 removeRecentProject를 부른 뒤 목록을 다시 읽는다", async () => {
    const { api } = setup();
    await screen.findByText("alpha");
    expect(screen.getByText("~/work/alpha")).toBeTruthy();
    expect(screen.getByText("mio")).toBeTruthy();
    const menus = screen.getAllByRole("button", { name: "항목 메뉴" });
    fireEvent.click(menus[0] as HTMLElement);
    fireEvent.click(screen.getByRole("button", { name: "목록에서 빼기" }));
    await waitFor(() => expect(api.removeRecentProject).toHaveBeenCalledWith("/Users/me/work/alpha"));
    await waitFor(() => expect(api.listRecentProjects).toHaveBeenCalledTimes(2));
  });

  it("항목을 고르면 openProject(path), 없어진 폴더는 흐리게 두고 고르면 문구만 보인다", async () => {
    const { api } = setup();
    fireEvent.click(await screen.findByText("alpha"));
    expect(api.openProject).toHaveBeenCalledWith("/Users/me/work/alpha");
    const gone = screen.getByText("gone").closest("li");
    expect(gone?.className).toContain("missing");
    fireEvent.click(screen.getByText("gone"));
    expect(screen.getByText("폴더를 찾을 수 없어요")).toBeTruthy();
    expect(api.openProject).toHaveBeenCalledTimes(1);
  });

  it("폴더 열기…는 인자 없이 openProject를, 폴더를 끌어 놓으면 openProject(pathForFile(file))를 부른다", async () => {
    const { api, view } = setup();
    await screen.findByText("alpha");
    fireEvent.click(screen.getByRole("button", { name: "폴더 열기…" }));
    expect(api.openProject).toHaveBeenCalledWith();
    const file = new File([""], "p");
    const root = view.container.firstElementChild as HTMLElement;
    fireEvent.dragOver(root, { dataTransfer: { files: [file] } });
    fireEvent.drop(root, { dataTransfer: { files: [file] } });
    expect(api.openProject).toHaveBeenLastCalledWith("/p");
  });

  it("인격이 없으면 만들기 안내를 보이고, 만들기는 runCommand(/persona-create), 질문은 카드로, 출력은 아래 글로", async () => {
    const { api } = setup({ phase: "empty" });
    expect(screen.getByText("함께할 인격을 먼저 만들어요")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "만들기" }));
    expect(api.runCommand).toHaveBeenCalledWith("/persona-create");
    api.emit({
      channel: "question:request",
      id: 3,
      request: {
        source: "command",
        questions: [{ question: "참고할 캐릭터가 있나요?", header: "참고 자료", options: [{ label: "없음", description: "" }], multiSelect: false }],
      },
    });
    expect(screen.getByText("참고할 캐릭터가 있나요?")).toBeTruthy();
    api.emit({ channel: "command:print", text: "조사하는 중" });
    expect(screen.getByText("조사하는 중")).toBeTruthy();
    fireEvent.click(screen.getByText("없음"));
    await waitFor(() => expect(api.answerQuestion).toHaveBeenCalledWith(3, { "참고할 캐릭터가 있나요?": "없음" }));
    expect(screen.queryByText("참고할 캐릭터가 있나요?")).toBeNull();
  });

  it("request:cancel이 오면 그 질문 카드를 지운다", () => {
    const { api } = setup({ phase: "empty" });
    api.emit({
      channel: "question:request",
      id: 4,
      request: { source: "command", questions: [{ question: "이름은?", header: "", options: [], multiSelect: false }] },
    });
    expect(screen.getByText("이름은?")).toBeTruthy();
    api.emit({ channel: "request:cancel", id: 4 });
    expect(screen.queryByText("이름은?")).toBeNull();
  });

  it("API 키가 없으면 키체인 등록 안내와 다시 확인(retryApiKey)을 보이고, 키처럼 보이는 값은 없다", async () => {
    const { api, view } = setup({
      phase: "error",
      errorKind: "apiKey",
      errorMessage: "macOS 키체인에서 API 키(서비스 이름 'anthropic-api')를 찾을 수 없습니다.\n다음 명령으로 등록한 뒤 다시 실행해 주세요:",
    });
    expect(screen.getByText("macOS 키체인에서 API 키(서비스 이름 'anthropic-api')를 찾을 수 없습니다.")).toBeTruthy();
    const text = view.container.textContent ?? "";
    expect(text).toContain("security add-generic-password");
    expect(text).toContain("-s anthropic-api");
    expect(text).toContain("<키>");
    expect(text).not.toContain("sk-ant-");
    expect(screen.queryByText("alpha")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "다시 확인" }));
    await waitFor(() => expect(api.retryApiKey).toHaveBeenCalledTimes(1));
  });

  it("키와 무관한 시작 실패면 키체인 안내 없이 이유만 보이고, 다시 확인은 retryApiKey를 부른다", async () => {
    const { api, view } = setup({ phase: "error", errorMessage: "앱을 시작하지 못했습니다: EACCES" });
    expect(screen.getByText("앱을 시작하지 못했습니다: EACCES")).toBeTruthy();
    const text = view.container.textContent ?? "";
    expect(text).not.toContain("security add-generic-password");
    expect(text).not.toContain("키체인");
    fireEvent.click(screen.getByRole("button", { name: "다시 확인" }));
    await waitFor(() => expect(api.retryApiKey).toHaveBeenCalledTimes(1));
  });

  it("키 오류 화면의 키 등록은 관리 창 연동과 키를 연다", () => {
    const openManage = vi.fn(async () => {});
    const { api } = setup({}, { openManage });
    api.emit({ channel: "window:state", state: { ...baseState, phase: "error", errorKind: "apiKey", errorMessage: "키 없음" } });
    fireEvent.click(screen.getByRole("button", { name: "키 등록" }));
    expect(openManage).toHaveBeenCalledWith("settings:keys");
  });

  it("키 오류가 아닌 오류 화면에는 키 등록이 없다", () => {
    const { api } = setup();
    api.emit({ channel: "window:state", state: { ...baseState, phase: "error", errorMessage: "설정 오류" } });
    expect(screen.queryByRole("button", { name: "키 등록" })).toBeNull();
  });

  it("알림은 아래 글로 보인다", () => {
    const { api } = setup();
    api.emit({ channel: "notice", text: "아직 시작하는 중이에요. 잠시 뒤 다시 해 주세요", level: "info" });
    expect(screen.getByText("아직 시작하는 중이에요. 잠시 뒤 다시 해 주세요")).toBeTruthy();
  });
});

describe("StartWindow 언어", () => {
  it("settings:changed의 언어로 문구를 다시 그린다", () => {
    const api = fakeApi();
    render(<StartWindow api={api} />);
    api.emit({ channel: "window:state", state: baseState });
    expect(screen.getByText("최근 프로젝트")).toBeTruthy();
    api.emit({ channel: "settings:changed", settings: { showThinking: true, language: "en", shortcuts: effectiveShortcuts() } });
    expect(screen.getByText("Recent projects")).toBeTruthy();
  });
});
