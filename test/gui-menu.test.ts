import { describe, expect, it, vi } from "vitest";
import type { MenuItemConstructorOptions } from "electron";
import { buildMenuTemplate, menuActionToMessage, type MenuActions, type UiMenuAction } from "../src/gui/main/menu.js";
import { MENU_LABELS } from "../src/gui/main/menuLabels.js";
import { effectiveShortcuts } from "../src/gui/shared/shortcuts.js";

function fakeActions(): MenuActions {
  return {
    newConversation: vi.fn(),
    newWindow: vi.fn(),
    openProject: vi.fn(),
    openSessions: vi.fn(),
    closeWindow: vi.fn(),
    togglePersonaPanel: vi.fn(),
    toggleSidePanel: vi.fn(),
    focusInput: vi.fn(),
    find: vi.fn(),
    toggleShowThinking: vi.fn(),
    setTheme: vi.fn(),
    zoom: vi.fn(),
    openManage: vi.fn(),
  };
}

/** 기본 언어·단축키로 만든 메뉴에서 시험마다 바꿀 값만 넘긴다 */
function build(overrides: Partial<Parameters<typeof buildMenuTemplate>[0]> = {}): MenuItemConstructorOptions[] {
  return buildMenuTemplate({
    productName: "앱",
    showThinking: true,
    theme: "system",
    language: "ko",
    shortcuts: effectiveShortcuts(),
    actions: fakeActions(),
    ...overrides,
  });
}

function flatten(items: MenuItemConstructorOptions[]): MenuItemConstructorOptions[] {
  return items.flatMap((item) => [item, ...(Array.isArray(item.submenu) ? flatten(item.submenu) : [])]);
}

function findByLabel(items: MenuItemConstructorOptions[], label: string): MenuItemConstructorOptions {
  const found = flatten(items).find((item) => item.label === label);
  if (found === undefined) throw new Error(`메뉴 항목이 없습니다: ${label}`);
  return found;
}

/** 시험에서 click을 부른다. Electron 인자는 쓰지 않으므로 빈 값을 넘긴다 */
function click(item: MenuItemConstructorOptions): void {
  const handler = item.click as unknown as (() => void) | undefined;
  handler?.();
}

describe("buildMenuTemplate", () => {
  it("단축키는 정해진 목록과 정확히 같다(Esc·⇧Tab은 화면 담당이라 없음)", () => {
    const template = build();
    const accelerators = flatten(template).flatMap((item) => (item.accelerator === undefined ? [] : [String(item.accelerator)]));
    expect(new Set(accelerators)).toEqual(
      new Set([
        "CmdOrCtrl+N", "Shift+CmdOrCtrl+N", "CmdOrCtrl+O", "CmdOrCtrl+K", "CmdOrCtrl+W", "CmdOrCtrl+Q",
        "CmdOrCtrl+,", "CmdOrCtrl+B", "Alt+CmdOrCtrl+B", "CmdOrCtrl+F", "CmdOrCtrl+L", "CmdOrCtrl+Plus", "CmdOrCtrl+-", "CmdOrCtrl+0",
      ]),
    );
    expect(accelerators).toHaveLength(14);
  });

  it("첫 메뉴 이름은 제품 이름", () => {
    const template = build({ productName: "앱이름" });
    expect(template[0]?.label).toBe("앱이름");
  });

  it.each([true, false])("혼잣말 보이기는 checkbox이고 checked=%s, 누르면 toggleShowThinking 1회", (showThinking) => {
    const actions = fakeActions();
    const item = findByLabel(build({ showThinking, actions }), "혼잣말 보이기");
    expect(item.type).toBe("checkbox");
    expect(item.checked).toBe(showThinking);
    click(item);
    expect(actions.toggleShowThinking).toHaveBeenCalledTimes(1);
  });

  it.each([["system", "시스템 설정 따름"], ["light", "밝게"], ["dark", "어둡게"]] as const)(
    "화면 밝기: theme=%s이면 %s만 checked인 radio이고 항목마다 setTheme에 값을 넘긴다",
    (theme, checkedLabel) => {
      const actions = fakeActions();
      const template = build({ theme, actions });
      const parent = findByLabel(template, "화면 밝기");
      const items = parent.submenu as MenuItemConstructorOptions[];
      expect(items.map((item) => item.type)).toEqual(["radio", "radio", "radio"]);
      expect(items.filter((item) => item.checked === true).map((item) => item.label)).toEqual([checkedLabel]);
      for (const item of items) click(item);
      expect(vi.mocked(actions.setTheme).mock.calls).toEqual([["system"], ["light"], ["dark"]]);
    },
  );

  it("각 항목이 맞는 동작을 부른다", () => {
    const actions = fakeActions();
    const template = build({ actions });
    const byAccelerator = (accelerator: string): MenuItemConstructorOptions => {
      const found = flatten(template).find((item) => item.accelerator === accelerator);
      if (found === undefined) throw new Error(accelerator);
      return found;
    };
    const cases: [string, () => void][] = [
      ["CmdOrCtrl+,", () => expect(actions.openManage).toHaveBeenCalledTimes(1)],
      ["CmdOrCtrl+N", () => expect(actions.newConversation).toHaveBeenCalledTimes(1)],
      ["Shift+CmdOrCtrl+N", () => expect(actions.newWindow).toHaveBeenCalledTimes(1)],
      ["CmdOrCtrl+O", () => expect(actions.openProject).toHaveBeenCalledTimes(1)],
      ["CmdOrCtrl+K", () => expect(actions.openSessions).toHaveBeenCalledTimes(1)],
      ["CmdOrCtrl+W", () => expect(actions.closeWindow).toHaveBeenCalledTimes(1)],
      ["CmdOrCtrl+B", () => expect(actions.togglePersonaPanel).toHaveBeenCalledTimes(1)],
      ["Alt+CmdOrCtrl+B", () => expect(actions.toggleSidePanel).toHaveBeenCalledTimes(1)],
      ["CmdOrCtrl+F", () => expect(actions.find).toHaveBeenCalledTimes(1)],
      ["CmdOrCtrl+L", () => expect(actions.focusInput).toHaveBeenCalledTimes(1)],
      ["CmdOrCtrl+Plus", () => expect(actions.zoom).toHaveBeenLastCalledWith("in")],
      ["CmdOrCtrl+-", () => expect(actions.zoom).toHaveBeenLastCalledWith("out")],
      ["CmdOrCtrl+0", () => expect(actions.zoom).toHaveBeenLastCalledWith("reset")],
    ];
    for (const [accelerator, check] of cases) {
      click(byAccelerator(accelerator));
      check();
    }
    // 종료는 Electron 기본 동작(role quit)을 쓴다
    expect(byAccelerator("CmdOrCtrl+Q").role).toBe("quit");
  });
});

describe("buildMenuTemplate 단축키·언어", () => {
  it("바꾼 단축키가 메뉴 accelerator가 된다", () => {
    const template = build({ shortcuts: { ...effectiveShortcuts(), find: "CmdOrCtrl+G" } });
    expect(findByLabel(template, "찾기").accelerator).toBe("CmdOrCtrl+G");
  });

  it("해제한 단축키는 accelerator가 없다", () => {
    const template = build({ shortcuts: effectiveShortcuts({ find: "" }) });
    expect(findByLabel(template, "찾기")).not.toHaveProperty("accelerator");
  });

  it("영어면 메뉴 문구가 영어", () => {
    const labels = flatten(build({ language: "en" })).flatMap((item) => (item.label === undefined ? [] : [item.label]));
    expect(labels).toContain("Settings…");
    for (const label of labels.filter((label) => label !== "앱")) expect(label).not.toMatch(/[가-힣]/);
  });

  it("관리…는 앱 메뉴의 about 아래 구분선 뒤에 있다", () => {
    const appMenu = build()[0]?.submenu as MenuItemConstructorOptions[];
    expect(appMenu.slice(0, 3).map((item) => item.role ?? item.type ?? item.label)).toEqual(["about", "separator", "관리…"]);
  });

  it("ko와 en 문구 키가 같다", () => {
    expect(Object.keys(MENU_LABELS.en).sort()).toEqual(Object.keys(MENU_LABELS.ko).sort());
  });
});

describe("menuActionToMessage", () => {
  it.each<[UiMenuAction, string]>([
    ["openSessions", "sessionSheet"],
    ["newConversation", "newConversation"],
    ["newWindow", "newWindow"],
    ["find", "find"],
    ["focusInput", "focusInput"],
    ["togglePersonaPanel", "togglePersonaPanel"],
    ["toggleSidePanel", "toggleSidePanel"],
  ])("%s → ui:open %s", (action, target) => {
    expect(menuActionToMessage(action)).toEqual({ channel: "ui:open", target });
  });
});
