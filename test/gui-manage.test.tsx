// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ManageWindow } from "../src/gui/renderer/manage/ManageWindow.js";
import { setLanguage, t } from "../src/gui/renderer/messages.js";
import type { AppApi, ManageState, MainToRenderer } from "../src/gui/shared/ipc.js";
import { SHORTCUT_ACTIONS, effectiveShortcuts } from "../src/gui/shared/shortcuts.js";

afterEach(() => {
  cleanup();
  setLanguage("ko");
});

function baseState(over: Partial<ManageState> = {}): ManageState {
  const table = effectiveShortcuts();
  return {
    section: "settings:keys",
    keys: { api: { registered: true, changedOn: "2026-12-03", check: "ok" }, admin: { registered: false } },
    general: {
      permissionMode: "default",
      showThinking: true,
      theme: "system",
      uiLanguage: "system",
      rulebookNames: ["AGENTS.md", "CLAUDE.md"],
      holidays: [],
    },
    prices: [
      {
        model: "claude-opus-5-5",
        price: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
        isDefault: true,
        defaultPrice: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
      },
    ],
    startingCredit: { usd: 120, startedOn: "2026-12-01" },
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
    saveKey: vi.fn(async () => ({ registered: true, check: "ok" as const })),
    deleteKey: vi.fn(async () => ({ registered: false })),
    checkKey: vi.fn(async () => ({ registered: true, check: "ok" as const })),
    setGeneral: vi.fn(async () => ({ ok: true as const })),
    setPrice: vi.fn(async () => ({ ok: true as const })),
    resetPrices: vi.fn(async () => ({ ok: true as const })),
    syncCost: vi.fn(async () => ({ state: "idle" as const })),
    listAppKeys: vi.fn(async () => []),
    setAppKeyId: vi.fn(async () => undefined),
    setShortcut: vi.fn(async () => ({ ok: true as const })),
    forceShortcut: vi.fn(async () => ({ ok: true as const })),
    resetShortcuts: vi.fn(async () => ({ ok: true as const })),
    setRecordingShortcut: vi.fn(async () => undefined),
    setStartingCredit: vi.fn(async () => ({ ok: true as const })),
    emit,
    ...over,
  };
  return api as Fake;
}

async function renderWindow(state: ManageState, over: Partial<AppApi> = {}) {
  const api = fakeApi(state, over);
  const view = render(<ManageWindow api={api} />);
  await act(async () => {});
  return { api, view };
}

function shortcutRow(name: string): HTMLElement {
  return screen.getByRole("button", { name: new RegExp(`^${name}`) });
}

describe("관리 창 사이드바", () => {
  it("사이드바에서 고르면 setManageSection을 부르고 그 화면을 보인다", async () => {
    const { api } = await renderWindow(baseState());
    expect(screen.getByRole("heading", { name: t("keysTitle") })).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: t("manageNavGeneral") }));
    });
    expect(api.setManageSection).toHaveBeenCalledWith("settings:general");
    expect(screen.getByRole("heading", { name: t("generalTitle") })).toBeTruthy();
  });

  it("하네스 항목은 '준비 중'", async () => {
    await renderWindow(baseState({ section: "harness:skills" }));
    expect(screen.getByRole("heading", { name: t("manageNavSkills") })).toBeTruthy();
    expect(screen.getByText(t("placeholder"))).toBeTruthy();
  });

  it("가져오기 배지는 importPending > 0일 때만", async () => {
    const { api } = await renderWindow(baseState());
    const importItem = () => screen.getByRole("button", { name: new RegExp(`^${t("manageNavImport")}`) });
    expect(within(importItem()).queryByText("2")).toBeNull();
    await act(async () => api.emit({ channel: "manage:state", state: baseState({ importPending: 2 }) }));
    expect(within(importItem()).getByText("2")).toBeTruthy();
  });

  it("↓로 다음 항목에 포커스를 옮긴다", async () => {
    await renderWindow(baseState());
    const persona = screen.getByRole("button", { name: t("manageNavPersona") });
    persona.focus();
    fireEvent.keyDown(persona, { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: t("manageNavRulebook") }));
  });
});

describe("연동과 키", () => {
  it("키 저장 뒤 입력칸이 비고 saveKey에 값이 한 번 간다", async () => {
    const { api } = await renderWindow(baseState());
    const apiCard = screen.getByRole("region", { name: t("apiKeyTitle") });
    fireEvent.click(within(apiCard).getByRole("button", { name: t("keyChange") }));
    const input = within(apiCard).getByLabelText(t("keyNewApi")) as HTMLInputElement;
    expect(input.type).toBe("password");
    fireEvent.change(input, { target: { value: "sk-ant-secret" } });
    await act(async () => {
      fireEvent.click(within(apiCard).getByRole("button", { name: t("manageSave") }));
    });
    expect(api.saveKey).toHaveBeenCalledTimes(1);
    expect(api.saveKey).toHaveBeenCalledWith("api", "sk-ant-secret");
    expect(input.value).toBe("");
    expect(within(apiCard).queryByLabelText(t("keyNewApi"))).toBeNull();
    expect(document.body.textContent).not.toContain("sk-ant-secret");
  });

  it("키체인 실패면 사전 문구를 보이고 입력칸을 둔다", async () => {
    const { api } = await renderWindow(baseState(), {
      saveKey: vi.fn(async () => ({ registered: true, error: "keychain" as const })),
    });
    const apiCard = screen.getByRole("region", { name: t("apiKeyTitle") });
    fireEvent.click(within(apiCard).getByRole("button", { name: t("keyChange") }));
    fireEvent.change(within(apiCard).getByLabelText(t("keyNewApi")), { target: { value: "x" } });
    await act(async () => {
      fireEvent.click(within(apiCard).getByRole("button", { name: t("manageSave") }));
    });
    expect(api.saveKey).toHaveBeenCalledTimes(1);
    expect(within(apiCard).getByText(t("keyErrorKeychain"))).toBeTruthy();
    expect(within(apiCard).getByLabelText(t("keyNewApi"))).toBeTruthy();
  });

  it("등록 상태·변경 날짜·연결 결과를 보인다", async () => {
    await renderWindow(baseState());
    const apiCard = screen.getByRole("region", { name: t("apiKeyTitle") });
    expect(within(apiCard).getByText(t("keyRegistered"))).toBeTruthy();
    expect(within(apiCard).getByText(t("keyCheckOk"))).toBeTruthy();
    const adminCard = screen.getByRole("region", { name: t("adminKeyTitle") });
    expect(within(adminCard).getByText(t("keyMissing"))).toBeTruthy();
    expect(within(adminCard).getByText(t("appKeyAuto"))).toBeTruthy();
  });

  it("지우기는 확인 시트를 거친다", async () => {
    const { api } = await renderWindow(baseState());
    const apiCard = screen.getByRole("region", { name: t("apiKeyTitle") });
    fireEvent.click(within(apiCard).getByRole("button", { name: t("keyDelete") }));
    const sheet = screen.getByRole("alertdialog");
    expect(within(sheet).getByText(t("keyDeleteConfirmApi"))).toBeTruthy();
    await act(async () => {
      fireEvent.click(within(sheet).getByRole("button", { name: t("keyDelete") }));
    });
    expect(api.deleteKey).toHaveBeenCalledWith("api");
  });
});

describe("일반", () => {
  it("룰북 이름 체크가 하나만 남으면 그것은 비활성", async () => {
    const general = { ...baseState().general, rulebookNames: ["CLAUDE.md"] };
    await renderWindow(baseState({ section: "settings:general", general }));
    const claude = screen.getByRole("checkbox", { name: "CLAUDE.md" }) as HTMLInputElement;
    const agents = screen.getByRole("checkbox", { name: "AGENTS.md" }) as HTMLInputElement;
    expect(claude.checked).toBe(true);
    expect(claude.disabled).toBe(true);
    expect(agents.disabled).toBe(false);
  });

  it("언어를 고르면 setGeneral에 uiLanguage가 간다", async () => {
    const { api } = await renderWindow(baseState({ section: "settings:general" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("radio", { name: t("languageEn") }));
    });
    expect(api.setGeneral).toHaveBeenCalledWith({ uiLanguage: "en" });
  });

  it("설정 파일이 깨졌으면 그 줄 아래 문구", async () => {
    await renderWindow(baseState({ section: "settings:general" }), {
      setGeneral: vi.fn(async () => ({ ok: false as const, reason: "configBroken" as const })),
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("checkbox", { name: t("generalOn") }));
    });
    expect(screen.getByText(t("configBroken"))).toBeTruthy();
  });

  it("휴가를 더하면 정렬·중복 없이 보낸다", async () => {
    const general = { ...baseState().general, holidays: ["2026-12-26"] };
    const { api } = await renderWindow(baseState({ section: "settings:general", general }));
    fireEvent.change(screen.getByLabelText(t("holidayDate")), { target: { value: "2026-12-24" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: t("holidayAdd") }));
    });
    expect(api.setGeneral).toHaveBeenCalledWith({ holidays: ["2026-12-24", "2026-12-26"] });
  });
});

describe("비용", () => {
  const priceCell = () => screen.getByLabelText(t("priceCellLabel", { model: "claude-opus-5-5", field: t("priceInput") })) as HTMLInputElement;

  it("Admin 키 미등록이면 동기화 카드가 '사용 안 함'이고 지금 동기화가 비활성", async () => {
    await renderWindow(baseState({ section: "settings:cost" }));
    const card = screen.getByRole("region", { name: t("syncTitle") });
    expect(within(card).getByText(t("syncDisabled"))).toBeTruthy();
    expect((within(card).getByRole("button", { name: t("syncNow") }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("동기화 실패면 이유를 사전 문구로 보인다", async () => {
    await renderWindow(baseState({ section: "settings:cost", sync: { state: "idle", lastError: "network" } }));
    const card = screen.getByRole("region", { name: t("syncTitle") });
    expect(within(card).getByText(t("syncFailed"))).toBeTruthy();
    expect(within(card).getByText(t("syncErrorNetwork"))).toBeTruthy();
    expect((within(card).getByRole("button", { name: t("syncNow") }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("가격 칸에 1000.5 → 오류 줄, setPrice 안 부름; ' 2 ' → setPrice(…, input 2)", async () => {
    const { api } = await renderWindow(baseState({ section: "settings:cost" }));
    fireEvent.change(priceCell(), { target: { value: "1000.5" } });
    await act(async () => {
      fireEvent.blur(priceCell());
    });
    expect(screen.getByText(t("priceInvalid"))).toBeTruthy();
    expect(api.setPrice).not.toHaveBeenCalled();

    fireEvent.change(priceCell(), { target: { value: " 2 " } });
    await act(async () => {
      fireEvent.keyDown(priceCell(), { key: "Enter" });
    });
    expect(api.setPrice).toHaveBeenCalledWith("claude-opus-5-5", { input: 2, output: 20, cacheRead: 0.2, cacheWrite: 5 });
    expect(screen.queryByText(t("priceInvalid"))).toBeNull();
  });

  it("1e3은 1000으로, -0은 0으로 받는다", async () => {
    const { api } = await renderWindow(baseState({ section: "settings:cost" }));
    fireEvent.change(priceCell(), { target: { value: "1e3" } });
    await act(async () => {
      fireEvent.blur(priceCell());
    });
    expect(api.setPrice).toHaveBeenLastCalledWith("claude-opus-5-5", expect.objectContaining({ input: 1000 }));
    fireEvent.change(priceCell(), { target: { value: "-0" } });
    await act(async () => {
      fireEvent.blur(priceCell());
    });
    const last = vi.mocked(api.setPrice).mock.lastCall?.[1];
    expect(Object.is(last?.input, 0)).toBe(true);
  });

  it("가격 칸을 비우고 나가면 원래 값으로 돌아간다", async () => {
    const { api } = await renderWindow(baseState({ section: "settings:cost" }));
    fireEvent.change(priceCell(), { target: { value: "  " } });
    await act(async () => {
      fireEvent.blur(priceCell());
    });
    expect(api.setPrice).not.toHaveBeenCalled();
    expect(priceCell().value).toBe("4.00");
  });

  it("기본값과 다른 줄은 '기본값 …' 버튼으로 되돌린다", async () => {
    const prices: ManageState["prices"] = [
      {
        model: "claude-sonnet-5-5",
        price: { input: 2.4, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
        isDefault: false,
        defaultPrice: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
      },
    ];
    const { api } = await renderWindow(baseState({ section: "settings:cost", prices }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: t("priceDefaultValue", { value: "2.00" }) }));
    });
    expect(api.setPrice).toHaveBeenCalledWith("claude-sonnet-5-5", null);
  });
});

describe("단축키", () => {
  const findName = () => t("shortcutFind");

  it("기록 시작·끝에 setRecordingShortcut(true/false)", async () => {
    const { api } = await renderWindow(baseState({ section: "settings:shortcuts" }));
    await act(async () => {
      fireEvent.click(shortcutRow(findName()));
    });
    expect(api.setRecordingShortcut).toHaveBeenLastCalledWith(true);
    expect(screen.getByText(t("shortcutRecording"))).toBeTruthy();
    await act(async () => {
      fireEvent.keyDown(shortcutRow(findName()), { key: "Escape", code: "Escape" });
    });
    expect(api.setRecordingShortcut).toHaveBeenLastCalledWith(false);
    expect(screen.queryByText(t("shortcutRecording"))).toBeNull();
    expect(api.setShortcut).not.toHaveBeenCalled();
  });

  it("단축키 줄을 누르고 ⌘K → conflict면 겹침 줄, 바꾸기 → forceShortcut", async () => {
    const { api } = await renderWindow(baseState({ section: "settings:shortcuts" }), {
      setShortcut: vi.fn(async () => ({ conflict: "openSessions" as const })),
    });
    await act(async () => {
      fireEvent.click(shortcutRow(findName()));
    });
    await act(async () => {
      fireEvent.keyDown(shortcutRow(findName()), { key: "k", code: "KeyK", metaKey: true });
    });
    expect(api.setShortcut).toHaveBeenCalledWith("find", "CmdOrCtrl+K");
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain(t("shortcutConflict", { key: "⌘K", action: t("shortcutOpenSessions") }));
    await act(async () => {
      fireEvent.click(within(alert).getByRole("button", { name: t("manageChange") }));
    });
    expect(api.forceShortcut).toHaveBeenCalledWith("find", "CmdOrCtrl+K");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("기록 중 IME 조합 키·수정키만은 무시하고 계속 기다린다", async () => {
    const { api } = await renderWindow(baseState({ section: "settings:shortcuts" }));
    await act(async () => {
      fireEvent.click(shortcutRow(findName()));
    });
    await act(async () => {
      fireEvent.keyDown(shortcutRow(findName()), { key: "Process", code: "KeyK", metaKey: true });
      fireEvent.keyDown(shortcutRow(findName()), { key: "k", code: "KeyK", metaKey: true, isComposing: true });
      fireEvent.keyDown(shortcutRow(findName()), { key: "Meta", code: "MetaLeft", metaKey: true });
      fireEvent.keyDown(shortcutRow(findName()), { key: "Shift", code: "ShiftLeft", shiftKey: true });
    });
    expect(api.setShortcut).not.toHaveBeenCalled();
    expect(screen.queryByText(t("shortcutRejected"))).toBeNull();
    expect(screen.getByText(t("shortcutRecording"))).toBeTruthy();
  });

  it("받을 수 없는 키면 '사용할 수 없는 키'", async () => {
    const { api } = await renderWindow(baseState({ section: "settings:shortcuts" }));
    await act(async () => {
      fireEvent.click(shortcutRow(findName()));
    });
    await act(async () => {
      fireEvent.keyDown(shortcutRow(findName()), { key: "q", code: "KeyQ", metaKey: true });
    });
    expect(api.setShortcut).not.toHaveBeenCalled();
    expect(screen.getByText(t("shortcutRejected"))).toBeTruthy();
  });

  it("입력창이 먼저 처리하는 키(⌘Enter)는 '사용할 수 없는 키'", async () => {
    const { api } = await renderWindow(baseState({ section: "settings:shortcuts" }));
    await act(async () => {
      fireEvent.click(shortcutRow(findName()));
    });
    await act(async () => {
      fireEvent.keyDown(shortcutRow(findName()), { key: "Enter", code: "Enter", metaKey: true });
    });
    expect(api.setShortcut).not.toHaveBeenCalled();
    expect(screen.getByText(t("shortcutRejected"))).toBeTruthy();
  });

  it("시스템 키 줄은 눌러도 기록하지 않는다", async () => {
    const { api } = await renderWindow(baseState({ section: "settings:shortcuts" }));
    const quit = shortcutRow(t("shortcutQuit"));
    expect(within(quit).getByText(t("shortcutSystem"))).toBeTruthy();
    await act(async () => {
      fireEvent.click(quit);
    });
    expect(api.setRecordingShortcut).not.toHaveBeenCalled();
    expect(screen.queryByText(t("shortcutRecording"))).toBeNull();
  });

  it("기본값과 다르면 '기본값 <키>' 버튼으로 되돌린다", async () => {
    const state = baseState({ section: "settings:shortcuts" });
    const shortcuts = state.shortcuts.map((row) => (row.action === "focusInput" ? { ...row, key: "CmdOrCtrl+J" } : row));
    const { api } = await renderWindow({ ...state, shortcuts });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: t("shortcutDefault", { key: "⌘L" }) }));
    });
    expect(api.setShortcut).toHaveBeenCalledWith("focusInput", null);
  });
});

describe("수정 라운드 1", () => {
  const never = <T,>() => new Promise<T>(() => undefined);

  it("같은 줄의 두 칸을 연달아 고치면 두 번째 저장에 첫 번째 값이 남는다", async () => {
    const { api } = await renderWindow(baseState({ section: "settings:cost" }), {
      setPrice: vi.fn(() => never<{ ok: true }>()),
    });
    const cell = (field: string) =>
      screen.getByLabelText(t("priceCellLabel", { model: "claude-opus-5-5", field })) as HTMLInputElement;
    fireEvent.change(cell(t("priceInput")), { target: { value: "3" } });
    await act(async () => { fireEvent.blur(cell(t("priceInput"))); });
    fireEvent.change(cell(t("priceOutput")), { target: { value: "15" } });
    await act(async () => { fireEvent.blur(cell(t("priceOutput"))); });
    expect(api.setPrice).toHaveBeenLastCalledWith("claude-opus-5-5", { input: 3, output: 15, cacheRead: 0.2, cacheWrite: 5 });
  });

  it("휴가 칩 두 개를 연달아 빼면 두 번째 저장에 첫 번째 빼기가 남는다", async () => {
    const general = { ...baseState().general, holidays: ["2026-12-24", "2026-12-25", "2026-12-26"] };
    const { api } = await renderWindow(baseState({ section: "settings:general", general }), {
      setGeneral: vi.fn(() => never<{ ok: true }>()),
    });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: t("holidayRemove", { date: "2026-12-24" }) })); });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: t("holidayRemove", { date: "2026-12-25" }) })); });
    expect(api.setGeneral).toHaveBeenLastCalledWith({ holidays: ["2026-12-26"] });
  });

  it("룰북을 켜면 저장된 순서를 두고 뒤에 붙이고, 목록도 저장된 순서가 먼저", async () => {
    const general = { ...baseState().general, rulebookNames: ["CLAUDE.md"] };
    const { api } = await renderWindow(baseState({ section: "settings:general", general }));
    const names = screen.getAllByRole("checkbox").map((box) => box.parentElement?.textContent).filter((text) => text?.endsWith(".md"));
    expect(names).toEqual(["CLAUDE.md", "AGENTS.md"]);
    await act(async () => { fireEvent.click(screen.getByRole("checkbox", { name: "AGENTS.md" })); });
    expect(api.setGeneral).toHaveBeenCalledWith({ rulebookNames: ["CLAUDE.md", "AGENTS.md"] });
  });

  it("setManageSection이 실패해도 같은 화면으로 오는 열기 요청을 따른다", async () => {
    const { api } = await renderWindow(baseState(), {
      setManageSection: vi.fn(async () => { throw new Error("저장 실패"); }),
    });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: t("manageNavGeneral") })); });
    expect(screen.getByRole("heading", { name: t("generalTitle") })).toBeTruthy();
    await act(async () => api.emit({ channel: "manage:navigate", section: "settings:keys" }));
    expect(screen.getByRole("heading", { name: t("keysTitle") })).toBeTruthy();
  });

  it("setManageSection이 실패한 뒤 일반 manage:state는 고른 화면을 되돌리지 않는다", async () => {
    const { api } = await renderWindow(baseState(), {
      setManageSection: vi.fn(async () => { throw new Error("저장 실패"); }),
    });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: t("manageNavGeneral") })); });
    await act(async () => api.emit({ channel: "manage:state", state: baseState({ importPending: 1 }) }));
    expect(screen.getByRole("heading", { name: t("generalTitle") })).toBeTruthy();
  });

  it("앱 키 고르기 시트는 열리면 취소에 포커스를 두고 Esc로 닫힌다", async () => {
    const keys = { api: { registered: true }, admin: { registered: true } };
    await renderWindow(baseState({ keys, sync: { state: "needsKeyChoice" } }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: t("appKeyChoose") })); });
    const sheet = screen.getByRole("dialog", { name: t("appKeyChooseTitle") });
    expect(document.activeElement).toBe(within(sheet).getByRole("button", { name: t("manageCancel") }));
    fireEvent.keyDown(document.activeElement as Element, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("수정 라운드 2", () => {
  const never = <T,>() => new Promise<T>(() => undefined);
  const sonnet = (): ManageState["prices"] => [
    {
      model: "claude-sonnet-5-5",
      price: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
      isDefault: true,
      defaultPrice: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
    },
  ];
  const cell = (field: string) =>
    screen.getByLabelText(t("priceCellLabel", { model: "claude-sonnet-5-5", field })) as HTMLInputElement;
  const edit = async (field: string, value: string) => {
    fireEvent.change(cell(field), { target: { value } });
    await act(async () => { fireEvent.blur(cell(field)); });
  };

  it("가격: 중간 상태가 와도 세 번째 수정에 앞 변경이 남는다", async () => {
    const resolvers: (() => void)[] = [];
    const { api } = await renderWindow(baseState({ section: "settings:cost", prices: sonnet() }), {
      setPrice: vi.fn(() => new Promise<{ ok: true }>((resolve) => { resolvers.push(() => resolve({ ok: true })); })),
    });
    await edit(t("priceInput"), "3");
    await edit(t("priceOutput"), "15");
    // main이 첫 저장만 반영한 상태를 보낸다(두 번째는 아직 처리 중)
    const middle = sonnet();
    middle[0] = { ...middle[0]!, price: { ...middle[0]!.price, input: 3 }, isDefault: false };
    await act(async () => api.emit({ channel: "manage:state", state: baseState({ section: "settings:cost", prices: middle }) }));
    await act(async () => { resolvers[0]?.(); });
    await edit(t("priceCacheRead"), "0.3");
    expect(api.setPrice).toHaveBeenLastCalledWith("claude-sonnet-5-5", { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 2.5 });
  });

  it("휴가: 중간 상태가 와도 세 번째 빼기에 앞의 빼기가 남는다", async () => {
    const holidays = ["2026-12-24", "2026-12-25", "2026-12-26", "2026-12-27"];
    const state = (list: string[]) => baseState({ section: "settings:general", general: { ...baseState().general, holidays: list } });
    const resolvers: (() => void)[] = [];
    const { api } = await renderWindow(state(holidays), {
      setGeneral: vi.fn(() => new Promise<{ ok: true }>((resolve) => { resolvers.push(() => resolve({ ok: true })); })),
    });
    const remove = async (date: string) => {
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: t("holidayRemove", { date }) })); });
    };
    await remove("2026-12-24");
    await remove("2026-12-25");
    await act(async () => api.emit({ channel: "manage:state", state: state(["2026-12-25", "2026-12-26", "2026-12-27"]) }));
    await act(async () => { resolvers[0]?.(); });
    await remove("2026-12-26");
    expect(api.setGeneral).toHaveBeenLastCalledWith({ holidays: ["2026-12-27"] });
  });

  it("휴가: 실패한 변경은 다음 저장에 섞이지 않는다", async () => {
    const general = { ...baseState().general, rulebookNames: ["AGENTS.md"], holidays: ["2026-12-24", "2026-12-25", "2026-12-26"] };
    const setGeneral = vi.fn()
      .mockImplementationOnce(() => never<{ ok: true }>())
      .mockImplementationOnce(async () => ({ ok: false as const, reason: "configBroken" as const }))
      .mockImplementation(() => never<{ ok: true }>());
    const { api } = await renderWindow(baseState({ section: "settings:general", general }), { setGeneral });
    // 다른 저장 하나를 진행 중으로 두고
    await act(async () => { fireEvent.click(screen.getByRole("checkbox", { name: "CLAUDE.md" })); });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: t("holidayRemove", { date: "2026-12-24" }) })); });
    expect(screen.getByText(t("configBroken"))).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: t("holidayRemove", { date: "2026-12-25" }) })); });
    expect(api.setGeneral).toHaveBeenLastCalledWith({ holidays: ["2026-12-24", "2026-12-26"] });
  });

  it("가격: '기본값'으로 되돌린 뒤의 수정은 되돌리기 전 값을 다시 쓰지 않는다", async () => {
    const prices: ManageState["prices"] = [{ ...sonnet()[0]!, price: { input: 2.4, output: 10, cacheRead: 0.1, cacheWrite: 2.5 }, isDefault: false }];
    const { api } = await renderWindow(baseState({ section: "settings:cost", prices }), {
      setPrice: vi.fn(() => never<{ ok: true }>()),
    });
    await edit(t("priceOutput"), "12");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: t("priceDefaultValue", { value: "2.00" }) }));
    });
    expect(api.setPrice).toHaveBeenLastCalledWith("claude-sonnet-5-5", null);
    await edit(t("priceCacheRead"), "0.3");
    expect(api.setPrice).toHaveBeenLastCalledWith("claude-sonnet-5-5", { input: 2, output: 10, cacheRead: 0.3, cacheWrite: 2.5 });
  });
  it("가격: 더한 모델을 뺀 뒤의 수정은 빼기 전에 고친 값을 다시 쓰지 않는다", async () => {
    const prices: ManageState["prices"] = [
      { model: "my-model", price: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 1.5 }, isDefault: false },
    ];
    const { api } = await renderWindow(baseState({ section: "settings:cost", prices }), {
      setPrice: vi.fn(() => never<{ ok: true }>()),
    });
    const myCell = (field: string) => screen.getByLabelText(t("priceCellLabel", { model: "my-model", field })) as HTMLInputElement;
    fireEvent.change(myCell(t("priceInput")), { target: { value: "3" } });
    await act(async () => { fireEvent.blur(myCell(t("priceInput"))); });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: t("priceRemove") })); });
    expect(api.setPrice).toHaveBeenLastCalledWith("my-model", null);
    fireEvent.change(myCell(t("priceOutput")), { target: { value: "5" } });
    await act(async () => { fireEvent.blur(myCell(t("priceOutput"))); });
    expect(api.setPrice).toHaveBeenLastCalledWith("my-model", { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.5 });
  });

  it("가격: 전체 재설정이 실패하면 기본값 바탕을 빼고 보이는 값으로 고친다", async () => {
    const opus = baseState().prices[0]!;
    const prices: ManageState["prices"] = [
      opus,
      { ...sonnet()[0]!, price: { input: 2.4, output: 10, cacheRead: 0.1, cacheWrite: 2.5 }, isDefault: false },
    ];
    const { api } = await renderWindow(baseState({ section: "settings:cost", prices }), {
      setPrice: vi.fn(() => never<{ ok: true }>()),
      resetPrices: vi.fn(async () => ({ ok: false as const, reason: "configBroken" as const })),
    });
    // 다른 모델의 저장 하나를 처리 중으로 둔다(처리 중인 저장이 남아 있으면 바탕을 통째로 비우지 않는다)
    const opusCell = screen.getByLabelText(t("priceCellLabel", { model: "claude-opus-5-5", field: t("priceInput") }));
    fireEvent.change(opusCell, { target: { value: "5" } });
    await act(async () => { fireEvent.blur(opusCell); });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: t("resetToDefault") })); });
    await act(async () => {
      fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: t("resetToDefault") }));
    });
    expect(screen.getByText(t("configBroken"))).toBeTruthy();
    await edit(t("priceCacheRead"), "0.3");
    expect(api.setPrice).toHaveBeenLastCalledWith("claude-sonnet-5-5", { input: 2.4, output: 10, cacheRead: 0.3, cacheWrite: 2.5 });
  });
});
