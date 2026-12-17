// BrowserWindow 만들기: 보안 옵션·외부 링크·화면 다시 불러오기·창 크기 저장. 창 사이 동작은 index.ts가 한다.
import { BrowserWindow, shell } from "electron";
import { join } from "node:path";
import type { AppState } from "./appState.js";
import { createReloadLimiter } from "./windowPolicy.js";

export type AppWindowKind = "start" | "chat";

/** 개발 서버 주소(electron-vite dev가 localhost로 넘겨 줌) */
const devServerUrl = process.env["ELECTRON_RENDERER_URL"];
export const isDev = devServerUrl !== undefined;

const DEFAULT_CHAT_SIZE = { width: 1100, height: 760 };
const START_SIZE = { width: 720, height: 560 };
/** 화면이 1분에 3번 넘게 죽으면 다시 불러오지 않는다 */
const RELOAD_LIMIT = { max: 3, windowMs: 60_000 };

function isExternalUrl(url: string): boolean {
  return /^https?:\/\//.test(url);
}

function openExternalIfWeb(url: string): void {
  if (isExternalUrl(url)) void shell.openExternal(url);
}

export interface AppWindowOptions {
  kind: AppWindowKind;
  title: string;
  /** 대화 창만 쓴다. 마지막으로 저장한 크기·위치 */
  bounds?: AppState["windowBounds"];
  /** 대화 창의 크기·위치가 바뀌었다(움직임·크기 조절을 마쳤을 때, 닫기 직전) */
  onBoundsChanged?: (bounds: NonNullable<AppState["windowBounds"]>) => void;
  /** 화면이 짧은 시간에 너무 자주 죽어 다시 불러오기를 멈췄다 */
  onReloadGaveUp?: () => void;
}

export function createAppWindow(options: AppWindowOptions): BrowserWindow {
  const size = options.kind === "start" ? START_SIZE : (options.bounds ?? DEFAULT_CHAT_SIZE);
  const window = new BrowserWindow({
    ...size,
    title: options.title,
    show: false,
    webPreferences: {
      preload: join(import.meta.dirname, "..", "preload", "index.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  window.once("ready-to-show", () => window.show());
  // 화면 html의 <title>이 BrowserWindow title(앱 이름)을 덮지 않게 한다
  window.on("page-title-updated", (event) => event.preventDefault());

  // 창 안 이동과 새 창은 막고, 웹 주소는 기본 브라우저로 연다
  window.webContents.on("will-navigate", (event, url) => {
    if (devServerUrl !== undefined && url.startsWith(devServerUrl)) return;
    event.preventDefault();
    openExternalIfWeb(url);
  });
  window.webContents.setWindowOpenHandler(({ url }) => {
    openExternalIfWeb(url);
    return { action: "deny" };
  });

  // 화면 프로세스가 죽으면 다시 불러온다. 화면이 ready()를 부르면 호스트가 상태를 다시 보낸다.
  // 계속 죽으면 다시 불러오기를 멈추고 알린다(무한 반복 방지)
  const reloads = createReloadLimiter(RELOAD_LIMIT);
  window.webContents.on("render-process-gone", () => {
    if (window.isDestroyed()) return;
    if (reloads.allow()) window.webContents.reload();
    else options.onReloadGaveUp?.();
  });

  const { onBoundsChanged } = options;
  if (onBoundsChanged !== undefined) {
    const save = (): void => {
      if (!window.isDestroyed()) onBoundsChanged(window.getNormalBounds());
    };
    window.on("resized", save);
    window.on("moved", save);
    window.on("close", save);
  }

  if (devServerUrl !== undefined) void window.loadURL(`${devServerUrl}?kind=${options.kind}`);
  else void window.loadFile(join(import.meta.dirname, "..", "renderer", "index.html"), { query: { kind: options.kind } });
  return window;
}

/** 최소화된 창도 되살려 앞으로 */
export function focusWindow(window: BrowserWindow): void {
  if (window.isDestroyed()) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}
