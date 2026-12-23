// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ManageWindow } from "../src/gui/renderer/manage/ManageWindow.js";
import { setLanguage, t } from "../src/gui/renderer/messages.js";
import type { AppApi, MainToRenderer, ManageState, RulebookFiles, RulebookSaveResult } from "../src/gui/shared/ipc.js";
import { SHORTCUT_ACTIONS, effectiveShortcuts } from "../src/gui/shared/shortcuts.js";

afterEach(() => {
  cleanup();
  setLanguage("ko");
});

function baseState(over: Partial<ManageState> = {}): ManageState {
  const table = effectiveShortcuts();
  return {
    section: "harness:rulebook",
    keys: { api: { registered: true }, admin: { registered: false } },
    general: {
      permissionMode: "default",
      showThinking: true,
      theme: "system",
      uiLanguage: "system",
      rulebookNames: ["AGENTS.md", "CLAUDE.md"],
      holidays: [],
    },
    prices: [],
    startingCredit: { usd: 0 },
    sync: { state: "disabled" },
    shortcuts: SHORTCUT_ACTIONS.map((spec) => ({
      action: spec.action,
      key: table[spec.action],
      defaultKey: spec.defaultKey,
      fixed: spec.fixed,
    })),
    importPending: 0,
    ...over,
  };
}

const FILES: RulebookFiles = {
  projects: [
    { path: "/w/a", label: "a" },
    { path: "/w/b", label: "b" },
  ],
  selected: "/w/a",
  files: [
    { path: "/c/harness/AGENTS.md", display: "~/c/harness/AGENTS.md", kind: "global", empty: false },
    { path: "/w/a/AGENTS.md", display: "~/a/AGENTS.md", kind: "project", empty: false },
  ],
};

type Fake = AppApi & { emit(message: MainToRenderer): void };

function fakeApi(state: ManageState, over: Partial<AppApi> = {}): Fake {
  const listeners = new Set<(message: MainToRenderer) => void>();
  const emit = (message: MainToRenderer) => {
    for (const listener of listeners) listener(message);
  };
  const api: Partial<Fake> = {
    on: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    ready: vi.fn(async () => emit({ channel: "manage:state", state })),
    setManageSection: vi.fn(async () => undefined),
    readRulebook: vi.fn(async () => ({ text: "# 처음", version: "v0" })),
    saveRulebook: vi.fn(async (text: string) => ({ ok: true as const, version: `v:${text}` })),
    rulebookFiles: vi.fn(async () => FILES),
    openRulebookFile: vi.fn(async () => true),
    setManageDirty: vi.fn(async () => undefined),
    closeManage: vi.fn(async () => undefined),
    emit,
    ...over,
  };
  return api as Fake;
}

async function renderWindow(over: Partial<AppApi> = {}, state = baseState()) {
  const api = fakeApi(state, over);
  render(<ManageWindow api={api} />);
  await act(async () => {});
  return api;
}

const editor = (): HTMLTextAreaElement => screen.getByRole("textbox", { name: t("rulebookEditorLabel") });

async function type(text: string): Promise<void> {
  await act(async () => {
    fireEvent.change(editor(), { target: { value: text } });
  });
}

async function click(name: string): Promise<void> {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
}

const saveButton = (): HTMLButtonElement => screen.getByRole("button", { name: new RegExp(`^${t("manageSave")}`) });

describe("룰북 편집·저장", () => {
  it("읽은 글을 보이고, 고치면 '저장 안 됨', 저장하면 마지막 version을 바탕으로 보내고 '저장됨'", async () => {
    const api = await renderWindow();
    expect(editor().value).toBe("# 처음");
    await type("# 둘");
    expect(screen.getByText(t("rulebookUnsaved"))).toBeTruthy();
    expect(api.setManageDirty).toHaveBeenLastCalledWith(true);
    await act(async () => fireEvent.click(saveButton()));
    expect(api.saveRulebook).toHaveBeenCalledWith("# 둘", "v0", false);
    expect(screen.getByText(t("rulebookSaved"))).toBeTruthy();
    expect(api.setManageDirty).toHaveBeenLastCalledWith(false);
    // 연속 저장의 바탕은 마지막으로 저장한 version
    await type("# 셋");
    await act(async () => fireEvent.click(saveButton()));
    expect(api.saveRulebook).toHaveBeenLastCalledWith("# 셋", "v:# 둘", false);
  });

  it("저장 중에는 저장 버튼을 막는다", async () => {
    let finish: (() => void) | undefined;
    const api = await renderWindow({
      saveRulebook: vi.fn(
        () =>
          new Promise<RulebookSaveResult>((resolve) => {
            finish = () => resolve({ ok: true, version: "v1" });
          }),
      ),
    });
    await type("x");
    await act(async () => fireEvent.click(saveButton()));
    expect(saveButton().disabled).toBe(true);
    await act(async () => fireEvent.click(saveButton()));
    expect(api.saveRulebook).toHaveBeenCalledTimes(1);
    await act(async () => finish?.());
    expect(saveButton().disabled).toBe(false);
  });

  it("빈 글도 저장한다", async () => {
    const api = await renderWindow();
    await type("");
    await act(async () => fireEvent.click(saveButton()));
    expect(api.saveRulebook).toHaveBeenCalledWith("", "v0", false);
  });

  it("너무 크면 '1MB 넘음', 쓰기 실패면 '저장 실패'이고 편집을 둔다", async () => {
    const save = vi.fn(async (): Promise<RulebookSaveResult> => ({ ok: false, reason: "tooLarge" }));
    await renderWindow({ saveRulebook: save });
    await type("큼");
    await act(async () => fireEvent.click(saveButton()));
    expect(screen.getByText(t("rulebookTooLarge"))).toBeTruthy();
    save.mockImplementation(async () => ({ ok: false, reason: "write" }));
    await act(async () => fireEvent.click(saveButton()));
    expect(screen.getByText(t("manageFailed"))).toBeTruthy();
    expect(editor().value).toBe("큼");
  });

  it("충돌이면 시트: 덮어쓰기는 force, 다시 읽기는 디스크 글로 바꾼다", async () => {
    const save = vi.fn(async (_text: string, _base: string, force: boolean) =>
      force ? { ok: true as const, version: "v2" } : { ok: false as const, reason: "conflict" as const },
    );
    const read = vi.fn(async () => ({ text: "# 처음", version: "v0" }));
    const api = await renderWindow({ saveRulebook: save, readRulebook: read });
    await type("내 편집");
    await act(async () => fireEvent.click(saveButton()));
    const sheet = screen.getByRole("alertdialog", { name: t("rulebookConflict") });
    await act(async () => fireEvent.click(within(sheet).getByRole("button", { name: t("rulebookOverwrite") })));
    expect(api.saveRulebook).toHaveBeenLastCalledWith("내 편집", "v0", true);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.getByText(t("rulebookSaved"))).toBeTruthy();

    await type("또 편집");
    await act(async () => fireEvent.click(saveButton()));
    read.mockImplementation(async () => ({ text: "다른 곳", version: "v9" }));
    await click(t("rulebookReload"));
    expect(editor().value).toBe("다른 곳");
    expect(screen.queryByText(t("rulebookUnsaved"))).toBeNull();
    await type("다른 곳 + 나");
    save.mockImplementation(async () => ({ ok: true as const, version: "v10" }));
    await act(async () => fireEvent.click(saveButton()));
    expect(api.saveRulebook).toHaveBeenLastCalledWith("다른 곳 + 나", "v9", false);
  });

  it("충돌 시트의 취소는 편집을 둔다", async () => {
    await renderWindow({ saveRulebook: vi.fn(async () => ({ ok: false as const, reason: "conflict" as const })) });
    await type("내 편집");
    await act(async () => fireEvent.click(saveButton()));
    await click(t("manageCancel"));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(editor().value).toBe("내 편집");
  });

  it("읽기 실패면 편집칸 대신 '룰북을 읽지 못함'과 다시 시도", async () => {
    const read = vi.fn(async (): Promise<{ error: "read" } | { text: string; version: string }> => ({ error: "read" }));
    await renderWindow({ readRulebook: read });
    expect(screen.getByText(t("rulebookReadFailed"))).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: t("rulebookEditorLabel") })).toBeNull();
    read.mockImplementation(async () => ({ text: "되찾음", version: "v1" }));
    await click(t("rulebookRetry"));
    expect(editor().value).toBe("되찾음");
  });

  it("모두 CRLF인 룰북은 고치지 않으면 저장 안 됨이 아니고, 저장할 때 CRLF로 되돌린다", async () => {
    const api = await renderWindow({ readRulebook: vi.fn(async () => ({ text: "하나\r\n둘\r\n", version: "v0" })) });
    expect(screen.queryByText(t("rulebookUnsaved"))).toBeNull();
    await type("하나\n둘\n셋\n");
    await act(async () => fireEvent.click(saveButton()));
    expect(api.saveRulebook).toHaveBeenCalledWith("하나\r\n둘\r\n셋\r\n", "v0", false);
    expect(screen.queryByText(t("rulebookUnsaved"))).toBeNull();
  });

  it("화면을 떠난 뒤 온 저장 응답은 읽는 파일 목록을 다시 부르지 않는다(열기 허용 목록이 옛 프로젝트로 바뀌지 않게)", async () => {
    let finish: ((result: RulebookSaveResult) => void) | undefined;
    const api = await renderWindow({
      saveRulebook: vi.fn(() => new Promise<RulebookSaveResult>((resolve) => { finish = resolve; })),
    });
    await type("고침");
    await act(async () => fireEvent.click(saveButton()));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: t("manageNavGeneral") })));
    await click(t("manageDiscard"));
    const before = vi.mocked(api.rulebookFiles).mock.calls.length;
    await act(async () => finish?.({ ok: true, version: "v1" }));
    expect(vi.mocked(api.rulebookFiles).mock.calls.length).toBe(before);
  });

  it("미리보기는 마크다운으로 그린다", async () => {
    await renderWindow();
    await act(async () => fireEvent.click(screen.getByRole("radio", { name: t("rulebookPreview") })));
    expect(screen.getByRole("heading", { name: "처음" })).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: t("rulebookEditorLabel") })).toBeNull();
  });

  it("⌘S로 저장한다", async () => {
    const api = await renderWindow();
    await type("단축키");
    await act(async () => {
      fireEvent.keyDown(window, { key: "s", code: "KeyS", metaKey: true });
    });
    expect(api.saveRulebook).toHaveBeenCalledWith("단축키", "v0", false);
  });

  it("메뉴 단축키가 ⌘S를 쓰면 화면은 ⌘S를 받지 않는다(버튼만)", async () => {
    const state = baseState();
    state.shortcuts = state.shortcuts.map((row) => (row.action === "find" ? { ...row, key: "CmdOrCtrl+S" } : row));
    const api = await renderWindow({}, state);
    await type("단축키");
    await act(async () => {
      fireEvent.keyDown(window, { key: "s", code: "KeyS", metaKey: true });
    });
    expect(api.saveRulebook).not.toHaveBeenCalled();
  });
});

describe("읽는 파일", () => {
  it("읽는 순서대로 번호와 경로, 고른 프로젝트를 바꾸면 그 목록을 읽는다", async () => {
    const api = await renderWindow();
    const list = screen.getByRole("list", { name: t("rulebookFilesTitle") });
    const rows = within(list).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).getByText(t("rulebookGlobal"))).toBeTruthy();
    expect(within(rows[1]!).getByText("~/a/AGENTS.md")).toBeTruthy();
    await act(async () => {
      fireEvent.change(screen.getByRole("combobox", { name: t("rulebookProject") }), { target: { value: "/w/b" } });
    });
    expect(api.rulebookFiles).toHaveBeenLastCalledWith("/w/b");
  });

  it("최근 프로젝트가 없으면 고르기 대신 '최근 프로젝트 없음', 전역이 비었으면 '(비어 있음)'", async () => {
    await renderWindow({
      rulebookFiles: vi.fn(async () => ({
        projects: [],
        files: [{ path: "/c/harness/AGENTS.md", display: "~/c/harness/AGENTS.md", kind: "global" as const, empty: true }],
      })),
    });
    expect(screen.getByText(t("rulebookNoProjects"))).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: t("rulebookProject") })).toBeNull();
    expect(screen.getByText(t("rulebookEmpty"))).toBeTruthy();
  });

  it("목록 실패면 '목록을 읽지 못함'", async () => {
    await renderWindow({ rulebookFiles: vi.fn(async () => ({ error: "read" as const })) });
    expect(screen.getByText(t("rulebookFilesFailed"))).toBeTruthy();
  });

  it("열기는 그 경로로 부르고, 실패하면 그 줄 옆 '열지 못함'", async () => {
    const open = vi.fn(async () => false);
    await renderWindow({ openRulebookFile: open });
    await click(t("rulebookOpenFile", { path: "~/a/AGENTS.md" }));
    expect(open).toHaveBeenCalledWith("/w/a/AGENTS.md");
    const rows = within(screen.getByRole("list", { name: t("rulebookFilesTitle") })).getAllByRole("listitem");
    expect(within(rows[1]!).getByText(t("rulebookOpenFailed"))).toBeTruthy();
    expect(within(rows[0]!).queryByText(t("rulebookOpenFailed"))).toBeNull();
  });

  it("저장하면 목록을 다시 읽는다(전역의 비어 있음이 바뀔 수 있다)", async () => {
    const api = await renderWindow();
    const before = vi.mocked(api.rulebookFiles).mock.calls.length;
    await type("새 글");
    await act(async () => fireEvent.click(saveButton()));
    expect(vi.mocked(api.rulebookFiles).mock.calls.length).toBe(before + 1);
    expect(api.rulebookFiles).toHaveBeenLastCalledWith("/w/a");
  });
});

describe("저장 안 한 편집", () => {
  const otherNav = () => screen.getByRole("button", { name: t("manageNavGeneral") });

  it("고친 것이 없으면 시트 없이 옮긴다", async () => {
    await renderWindow();
    await act(async () => fireEvent.click(otherNav()));
    expect(screen.getByRole("heading", { name: t("generalTitle") })).toBeTruthy();
  });

  it("다른 항목으로 가면 시트: 취소는 머물고, 버리기는 옮긴다", async () => {
    const api = await renderWindow();
    await type("고침");
    await act(async () => fireEvent.click(otherNav()));
    expect(screen.getByRole("alertdialog", { name: t("manageUnsaved") })).toBeTruthy();
    await click(t("manageCancel"));
    expect(editor().value).toBe("고침");
    expect(api.setManageSection).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(otherNav()));
    await click(t("manageDiscard"));
    expect(screen.getByRole("heading", { name: t("generalTitle") })).toBeTruthy();
    expect(api.setManageSection).toHaveBeenCalledWith("settings:general");
    expect(api.setManageDirty).toHaveBeenLastCalledWith(false);
  });

  it("시트의 저장이 성공하면 옮기고, 충돌이면 옮기지 않는다", async () => {
    const save = vi.fn(async (): Promise<RulebookSaveResult> => ({ ok: false, reason: "conflict" }));
    const api = await renderWindow({ saveRulebook: save });
    await type("고침");
    await act(async () => fireEvent.click(otherNav()));
    await act(async () =>
      fireEvent.click(within(screen.getByRole("alertdialog", { name: t("manageUnsaved") })).getByRole("button", { name: t("manageSave") })),
    );
    expect(screen.getByRole("alertdialog", { name: t("rulebookConflict") })).toBeTruthy();
    expect(api.setManageSection).not.toHaveBeenCalled();
    await click(t("manageCancel"));

    save.mockImplementation(async () => ({ ok: true, version: "v1" }));
    await act(async () => fireEvent.click(otherNav()));
    await act(async () =>
      fireEvent.click(within(screen.getByRole("alertdialog", { name: t("manageUnsaved") })).getByRole("button", { name: t("manageSave") })),
    );
    expect(api.saveRulebook).toHaveBeenLastCalledWith("고침", "v0", false);
    expect(screen.getByRole("heading", { name: t("generalTitle") })).toBeTruthy();
  });

  it("manage:navigate도 같은 시트를 거친다", async () => {
    const api = await renderWindow();
    await type("고침");
    await act(async () => api.emit({ channel: "manage:navigate", section: "settings:keys" }));
    expect(screen.getByRole("alertdialog", { name: t("manageUnsaved") })).toBeTruthy();
    await click(t("manageDiscard"));
    expect(screen.getByRole("heading", { name: t("keysTitle") })).toBeTruthy();
  });

  it("닫기 요청: 고친 것이 있으면 시트 뒤 closeManage, 없으면 바로", async () => {
    const api = await renderWindow();
    await act(async () => api.emit({ channel: "manage:closeRequested" }));
    expect(api.closeManage).toHaveBeenCalledTimes(1);
    await type("고침");
    await act(async () => api.emit({ channel: "manage:closeRequested" }));
    expect(api.closeManage).toHaveBeenCalledTimes(1);
    await click(t("manageDiscard"));
    expect(api.closeManage).toHaveBeenCalledTimes(2);
  });
});

describe("리뷰 수정", () => {
  const otherNav = () => screen.getByRole("button", { name: t("manageNavGeneral") });
  const leaveSave = () =>
    within(screen.getByRole("alertdialog", { name: t("manageUnsaved") })).getByRole("button", { name: t("manageSave") });
  const metaS = (over: Partial<KeyboardEventInit> = {}) =>
    fireEvent.keyDown(window, { key: "s", code: "KeyS", metaKey: true, ...over });

  /** 끝을 밖에서 정하는 저장 */
  function deferredSave() {
    const finishers: ((result: RulebookSaveResult) => void)[] = [];
    const save = vi.fn((text: string) => new Promise<RulebookSaveResult>((resolve) => { finishers.push(resolve); void text; }));
    return { save, finish: (result: RulebookSaveResult) => finishers.shift()?.(result) };
  }

  it("I2: 닫기 요청을 받으면 바뀌지 않았어도 지금 편집 여부를 다시 알린다(main이 화면 답으로 본다)", async () => {
    const api = await renderWindow();
    await type("고침");
    const before = vi.mocked(api.setManageDirty).mock.calls.length;
    await act(async () => api.emit({ channel: "manage:closeRequested" }));
    expect(vi.mocked(api.setManageDirty).mock.calls.length).toBe(before + 1);
    expect(api.setManageDirty).toHaveBeenLastCalledWith(true);
  });

  it("M1: Ctrl+S는 저장하지 않는다", async () => {
    const api = await renderWindow();
    await type("x");
    await act(async () => metaS({ metaKey: false, ctrlKey: true }));
    expect(api.saveRulebook).not.toHaveBeenCalled();
  });

  it("M2: 화면이 받는 동작(권한 모드 바꾸기)에 ⌘S를 줘도 관리 창 ⌘S는 저장한다", async () => {
    const state = baseState();
    state.shortcuts = state.shortcuts.map((row) => (row.action === "cyclePermissionMode" ? { ...row, key: "CmdOrCtrl+S" } : row));
    const api = await renderWindow({}, state);
    await type("x");
    await act(async () => metaS());
    expect(api.saveRulebook).toHaveBeenCalledWith("x", "v0", false);
  });

  it("M5: 저장 중에 시트의 저장을 누르면 진행 중인 저장을 기다려 그 결과로 옮긴다", async () => {
    const { save, finish } = deferredSave();
    const api = await renderWindow({ saveRulebook: save });
    await type("고침");
    await act(async () => fireEvent.click(saveButton()));
    await act(async () => fireEvent.click(otherNav()));
    await act(async () => fireEvent.click(leaveSave()));
    expect(api.saveRulebook).toHaveBeenCalledTimes(1);
    await act(async () => finish({ ok: true, version: "v1" }));
    expect(screen.getByRole("heading", { name: t("generalTitle") })).toBeTruthy();
  });

  it("M6: 저장 중에 더 친 글은 저장 뒤에도 '저장 안 됨'", async () => {
    const { save, finish } = deferredSave();
    await renderWindow({ saveRulebook: save });
    await type("하나");
    await act(async () => fireEvent.click(saveButton()));
    await type("하나 둘");
    await act(async () => finish({ ok: true, version: "v1" }));
    expect(screen.getByText(t("rulebookUnsaved"))).toBeTruthy();
  });

  it("M6: IME 조합 중이거나 충돌 시트가 떠 있으면 ⌘S를 무시한다", async () => {
    const save = vi.fn(async (): Promise<RulebookSaveResult> => ({ ok: false, reason: "conflict" }));
    const api = await renderWindow({ saveRulebook: save });
    await type("x");
    await act(async () => metaS({ isComposing: true }));
    expect(api.saveRulebook).not.toHaveBeenCalled();
    await act(async () => metaS());
    expect(api.saveRulebook).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("alertdialog", { name: t("rulebookConflict") })).toBeTruthy();
    await act(async () => metaS());
    expect(api.saveRulebook).toHaveBeenCalledTimes(1);
  });

  it("M6: 시트의 저장이 쓰기 실패면 옮기지 않는다", async () => {
    const api = await renderWindow({ saveRulebook: vi.fn(async (): Promise<RulebookSaveResult> => ({ ok: false, reason: "write" })) });
    await type("고침");
    await act(async () => fireEvent.click(otherNav()));
    await act(async () => fireEvent.click(leaveSave()));
    expect(api.setManageSection).not.toHaveBeenCalled();
    expect(screen.getByText(t("manageFailed"))).toBeTruthy();
    expect(editor().value).toBe("고침");
  });

  it("M4: 앱 종료가 시작되면 편집칸을 읽기 전용으로 둔다", async () => {
    const api = await renderWindow();
    await act(async () => api.emit({ channel: "manage:quitting" }));
    expect(editor().readOnly).toBe(true);
  });
});
