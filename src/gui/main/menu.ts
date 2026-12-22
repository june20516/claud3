// 앱 메뉴 템플릿(순수). Electron 값은 쓰지 않고 타입만 가져온다. Menu.buildFromTemplate는 index.ts가 부른다.
import type { MenuItemConstructorOptions } from "electron";
import type { GuiTheme } from "../../userConfig.js";
import type { MainToRenderer, UiOpenTarget } from "../shared/ipc.js";
import type { ShortcutAction } from "../shared/shortcuts.js";
import { MENU_LABELS, type MenuLabelKey } from "./menuLabels.js";

export interface MenuActions {
  openManage(): void;
  newConversation(): void;
  newWindow(): void;
  openProject(): void;
  openSessions(): void;
  closeWindow(): void;
  togglePersonaPanel(): void;
  toggleSidePanel(): void;
  focusInput(): void;
  find(): void;
  toggleShowThinking(): void;
  setTheme(theme: GuiTheme): void;
  zoom(dir: "in" | "out" | "reset"): void;
}

/** 앞 창 화면에 `ui:open`으로 넘기는 메뉴 동작 */
export type UiMenuAction = "openSessions" | "newConversation" | "newWindow" | "find" | "focusInput" | "togglePersonaPanel" | "toggleSidePanel";

const UI_TARGETS: Record<UiMenuAction, UiOpenTarget> = {
  openSessions: "sessionSheet",
  newConversation: "newConversation",
  newWindow: "newWindow",
  find: "find",
  focusInput: "focusInput",
  togglePersonaPanel: "togglePersonaPanel",
  toggleSidePanel: "toggleSidePanel",
};

export function menuActionToMessage(action: UiMenuAction): MainToRenderer {
  return { channel: "ui:open", target: UI_TARGETS[action] };
}

const THEME_CHOICES: readonly { theme: GuiTheme; labelKey: MenuLabelKey }[] = [
  { theme: "system", labelKey: "themeSystem" },
  { theme: "light", labelKey: "themeLight" },
  { theme: "dark", labelKey: "themeDark" },
];

export function buildMenuTemplate(params: {
  productName: string;
  showThinking: boolean;
  theme: GuiTheme;
  language: "ko" | "en";
  /** 동작별 accelerator. 빈 글은 단축키 없음 */
  shortcuts: Record<ShortcutAction, string>;
  actions: MenuActions;
}): MenuItemConstructorOptions[] {
  const { actions } = params;
  const labels = MENU_LABELS[params.language];
  /** 라벨과, 해제하지 않았으면 accelerator */
  const named = (labelKey: MenuLabelKey, action: ShortcutAction): MenuItemConstructorOptions => {
    const accelerator = params.shortcuts[action];
    return accelerator === "" ? { label: labels[labelKey] } : { label: labels[labelKey], accelerator };
  };
  return [
    {
      label: params.productName,
      submenu: [
        { role: "about" },
        { type: "separator" },
        { ...named("manage", "openManage"), click: () => actions.openManage() },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        // 종료는 before-quit에서 대화를 닫고 옮기기를 기다린다
        { ...named("quit", "quit"), role: "quit" },
      ],
    },
    {
      label: labels.file,
      submenu: [
        { ...named("newConversation", "newConversation"), click: () => actions.newConversation() },
        { ...named("newWindow", "newWindow"), click: () => actions.newWindow() },
        { ...named("openProject", "openProject"), click: () => actions.openProject() },
        { ...named("openSessions", "openSessions"), click: () => actions.openSessions() },
        { type: "separator" },
        { ...named("closeWindow", "closeWindow"), click: () => actions.closeWindow() },
      ],
    },
    {
      // macOS는 편집 메뉴의 역할이 있어야 입력창에서 복사·붙여넣기 단축키가 동작한다(기본 단축키는 역할이 정함)
      label: labels.edit,
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
        { type: "separator" },
        { ...named("find", "find"), click: () => actions.find() },
      ],
    },
    {
      label: labels.view,
      submenu: [
        { ...named("personaPanel", "togglePersonaPanel"), click: () => actions.togglePersonaPanel() },
        { ...named("sidePanel", "toggleSidePanel"), click: () => actions.toggleSidePanel() },
        { ...named("focusInput", "focusInput"), click: () => actions.focusInput() },
        { label: labels.showThinking, type: "checkbox", checked: params.showThinking, click: () => actions.toggleShowThinking() },
        {
          label: labels.theme,
          submenu: THEME_CHOICES.map(({ theme, labelKey }) => ({
            label: labels[labelKey],
            type: "radio" as const,
            checked: params.theme === theme,
            click: () => actions.setTheme(theme),
          })),
        },
        { type: "separator" },
        { ...named("zoomIn", "zoomIn"), click: () => actions.zoom("in") },
        { ...named("zoomOut", "zoomOut"), click: () => actions.zoom("out") },
        { ...named("zoomReset", "zoomReset"), click: () => actions.zoom("reset") },
      ],
    },
    {
      label: labels.window,
      submenu: [{ role: "minimize" }, { role: "front" }],
    },
  ];
}
