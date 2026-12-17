// 앱 메뉴 템플릿(순수). Electron 값은 쓰지 않고 타입만 가져온다. Menu.buildFromTemplate는 index.ts가 부른다.
import type { MenuItemConstructorOptions } from "electron";
import type { GuiTheme } from "../../userConfig.js";
import type { MainToRenderer, UiOpenTarget } from "../shared/ipc.js";

export interface MenuActions {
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

const THEME_CHOICES: readonly { theme: GuiTheme; label: string }[] = [
  { theme: "system", label: "시스템 설정 따름" },
  { theme: "light", label: "밝게" },
  { theme: "dark", label: "어둡게" },
];

export function buildMenuTemplate(params: {
  productName: string;
  showThinking: boolean;
  theme: GuiTheme;
  actions: MenuActions;
}): MenuItemConstructorOptions[] {
  const { actions } = params;
  return [
    {
      label: params.productName,
      submenu: [
        { role: "about" },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        // 종료는 before-quit에서 대화를 닫고 옮기기를 기다린다
        { label: "종료", role: "quit", accelerator: "CmdOrCtrl+Q" },
      ],
    },
    {
      label: "파일",
      submenu: [
        { label: "새 대화", accelerator: "CmdOrCtrl+N", click: () => actions.newConversation() },
        { label: "새 창", accelerator: "Shift+CmdOrCtrl+N", click: () => actions.newWindow() },
        { label: "프로젝트 열기…", accelerator: "CmdOrCtrl+O", click: () => actions.openProject() },
        { label: "이전 세션…", accelerator: "CmdOrCtrl+K", click: () => actions.openSessions() },
        { type: "separator" },
        { label: "창 닫기", accelerator: "CmdOrCtrl+W", click: () => actions.closeWindow() },
      ],
    },
    {
      // macOS는 편집 메뉴의 역할이 있어야 입력창에서 복사·붙여넣기 단축키가 동작한다(기본 단축키는 역할이 정함)
      label: "편집",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
        { type: "separator" },
        { label: "찾기", accelerator: "CmdOrCtrl+F", click: () => actions.find() },
      ],
    },
    {
      label: "보기",
      submenu: [
        { label: "인격 패널", accelerator: "CmdOrCtrl+B", click: () => actions.togglePersonaPanel() },
        { label: "보조 패널", accelerator: "Alt+CmdOrCtrl+B", click: () => actions.toggleSidePanel() },
        { label: "입력창으로", accelerator: "CmdOrCtrl+L", click: () => actions.focusInput() },
        { label: "혼잣말 보이기", type: "checkbox", checked: params.showThinking, click: () => actions.toggleShowThinking() },
        {
          label: "화면 밝기",
          submenu: THEME_CHOICES.map(({ theme, label }) => ({
            label,
            type: "radio" as const,
            checked: params.theme === theme,
            click: () => actions.setTheme(theme),
          })),
        },
        { type: "separator" },
        { label: "글자 크게", accelerator: "CmdOrCtrl+Plus", click: () => actions.zoom("in") },
        { label: "글자 작게", accelerator: "CmdOrCtrl+-", click: () => actions.zoom("out") },
        { label: "글자 원래 크기", accelerator: "CmdOrCtrl+0", click: () => actions.zoom("reset") },
      ],
    },
    {
      label: "창",
      submenu: [{ role: "minimize" }, { role: "front" }],
    },
  ];
}
