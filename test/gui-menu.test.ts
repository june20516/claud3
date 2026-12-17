import { describe, expect, it, vi } from "vitest";
import type { MenuItemConstructorOptions } from "electron";
import { buildMenuTemplate, menuActionToMessage, type MenuActions, type UiMenuAction } from "../src/gui/main/menu.js";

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
  };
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
  it("단축키는 정해진 목록과 정확히 같다(⌘,·⇧⌘M 없음)", () => {
    const template = buildMenuTemplate({ productName: "앱", showThinking: true, theme: "system", actions: fakeActions() });
    const accelerators = flatten(template).flatMap((item) => (item.accelerator === undefined ? [] : [String(item.accelerator)]));
    expect(new Set(accelerators)).toEqual(
      new Set([
        "CmdOrCtrl+N", "Shift+CmdOrCtrl+N", "CmdOrCtrl+O", "CmdOrCtrl+K", "CmdOrCtrl+W", "CmdOrCtrl+Q",
        "CmdOrCtrl+B", "Alt+CmdOrCtrl+B", "CmdOrCtrl+F", "CmdOrCtrl+L", "CmdOrCtrl+Plus", "CmdOrCtrl+-", "CmdOrCtrl+0",
      ]),
    );
    expect(accelerators).toHaveLength(13);
  });

  it("첫 메뉴 이름은 제품 이름", () => {
    const template = buildMenuTemplate({ productName: "앱이름", showThinking: true, theme: "system", actions: fakeActions() });
    expect(template[0]?.label).toBe("앱이름");
  });

  it.each([true, false])("혼잣말 보이기는 checkbox이고 checked=%s, 누르면 toggleShowThinking 1회", (showThinking) => {
    const actions = fakeActions();
    const item = findByLabel(buildMenuTemplate({ productName: "앱", showThinking, theme: "system", actions }), "혼잣말 보이기");
    expect(item.type).toBe("checkbox");
    expect(item.checked).toBe(showThinking);
    click(item);
    expect(actions.toggleShowThinking).toHaveBeenCalledTimes(1);
  });

  it.each([["system", "시스템 설정 따름"], ["light", "밝게"], ["dark", "어둡게"]] as const)(
    "화면 밝기: theme=%s이면 %s만 checked인 radio이고 항목마다 setTheme에 값을 넘긴다",
    (theme, checkedLabel) => {
      const actions = fakeActions();
      const template = buildMenuTemplate({ productName: "앱", showThinking: true, theme, actions });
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
    const template = buildMenuTemplate({ productName: "앱", showThinking: true, theme: "system", actions });
    const byAccelerator = (accelerator: string): MenuItemConstructorOptions => {
      const found = flatten(template).find((item) => item.accelerator === accelerator);
      if (found === undefined) throw new Error(accelerator);
      return found;
    };
    const cases: [string, () => void][] = [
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
