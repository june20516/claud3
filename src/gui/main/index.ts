import { app, BrowserWindow, session, shell } from "electron";
import { join } from "node:path";

const CONTENT_SECURITY_POLICY = "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'";

/** 개발 서버 주소(electron-vite dev가 localhost로 넘겨 줌) */
const devServerUrl = process.env["ELECTRON_RENDERER_URL"];
const isDev = devServerUrl !== undefined;

function isExternalUrl(url: string): boolean {
  return /^https?:\/\//.test(url);
}

function openExternalIfWeb(url: string): void {
  if (isExternalUrl(url)) void shell.openExternal(url);
}

function createWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1100,
    height: 760,
    webPreferences: {
      preload: join(import.meta.dirname, "..", "preload", "index.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });

  // 창 안 이동과 새 창은 막고, 웹 주소는 기본 브라우저로 연다
  window.webContents.on("will-navigate", (event, url) => {
    if (isDev && url.startsWith(devServerUrl)) return;
    event.preventDefault();
    openExternalIfWeb(url);
  });
  window.webContents.setWindowOpenHandler(({ url }) => {
    openExternalIfWeb(url);
    return { action: "deny" };
  });

  if (isDev) void window.loadURL(devServerUrl);
  else void window.loadFile(join(import.meta.dirname, "..", "renderer", "index.html"));
  return window;
}

function installContentSecurityPolicy(): void {
  // 개발 서버는 HMR이 인라인 스크립트·웹소켓을 쓰므로 헤더 CSP는 배포 빌드에만 건다(html meta CSP는 항상 있음)
  if (isDev) return;
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        "Content-Security-Policy": [CONTENT_SECURITY_POLICY],
      },
    });
  });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    const [window] = BrowserWindow.getAllWindows();
    if (window === undefined) return;
    if (window.isMinimized()) window.restore();
    window.focus();
  });

  void app.whenReady().then(() => {
    installContentSecurityPolicy();
    createWindow();
    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
}
