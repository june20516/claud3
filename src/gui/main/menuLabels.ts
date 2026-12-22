// 앱 메뉴 문구 (I/O 없음). 화면 문구(renderer/messages.ts)와 따로 둔다.

const ko = {
  manage: "관리…",
  quit: "종료",
  file: "파일",
  newConversation: "새 대화",
  newWindow: "새 창",
  openProject: "프로젝트 열기…",
  openSessions: "이전 세션…",
  closeWindow: "창 닫기",
  edit: "편집",
  find: "찾기",
  view: "보기",
  personaPanel: "인격 패널",
  sidePanel: "보조 패널",
  focusInput: "입력창으로",
  showThinking: "혼잣말 보이기",
  theme: "화면 밝기",
  themeSystem: "시스템 설정 따름",
  themeLight: "밝게",
  themeDark: "어둡게",
  zoomIn: "글자 크게",
  zoomOut: "글자 작게",
  zoomReset: "글자 원래 크기",
  window: "창",
};

export type MenuLabelKey = keyof typeof ko;
export type MenuLabels = Record<MenuLabelKey, string>;

const en: MenuLabels = {
  manage: "Settings…",
  quit: "Quit",
  file: "File",
  newConversation: "New conversation",
  newWindow: "New window",
  openProject: "Open project…",
  openSessions: "Previous sessions…",
  closeWindow: "Close window",
  edit: "Edit",
  find: "Find",
  view: "View",
  personaPanel: "Persona panel",
  sidePanel: "Side panel",
  focusInput: "Focus input",
  showThinking: "Show thinking",
  theme: "Appearance",
  themeSystem: "System",
  themeLight: "Light",
  themeDark: "Dark",
  zoomIn: "Zoom in",
  zoomOut: "Zoom out",
  zoomReset: "Actual size",
  window: "Window",
};

export const MENU_LABELS: { ko: MenuLabels; en: MenuLabels } = { ko, en };
