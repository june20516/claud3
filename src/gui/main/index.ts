// Electron main: 앱 수명·창·메뉴·IPC를 조립한다. 대화 하나는 창마다 대화 호스트(conversationHost.ts)가 맡는다.
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  session,
  shell,
  type NativeImage,
  type OpenDialogOptions,
  type WebContents,
} from "electron";
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { openConversation } from "../../app/conversation.js";
import { createAppServices, waitForMigrationBeforeExit, type AppServices } from "../../app/services.js";
import { deleteKey, readApiKey, readKey, writeKey } from "../../auth.js";
import type { CarryOver } from "../../harness/carryOver.js";
import { DEFAULT_RULEBOOK_NAMES, findProjectRoot } from "../../harness/config/rulebook.js";
import { createHarnessStore } from "../../harness/store/store.js";
import { createOnceWarning } from "../../harness/session.js";
import { resolvePriceTable } from "../../harness/pricing.js";
import { createHistorySaver, HISTORY_SIZE, loadHistory } from "../../inputHistory.js";
import { personaColor, type PersonaDisplay } from "../../persona/display.js";
import { faceFor } from "../../persona/face.js";
import { readMood } from "../../persona/mood.js";
import { listPersonas, loadProfile } from "../../persona/store.js";
import { CLAUDE_SDK_RUNNER_ID } from "../../runner/claudeSdk/runner.js";
import { SESSION_LIST_LIMIT } from "../../sessionList.js";
import { onUsageCall } from "../../usageLog.js";
import { configDir, resetStartingCredit } from "../../usageStore.js";
import { readUserConfig, type GuiTheme } from "../../userConfig.js";
import { readWorkspaceInfo } from "../../workspaceInfo.js";
import {
  INVOKE_CHANNELS,
  invokeChannel,
  MAIN_CHANNEL,
  type MainToRenderer,
  type ManageSection,
  type PersonaCard,
  type SettingsResult,
  type SetStartingCreditResult,
  type ScreenErrorKind,
  type ScreenPhase,
  type WindowState,
} from "../shared/ipc.js";
import { productName } from "../shared/product.js";
import { createAppStateStore, panelsStateMessage, touchRecentProject, withManageBounds, type AppState } from "./appState.js";
import { createAttachmentStore, type DecodedImage, type ImageCodec } from "./attachments.js";
import { createCarryFlow, type CarryFlow } from "./carryFlow.js";
import { createConversationHost, type ConversationHost } from "./conversationHost.js";
import { createCostReader, dayKey } from "./costSummary.js";
import { createConfirmedReader } from "./costSync.js";
import { createManageCloseGuard } from "./manageClose.js";
import { manageOnly } from "./manageOnly.js";
import { createManageRuntime, createMenuSettings, syncStateOf } from "./manageWiring.js";
import { createRulebookPage } from "./rulebookPage.js";
import { createSkillsPage } from "./skillsPage.js";
import { uiSettings, type UiSettings } from "./uiSettings.js";
import { createFileAccess, type FileAccess } from "./fileAccess.js";
import { CONTENT_SECURITY_POLICY } from "./csp.js";
import {
  parseAnswerPermissionArgs,
  parseAnswerQuestionArgs,
  parseAppKeyIdArg,
  parseCarryChoice,
  parseCompactArgs,
  parseContinueWithPersonaArgs,
  parseFindArgs,
  parseGeneralPatch,
  parseKeyKind,
  parseKeyValue,
  parseManageSection,
  parseModeArgs,
  parseNewConversationArgs,
  parseOpenProjectArgs,
  parseOpenSessionArgs,
  parsePanelsArgs,
  parsePathArg,
  parsePathsArg,
  parsePrepareAttachmentArgs,
  parsePriceArgs,
  parseRecordingArg,
  parseSaveRulebookArgs,
  parseCreateSkillArgs,
  parseReadSkillFileArgs,
  parseSaveSkillFileArgs,
  parseSetSkillEnabledArgs,
  parseSkillIdArg,
  parseSendArgs,
  parseShortcutArgs,
  parseStringArg,
  parseUsdArg,
} from "./ipcArgs.js";
import { buildMenuTemplate, menuActionToMessage, type UiMenuAction } from "./menu.js";
import { createStartCommands, START_NOT_READY_MESSAGE, type StartCommands } from "./personaCreate.js";
import { choosePersona, orderPersonaNames, recentProjectCards, sessionCards } from "./projectOpen.js";
import { runHostStart } from "./hostStart.js";
import { applyShellEnv, loadLoginShellEnv } from "./shellEnv.js";
import { loadAppServicesSteps, retryAction, START_FAILED_PREFIX } from "./startup.js";
import { createWindowManager } from "./windowManager.js";
import { nextChatBounds } from "./windowPolicy.js";
import { createAppWindow, focusWindow, isDev } from "./windows.js";

/**
 * 패키징한 앱에서 SDK가 실행할 claude 실행 파일(asar 밖에 풀어 둔 것).
 * 개인용 앱이라 Apple Silicon(arm64)만 패키징하므로 SDK의 darwin-arm64 패키지 경로를 고정한다
 * (electron-builder.config.mjs의 asarUnpack·build-app.sh의 release/mac-arm64와 같은 전제)
 */
const PACKAGED_CLAUDE_PATH = "app.asar.unpacked/node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64/claude";
const ZOOM_STEP = 0.5;

const ALL_PERSONAS_BUSY_MESSAGE = "모든 인격이 다른 창에서 대화 중이에요";
const FOLDER_NOT_FOUND_MESSAGE = "폴더를 찾을 수 없어요";
const APP_STATE_WRITE_FAILED_MESSAGE = "앱 상태를 저장하지 못했습니다";
const CARRY_CANCEL_FAILED_MESSAGE = "이어가기를 멈추지 못했습니다";
const RELOAD_GAVE_UP_MESSAGE = "화면이 계속 멈춰 다시 불러오지 않았어요. 창을 닫았다가 다시 열어 주세요";
const personaBusyMessage = (persona: string): string => `인격 ${persona}은(는) 이 창에서 대화 중이에요`;

type InvokeName = (typeof INVOKE_CHANNELS)[number];

interface EntryBase {
  window: BrowserWindow;
  /** 화면이 ready()를 불러 메시지를 받을 수 있음 */
  ready: boolean;
  /** ready() 전에 난 공용 알림. ready() 때 보낸다 */
  pendingNotices: MainToRenderer[];
  findText?: string;
}

interface ChatEntry extends EntryBase {
  kind: "chat";
  cwd: string;
  host: ConversationHost;
  /** 이 창의 이어가기 흐름. 호스트를 바꿔도 그대로 쓴다 */
  carry: CarryFlow;
  /** 창 cwd의 프로젝트 루트 안 파일 접근(보조 패널). 같은 창에서 인격을 바꿔도 cwd가 같아 그대로 쓴다 */
  files: Promise<FileAccess>;
  /** 닫는 중(호스트 닫기를 기다림)이거나 닫음 */
  closing: boolean;
}

interface StartEntry extends EntryBase {
  kind: "start";
  /** 대화 없이 돌리는 명령(/persona-create)과 그 질문 카드 */
  commands: StartCommands;
}

/** 관리 창(앱에 하나). 대화 없이 관리 처리기만 쓴다 */
interface ManageEntry extends EntryBase {
  kind: "manage";
  /** 열 때 요청한 화면. 첫 ready()에 manage:navigate로 보낸다(화면 저장이 실패해도 그 화면으로 열리게) */
  openSection?: ManageSection;
}

type Entry = ChatEntry | StartEntry | ManageEntry;

const configRoot = configDir();
const personasDir = join(configRoot, "personas");
const historyFile = join(configRoot, "history");

const windowManager = createWindowManager();
/** BrowserWindow.id → 창 */
const entries = new Map<number, Entry>();

let services: AppServices | undefined;
/** 종료를 시작함(대화를 닫는 중) */
let quitting = false;
/** 대화를 다 닫고 옮기기를 기다렸음 — 이제 정말 끝낸다 */
let readyToQuit = false;
let startPhase: ScreenPhase = "loading";
let startError: string | undefined;
let startErrorKind: ScreenErrorKind | undefined;
/** 열린 창이 없을 때 난 알림. 다음에 여는 창이 넘겨받는다 */
const orphanNotices: MainToRenderer[] = [];
/** 여는 중인 세션 id. 같은 세션을 거의 동시에 두 번 열지 않게 한다 */
const openingSessions = new Set<string>();
let loadingServices: Promise<void> | undefined;
/** 공용 알림 채널을 구독했는지(준비 단계를 다시 돌 때 두 번 구독하지 않게) */
let noticesSubscribed = false;
/** 대화 호스트의 권한·질문 요청 id. 같은 창에서 호스트를 바꿔도 겹치지 않게 프로세스 단위로 센다 */
let lastRequestId = 0;

const appStateStore = createAppStateStore({ file: join(configRoot, "gui", "state.json"), onWarning: warn });

/** 앱 설정 접근·확정 금액 동기화(공용 기능을 만든 뒤 start, 종료 때 stop)·관리 창 처리기 */
const {
  config: appConfig,
  costSync,
  host: manageHost,
} = createManageRuntime({
  configDir: configRoot,
  services: () => services,
  // 키 값은 헤더로만 간다
  fetch: (url, init) => fetch(url, init),
  keychain: { read: (kind) => readKey(kind), write: (kind, value) => writeKey(kind, value), delete: (kind) => deleteKey(kind) },
  appState: appStateStore,
  isOpen: () => manageEntry() !== undefined,
  onSettingsChanged: applySettings,
  onStateChanged: (state) => postToManage({ channel: "manage:state", state }),
  // 확정 금액이나 그것을 쓸지(동기화 상태, spec D12)가 바뀌었을 수 있으니 열린 창의 비용 요약을 다시 보낸다
  onSyncChange: () => void refreshCostSummaries(),
  retryStartup: () => void retryStartup(),
  onWarning: warn,
});

/**
 * 관리 창 › 하네스 화면(룰북·스킬)의 저장소. 공용 기능이 없어도(시작 오류 화면) 돌게 따로 만든다(잠금은 파일이라
 * 공용 기능의 저장소와 함께 써도 된다)
 */
const manageHarnessStore = createHarnessStore({ configDir: configRoot, onWarning: warn });
const recentProjectPaths = async (): Promise<string[]> =>
  (await appStateStore.read()).recentProjects.map((project) => project.path);

/** 관리 창 › 룰북(spec 3c-2a) */
const rulebookPage = createRulebookPage({
  store: manageHarnessStore,
  rulebookNames: () => appConfig.read().rulebookNames ?? DEFAULT_RULEBOOK_NAMES,
  recentProjects: recentProjectPaths,
  homeDir: homedir(),
  shell,
  onWarning: warn,
});

/** 관리 창 › 스킬(spec 3c-2b). 켜고 끌 때마다 목록을 다시 읽으므로 같은 경고는 한 번만 낸다 */
const skillsPage = createSkillsPage({
  store: manageHarnessStore,
  recentProjects: recentProjectPaths,
  showItemInFolder: (path) => shell.showItemInFolder(path),
  trashItem: (path) => shell.trashItem(path),
  onWarning: createOnceWarning(warn),
});

/** 관리 창의 저장 안 한 편집: 닫기·종료를 막고 화면에 묻는다 */
const manageClose = createManageCloseGuard({
  requestClose: () => {
    const entry = manageEntry();
    if (entry === undefined) return;
    post(entry.window, { channel: "manage:closeRequested" });
    focusWindow(entry.window);
  },
  closeWindow: () => manageEntry()?.window.close(),
  quit: () => app.quit(),
});

/** 메뉴의 혼잣말·밝기(관리 창과 같은 처리기로 저장) */
const menuSettings = createMenuSettings({
  config: appConfig,
  setGeneral: (patch) => manageHost.setGeneral(patch),
  applyTheme: (theme) => {
    nativeTheme.themeSource = theme;
  },
  rebuildMenu,
  onWarning: warn,
});

const confirmedWarning = createOnceWarning(warn);

/** 비용 기록 읽기. 파일 캐시를 창끼리 나눠 쓰게 프로세스에 하나 */
const costReader = createCostReader({
  dir: configRoot,
  now: () => new Date(),
  onWarning: warn,
  priceTable: () => resolvePriceTable(appConfig.read().prices),
  // 깨진 confirmed.json 경고는 읽을 때마다가 아니라 한 번
  // Admin 키가 없거나 키 id가 파일과 다르면(키를 바꾼 뒤 다음 동기화 전) 확정을 쓰지 않는다
  readConfirmed: createConfirmedReader({
    dir: configRoot,
    status: () => costSync.status(),
    apiKeyId: () => appConfig.read().costSync?.apiKeyId,
    onWarning: confirmedWarning,
  }),
  syncState: () => syncStateOf(costSync.status()),
});

const saveHistory = createHistorySaver(historyFile, (error) => warn(`입력 기록을 저장하지 못했습니다: ${errorText(error)}`));

function decodedImage(image: NativeImage): DecodedImage {
  const { width, height } = image.getSize();
  return {
    width,
    height,
    resize: (toWidth, toHeight) => decodedImage(image.resize({ width: toWidth, height: toHeight, quality: "best" })),
    toPng: () => image.toPNG(),
    toJpeg: (quality) => image.toJPEG(quality),
  };
}

/** Electron의 nativeImage로 만든 코덱. png·jpeg만 읽는다(gif·webp는 화면이 png로 바꿔 보낸다) */
function nativeImageCodec(): ImageCodec {
  return {
    decode(bytes) {
      const image = nativeImage.createFromBuffer(Buffer.from(bytes));
      return image.isEmpty() ? undefined : decodedImage(image);
    },
  };
}

/** 첨부 그림 저장소. 창끼리 함께 써 어느 창에서 준비한 id인지 가리지 않는다 */
const attachmentStore = createAttachmentStore({
  dir: join(configRoot, "attachments"),
  codec: nativeImageCodec(),
  now: () => new Date(),
});

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function post(window: BrowserWindow, message: MainToRenderer): void {
  if (!window.isDestroyed()) window.webContents.send(MAIN_CHANNEL, message);
}

function broadcast(message: MainToRenderer): void {
  for (const entry of entries.values()) post(entry.window, message);
}

/** 공용 알림을 모든 창에 보낸다. 구독 전인 창은 모아 두었다가 ready() 때, 창이 없으면 다음에 여는 창에 보낸다 */
function notifyAll(text: string, level: "info" | "warn"): void {
  const notice: MainToRenderer = { channel: "notice", text, level };
  if (entries.size === 0) orphanNotices.push(notice);
  for (const entry of entries.values()) {
    if (entry.ready) post(entry.window, notice);
    else entry.pendingNotices.push(notice);
  }
}

/** 새 창의 공용 필드. 창이 없을 때 모인 알림을 넘겨받고, 화면을 다시 불러오면 ready()까지 알림을 모은다 */
function entryBase(window: BrowserWindow): EntryBase {
  const base: EntryBase = { window, ready: false, pendingNotices: orphanNotices.splice(0) };
  window.webContents.on("did-start-loading", () => {
    const entry = entries.get(window.id);
    if (entry !== undefined) entry.ready = false;
  });
  return base;
}

function markReady(entry: Entry): void {
  entry.ready = true;
  for (const notice of entry.pendingNotices.splice(0)) post(entry.window, notice);
}

function showReloadGaveUp(): void {
  void dialog.showMessageBox({ message: RELOAD_GAVE_UP_MESSAGE, buttons: ["확인"] });
}

function warn(message: string): void {
  console.warn(message);
  notifyAll(message, "warn");
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function chatEntry(windowId: number): ChatEntry | undefined {
  const entry = entries.get(windowId);
  return entry?.kind === "chat" && !entry.closing ? entry : undefined;
}

function chatEntries(): ChatEntry[] {
  return [...entries.values()].filter((entry): entry is ChatEntry => entry.kind === "chat");
}

function startEntries(): StartEntry[] {
  return [...entries.values()].filter((entry): entry is StartEntry => entry.kind === "start");
}

function entryOf(sender: WebContents): Entry | undefined {
  const window = BrowserWindow.fromWebContents(sender);
  return window === null ? undefined : entries.get(window.id);
}

function updateAppState(patch: (state: AppState) => AppState): Promise<void> {
  return appStateStore.update(patch).then(
    () => undefined,
    (error: unknown) => warn(`${APP_STATE_WRITE_FAILED_MESSAGE}: ${errorText(error)}`),
  );
}

// ---- 시작 창 ----

const EMPTY_PERSONA: PersonaDisplay = { name: "", displayName: "", summary: "", color: "", face: "" };

function startWindowState(windowId: number): WindowState {
  const state: WindowState = {
    windowId,
    cwd: homedir(),
    cwdLabel: "~",
    persona: EMPTY_PERSONA,
    mode: "default",
    phase: startPhase,
    migrating: services?.migration.inProgress() ?? false,
    busy: false,
  };
  if (startError !== undefined) state.errorMessage = startError;
  if (startErrorKind !== undefined) state.errorKind = startErrorKind;
  return state;
}

function postStartStates(): void {
  for (const entry of startEntries()) post(entry.window, { channel: "window:state", state: startWindowState(entry.window.id) });
}

/** 서비스가 준비되면 인격이 있는지로 시작 창 화면을 고른다: 있으면 "startup"(최근 프로젝트), 없으면 "empty" */
async function refreshStartPhase(): Promise<void> {
  if (services === undefined) return;
  try {
    startPhase = (await listPersonas(personasDir)).length === 0 ? "empty" : "startup";
  } catch (error) {
    warn(`인격 목록을 읽지 못했습니다: ${errorText(error)}`);
    startPhase = "startup";
  }
  postStartStates();
}

function showStartWindow(): void {
  const [existing] = startEntries();
  if (existing !== undefined) {
    focusWindow(existing.window);
    return;
  }
  const window = createAppWindow({ kind: "start", title: productName(app), onReloadGaveUp: showReloadGaveUp });
  const id = window.id;
  const commands = createStartCommands({
    post: (message) => post(window, message),
    services: () => services,
    // 다 만들면 인격 유무를 다시 보아 목록(startup)으로 돌아온다
    onCreated: refreshStartPhase,
  });
  const entry: StartEntry = { kind: "start", ...entryBase(window), commands };
  entries.set(id, entry);
  windowManager.add({ id, kind: "start", focus: () => focusWindow(window) });
  watchFind(entry);
  window.on("closed", () => {
    commands.close();
    entries.delete(id);
    windowManager.remove(id);
  });
  // 서비스가 이미 준비됐으면(대화 창을 모두 닫아 다시 연 경우) 인격 유무를 다시 본다
  void refreshStartPhase();
}

/** 운영체제 언어 목록(UI 언어 system용) */
function systemLanguages(): string[] {
  const preferred = app.getPreferredSystemLanguages();
  return preferred.length > 0 ? preferred : [app.getLocale()];
}

function currentUiSettings(): UiSettings {
  return uiSettings(appConfig.read(), systemLanguages());
}

function settingsMessage(): MainToRenderer {
  return { channel: "settings:changed", settings: currentUiSettings() };
}

function currentTheme(): GuiTheme {
  return menuSettings.currentTheme();
}

/** 혼잣말·밝기·언어·단축키가 바뀌었다: 밝기 적용, 모든 창에 settings:changed, 메뉴 다시 만들기(spec D15) */
function applySettings(): void {
  menuSettings.reset();
  nativeTheme.themeSource = currentTheme();
  broadcast(settingsMessage());
  rebuildMenu();
}

function closeStartWindows(): void {
  for (const entry of startEntries()) entry.window.close();
}

function startReady(entry: StartEntry): void {
  post(entry.window, { channel: "window:state", state: startWindowState(entry.window.id) });
  post(entry.window, settingsMessage());
  markReady(entry);
  // 화면을 다시 불러왔으면 인격 만들기 중 기다리던 질문을 다시 보낸다
  entry.commands.ready();
}

// ---- 관리 창 ----

/** 여는 중인 관리 창. 거의 동시에 두 번 열어도 하나만 만든다 */
let openingManage: Promise<void> | undefined;

function manageEntry(): ManageEntry | undefined {
  const id = windowManager.manageWindowId();
  const entry = id === undefined ? undefined : entries.get(id);
  return entry?.kind === "manage" ? entry : undefined;
}

function postToManage(message: MainToRenderer): void {
  const entry = manageEntry();
  if (entry !== undefined) post(entry.window, message);
}

/** 관리 창 상태를 다시 보낸다(닫혀 있으면 처리기가 건너뛴다) */
function refreshManage(): Promise<void> {
  return manageHost.refreshState();
}

/** 관리 창을 연다. 이미 있으면 앞으로 가져오고, section이 있으면 그 화면으로(spec D1) */
async function openManage(section?: ManageSection): Promise<void> {
  if (quitting) return;
  if (section !== undefined) {
    // 다음에 열 때의 화면으로 적는다. 지금 창은 열려 있으면 아래에서, 새로 열면 첫 ready() 뒤 manage:navigate로 바꾼다
    await manageHost.setManageSection(section).catch((error: unknown) => warn(`${APP_STATE_WRITE_FAILED_MESSAGE}: ${errorText(error)}`));
  }
  const existing = manageEntry();
  if (existing !== undefined) {
    // 화면 저장이 실패했어도 요청한 화면으로 간다
    if (section !== undefined) post(existing.window, { channel: "manage:navigate", section });
    focusWindow(existing.window);
    return;
  }
  openingManage ??= createManageWindow(section).finally(() => {
    openingManage = undefined;
  });
  await openingManage;
}

async function createManageWindow(section: ManageSection | undefined): Promise<void> {
  const { manage } = await appStateStore.read();
  if (quitting) return;
  const window = createAppWindow({
    kind: "manage",
    title: productName(app),
    bounds: manage?.bounds,
    onBoundsChanged: (bounds) => void updateAppState((state) => withManageBounds(state, bounds)),
    onReloadGaveUp: showReloadGaveUp,
  });
  const id = window.id;
  const entry: ManageEntry = { kind: "manage", ...entryBase(window), ...(section === undefined ? {} : { openSection: section }) };
  entries.set(id, entry);
  windowManager.setManageWindow(id);
  watchFind(entry);
  // 단축키 기록 중에 화면을 다시 불러오면 기록이 끝나지 않으므로 메뉴 단축키를 되살린다.
  // 다시 불러오는 화면은 닫기 질문에 답할 수 없으므로 저장 안 한 편집 표시도 지운다(그 편집은 이미 사라졌다)
  window.webContents.on("did-start-loading", () => {
    window.webContents.setIgnoreMenuShortcuts(false);
    manageClose.reset();
  });
  window.webContents.on("render-process-gone", () => manageClose.reset());
  // 멈춘 동안은 닫기를 막지 않고, 되살아나면 화면이 알린 편집 표시로 다시 지킨다
  window.on("unresponsive", () => manageClose.setUnresponsive(true));
  window.on("responsive", () => manageClose.setUnresponsive(false));
  window.on("close", (event) => {
    if (readyToQuit) return;
    if (manageClose.onClose()) event.preventDefault();
  });
  window.on("closed", () => {
    manageClose.reset();
    entries.delete(id);
    windowManager.remove(id);
  });
}

// ---- 대화 창 ----

/** 기록이 있는 세션만 창 관리자에 등록한다(같은 세션을 두 창에서 열지 않게) */
function syncSession(windowId: number): void {
  const entry = chatEntry(windowId);
  const managed = windowManager.get(windowId);
  if (entry === undefined || managed === undefined) return;
  const sessionId = entry.host.hasRecord ? entry.host.sessionId : undefined;
  if (managed.sessionId !== sessionId) windowManager.setSession(windowId, sessionId);
}

function makeHost(window: BrowserWindow, cwd: string, persona: string, appServices: AppServices): ConversationHost {
  const windowId = window.id;
  return createConversationHost({
    attachments: attachmentStore,
    windowId,
    cwd,
    persona,
    services: appServices,
    post: (message) => {
      post(window, message);
      // 첫 입력으로 기록이 생기면 turn_result 등의 상태 보내기 때 세션을 등록한다
      if (message.channel === "window:state") syncSession(windowId);
    },
    open: openConversation,
    readWorkspace: () => readWorkspaceInfo({ cwd }),
    projectRoot: () => projectRootOf(cwd),
    settings: currentUiSettings,
    carryState: () => chatEntry(windowId)?.carry.state() ?? { phase: "idle" },
    nextRequestId: () => ++lastRequestId,
    cost: { brief: (sessionId) => costReader.brief(sessionId), subscribe: onUsageCall },
    actions: {
      // /clear는 이어받지 않는다
      newConversation: (name, inNewWindow) => newConversation(windowId, name, inNewWindow, false),
      openSession: (sessionId, inNewWindow) => openSession(windowId, sessionId, inNewWindow),
      openSessionSheet: () => post(window, menuActionToMessage("openSessions")),
    },
  });
}

/** 인격을 잡은 다른 창이 있으면 그 창을 앞으로 가져오고 이유를 알린다 */
function focusPersonaHolder(persona: string, exceptId?: number): boolean {
  const holder = windowManager.holderOfPersona(persona);
  if (holder === undefined || holder.id === exceptId) return false;
  holder.focus();
  const window = entries.get(holder.id)?.window;
  if (window !== undefined) post(window, { channel: "notice", text: personaBusyMessage(persona), level: "info" });
  return true;
}

/** 호스트를 시작한다. 대화를 열었으면 true */
function startHost(entry: ChatEntry, resume?: string, carryOver?: CarryOver): Promise<boolean> {
  const { host } = entry;
  return runHostStart({
    start: () => host.start(resume, carryOver === undefined ? undefined : { carryOver }),
    isCurrent: () => entry.host === host,
    openFailed: () => host.openFailed,
    releasePersona: () => windowManager.releasePersona(entry.window.id),
    sync: () => syncSession(entry.window.id),
    notifyError: (error) => post(entry.window, { channel: "notice", text: errorText(error), level: "warn" }),
  });
}

function rememberProject(cwd: string, persona: string): Promise<void> {
  return updateAppState((state) => touchRecentProject(state, cwd, persona, new Date()));
}

/** 대화 창을 새로 연다. 인격이 다른 창에 잡혀 있으면 그 창을 앞으로 가져오고 열지 않는다 */
async function openChatWindow(params: { cwd: string; persona: string; resume?: string }): Promise<void> {
  const appServices = services;
  if (appServices === undefined || quitting) return;
  if (focusPersonaHolder(params.persona)) return;
  const { windowBounds } = await appStateStore.read();
  if (quitting) return;
  // 이미 열린 대화 창과 같은 자리면 조금 비켜 연다
  const openBounds = chatEntries().map((entry) => entry.window.getBounds());
  const window = createAppWindow({
    kind: "chat",
    title: productName(app),
    bounds: nextChatBounds(windowBounds, openBounds),
    onBoundsChanged: (bounds) => void updateAppState((state) => ({ ...state, windowBounds: bounds })),
    onReloadGaveUp: showReloadGaveUp,
  });
  const id = window.id;
  windowManager.add({ id, kind: "chat", cwd: params.cwd, focus: () => focusWindow(window) });
  const claim = windowManager.claimPersona(id, params.persona);
  if (!claim.ok) {
    // 상태를 읽는 사이 다른 창이 잡았다
    windowManager.remove(id);
    window.destroy();
    claim.holder.focus();
    return;
  }
  const entry: ChatEntry = {
    kind: "chat",
    ...entryBase(window),
    cwd: params.cwd,
    host: makeHost(window, params.cwd, params.persona, appServices),
    carry: makeCarryFlow(window),
    files: projectFiles(params.cwd),
    closing: false,
  };
  entries.set(id, entry);
  watchFind(entry);
  watchChatClose(entry);
  await rememberProject(params.cwd, params.persona);
  closeStartWindows();
  void startHost(entry, params.resume);
}

/** 창의 이어가기 흐름. 호스트는 부를 때마다 창의 지금 것을 본다 */
function makeCarryFlow(window: BrowserWindow): CarryFlow {
  const id = window.id;
  return createCarryFlow({
    host: () => chatEntry(id)?.host,
    displayNameOf: async (persona) => {
      const loaded = await loadProfile(persona, personasDir);
      return loaded.ok ? loaded.profile.displayName : persona;
    },
    reserve: (persona) => {
      const claim = windowManager.reservePersona(id, persona);
      return claim.ok ? claim : { ok: false, focusHolder: () => void focusPersonaHolder(persona, id) };
    },
    release: () => windowManager.releaseReservation(id),
    switchPersona: async (persona, carryOver) => {
      const entry = chatEntry(id);
      return entry === undefined ? undefined : switchPersona(entry, persona, undefined, carryOver);
    },
    post: (message) => post(window, message),
    warn: (text) => {
      console.warn(text);
      post(window, { channel: "notice", text, level: "warn" });
    },
  });
}

/** 창을 닫거나 앱을 끝낼 때 흐름을 그만둔다. 예약은 부르는 즉시 풀린다 */
function cancelCarry(entry: ChatEntry): void {
  void entry.carry.cancel().catch((error: unknown) => console.warn(`${CARRY_CANCEL_FAILED_MESSAGE}: ${errorText(error)}`));
}

/** 파일 접근과 화면(WindowState.projectRoot)이 함께 쓰는 루트. 찾지 못하면 cwd를 루트로 본다 */
function projectRootOf(cwd: string): Promise<string> {
  return findProjectRoot(cwd).catch(() => cwd);
}

function projectFiles(cwd: string): Promise<FileAccess> {
  return projectRootOf(cwd).then((root) => createFileAccess({ root, shell }));
}

/** 창 닫기: 호스트를 닫은 뒤 창을 없앤다. 남은 대화 창이 없으면 시작 창 */
function watchChatClose(entry: ChatEntry): void {
  const { window } = entry;
  const id = window.id;
  const forget = (): void => {
    entries.delete(id);
    windowManager.remove(id);
  };
  window.on("close", (event) => {
    // 종료 단계에서는 호스트를 이미 닫았다. 여기서 막으면 종료가 취소된다
    if (readyToQuit) {
      forget();
      return;
    }
    event.preventDefault();
    if (entry.closing) return;
    entry.closing = true;
    // 창 관리자에서 지우기 전에 흐름을 그만둔다
    cancelCarry(entry);
    void entry.host
      .close()
      .catch((error: unknown) => console.warn(`대화를 닫지 못했습니다: ${errorText(error)}`))
      .finally(() => {
        forget();
        if (!window.isDestroyed()) window.destroy();
        if (!quitting && chatEntries().length === 0) showStartWindow();
      });
  });
}

/**
 * 같은 창에서 인격을 바꾼다: 잠금 확인 → 지금 호스트 닫기 → 인격 잡기 → 새 호스트.
 * 새 호스트의 시작이 끝나면 그 호스트를 돌려준다. 바꾸지 못했거나 대화를 열지 못했으면 undefined
 */
async function switchPersona(
  entry: ChatEntry,
  persona: string,
  resume?: string,
  carryOver?: CarryOver,
): Promise<ConversationHost | undefined> {
  const appServices = services;
  const id = entry.window.id;
  if (appServices === undefined || quitting) return;
  if (focusPersonaHolder(persona, id)) return;
  await entry.host.close();
  // 닫는 사이 창이 닫혔으면(종료·창 닫기) 새 호스트를 만들지 않는다
  if (quitting || entry.closing || !entries.has(id)) return;
  windowManager.setSession(id, undefined);
  const claim = windowManager.claimPersona(id, persona);
  if (!claim.ok) {
    // 닫는 사이 다른 창이 그 인격을 잡았다. 대화가 없는 창은 닫는다
    claim.holder.focus();
    entry.window.close();
    return;
  }
  const host = makeHost(entry.window, entry.cwd, persona, appServices);
  entry.host = host;
  await rememberProject(entry.cwd, persona);
  const opened = await startHost(entry, resume, carryOver);
  return opened && entry.host === host && !entry.closing ? host : undefined;
}

/** carry면 지금 대화를 이어받는다(새 창에서는 무시) */
async function newConversation(windowId: number, persona: string, inNewWindow: boolean, carry: boolean): Promise<void> {
  const entry = chatEntry(windowId);
  if (entry === undefined || quitting) return;
  if (inNewWindow) {
    await openChatWindow({ cwd: entry.cwd, persona });
    return;
  }
  // 이어가기가 도는 동안은 창의 대화를 바꾸지 않는다
  if (entry.carry.active) return;
  const samePersona = persona === entry.host.persona;
  // 기록이 없는 대화는 이어받을 것이 없어 이어받지 않는 새 대화로 연다
  if (carry && entry.host.hasRecord) {
    await (samePersona ? entry.carry.summarize() : entry.carry.handOff(persona));
    return;
  }
  if (samePersona) {
    if (await entry.host.replaceSession()) syncSession(windowId);
    return;
  }
  await switchPersona(entry, persona);
}

/** 이전 세션을 이 창에 연 뒤 다른 인격에게 넘긴다 */
async function continueWithPersona(windowId: number, sessionId: string, persona: string): Promise<void> {
  const entry = chatEntry(windowId);
  if (entry === undefined || entry.carry.active) return;
  // 넘길 인격이 다른 창에 있으면 세션을 열기 전에 그 창으로 옮긴다(spec 6.1)
  if (focusPersonaHolder(persona, windowId)) return;
  await openSession(windowId, sessionId, false);
  // 그 세션을 열지 못했으면(다른 창에서 열림·턴 중·읽기 실패) 지금 대화를 넘기지 않는다
  if (!entry.host.hasRecord || entry.host.sessionId !== sessionId) return;
  // 연 세션이 이미 그 인격의 대화면 넘길 것이 없다
  if (persona === entry.host.persona) return;
  await entry.carry.handOff(persona);
}

/** 같은 세션을 여는 중이면 무시한다(두 번째 열기가 창 관리자 확인을 함께 통과하지 않게) */
async function openSession(windowId: number, sessionId: string, inNewWindow: boolean): Promise<void> {
  if (quitting || openingSessions.has(sessionId)) return;
  // 이어가기가 도는 동안은 이 창의 대화를 바꾸지 않는다(새 창으로 여는 것은 된다)
  if (!inNewWindow && chatEntry(windowId)?.carry.active === true) return;
  openingSessions.add(sessionId);
  try {
    await openSessionNow(windowId, sessionId, inNewWindow);
  } finally {
    openingSessions.delete(sessionId);
  }
}

async function openSessionNow(windowId: number, sessionId: string, inNewWindow: boolean): Promise<void> {
  const entry = chatEntry(windowId);
  const appServices = services;
  if (entry === undefined || appServices === undefined) return;
  if (entry.host.hasRecord && entry.host.sessionId === sessionId) return;
  // 다른 창에서 열린 세션이면 그 창으로 옮긴다
  if (windowManager.focusIfOpen({ sessionId }, windowId)) return;
  // 세션의 인격으로 연다(인격 없이 만든 세션은 지금 인격으로)
  let persona = entry.host.persona;
  try {
    persona = (await appServices.records.open(sessionId, entry.cwd))?.header.persona ?? persona;
  } catch (error) {
    warn(`세션 기록을 읽지 못했습니다: ${errorText(error)}`);
    return;
  }
  if (inNewWindow) {
    await openChatWindow({ cwd: entry.cwd, persona, resume: sessionId });
    return;
  }
  if (persona === entry.host.persona) {
    if (await entry.host.replaceSession(sessionId)) syncSession(windowId);
    return;
  }
  await switchPersona(entry, persona, sessionId);
}

// ---- 프로젝트 열기 ----

async function pickFolder(from: BrowserWindow | undefined): Promise<string | undefined> {
  const options: OpenDialogOptions = { properties: ["openDirectory", "createDirectory"] };
  const result = from === undefined ? await dialog.showOpenDialog(options) : await dialog.showOpenDialog(from, options);
  return result.canceled ? undefined : result.filePaths[0];
}

/** 폴더 → 인격 고르기 → 이미 열린 창이면 그 창 → 대화 창 */
async function openProject(from: BrowserWindow | undefined, path: string | undefined): Promise<void> {
  if (quitting) return;
  if (services === undefined) {
    if (from !== undefined) post(from, { channel: "notice", text: START_NOT_READY_MESSAGE, level: "info" });
    return;
  }
  const folder = path ?? (await pickFolder(from));
  if (folder === undefined) return;
  if (!isDirectory(folder)) {
    if (from !== undefined) post(from, { channel: "notice", text: `${FOLDER_NOT_FOUND_MESSAGE}: ${folder}`, level: "warn" });
    return;
  }
  // 이미 그 프로젝트를 연 창이 있으면 그 창으로
  const opened = windowManager.chatWindows().find((window) => window.cwd === folder);
  if (opened !== undefined) {
    opened.focus();
    closeStartWindows();
    return;
  }

  const state = await appStateStore.read();
  const project = state.recentProjects.find((recent) => recent.path === folder);
  const personas = await listPersonas(personasDir);
  // 다른 창에 잡힌 인격은 고르지 않는다
  const free = personas.filter((name) => windowManager.holderOfPersona(name) === undefined);
  const persona = choosePersona({ project, appLastPersona: state.lastPersona, personas: free });
  if (persona === undefined) {
    if (personas.length === 0) {
      // 인격이 없으면 시작 창이 만들기를 안내한다
      startPhase = "empty";
      showStartWindow();
      postStartStates();
      return;
    }
    const preferred = choosePersona({ project, appLastPersona: state.lastPersona, personas });
    if (preferred !== undefined) windowManager.focusIfOpen({ persona: preferred });
    if (from !== undefined) post(from, { channel: "notice", text: ALL_PERSONAS_BUSY_MESSAGE, level: "info" });
    return;
  }
  await openChatWindow({ cwd: folder, persona });
}

// ---- 목록 ----

async function personaCards(): Promise<PersonaCard[]> {
  const names = orderPersonaNames(await listPersonas(personasDir), await appStateStore.read());
  const calmFace = faceFor(readMood(0, 0));
  return Promise.all(
    names.map(async (name): Promise<PersonaCard> => {
      const loaded = await loadProfile(name, personasDir).catch(() => undefined);
      const profile = loaded?.ok === true ? loaded.profile : undefined;
      const card: PersonaCard = {
        name,
        displayName: profile?.displayName ?? name,
        summary: profile?.summary ?? "",
        color: personaColor(name),
        face: calmFace,
      };
      const holder = windowManager.holderOfPersona(name);
      if (holder !== undefined) card.openInWindow = holder.id;
      return card;
    }),
  );
}

/** 터미널 입력창과 같은 규칙: 빈 입력과 직전과 같은 입력은 기록하지 않는다 */
function appendHistory(line: string): void {
  if (line.trim() === "") return;
  const history = loadHistory(historyFile);
  if (history[0] === line) return;
  saveHistory([line, ...history].slice(0, HISTORY_SIZE));
}

// ---- 찾기 ----

function watchFind(entry: Entry): void {
  entry.window.webContents.on("found-in-page", (_event, result) => {
    if (!result.finalUpdate) return;
    post(entry.window, { channel: "find:result", matches: result.matches, active: result.activeMatchOrdinal });
  });
}

// ---- IPC ----

function required<T>(value: T | undefined, name: InvokeName): T {
  if (value === undefined) throw new Error(`잘못된 인자입니다: ${name}`);
  return value;
}

function hostOf(entry: Entry): ConversationHost | undefined {
  return entry.kind === "chat" && !entry.closing ? entry.host : undefined;
}

function carryOf(entry: Entry): CarryFlow | undefined {
  return entry.kind === "chat" && !entry.closing ? entry.carry : undefined;
}

/** 대화 창의 파일 접근. 시작 창은 프로젝트가 없어 모든 경로가 밖이다 */
function filesOf(entry: Entry): Promise<FileAccess> | undefined {
  return entry.kind === "chat" ? entry.files : undefined;
}

async function setStartingCredit(usd: number): Promise<SetStartingCreditResult> {
  try {
    await resetStartingCredit(usd, dayKey(new Date()), configRoot);
  } catch (error) {
    // 시트가 사전 문구로 실패를 보이므로 창 알림은 내지 않고 자세한 이유만 남긴다
    console.warn(`시작 잔액을 바꾸지 못했습니다: ${errorText(error)}`);
    return { ok: false, reason: "write" };
  }
  // 잔액은 모든 창의 상태 줄과 관리 창에 보인다
  await refreshCostSummaries();
  void refreshManage();
  return { ok: true };
}

/** 열린 대화 창마다 비용 요약을 다시 보낸다(가격표·확정 금액·잔액이 바뀌었을 때) */
async function refreshCostSummaries(): Promise<void> {
  await Promise.all(chatEntries().flatMap((entry) => (entry.closing ? [] : [entry.host.postCostSummary()])));
}

/** 가격표를 바꿨으면 금액이 바로 바뀌게 비용 요약을 다시 보낸다(spec D21) */
async function afterPriceChange(result: Promise<SettingsResult>): Promise<SettingsResult> {
  const settled = await result;
  if (settled.ok) void refreshCostSummaries();
  return settled;
}

/**
 * 채널마다 처리기. 빠진 채널이 있으면 컴파일 오류. 대화 호스트가 없는 창(시작 창)의 대화 호출은 무시하되,
 * 명령(/persona-create)과 그 질문 답은 시작 창 명령 처리로 보낸다
 */
const handlers: Record<InvokeName, (entry: Entry, args: unknown[]) => unknown> = {
  ready: (entry) => {
    if (entry.kind === "start") {
      startReady(entry);
      return;
    }
    if (entry.kind === "manage") {
      post(entry.window, settingsMessage());
      markReady(entry);
      const section = entry.openSection;
      entry.openSection = undefined;
      return manageHost.refreshState().then(() => {
        if (section !== undefined) post(entry.window, { channel: "manage:navigate", section });
      });
    }
    entry.host.ready();
    markReady(entry);
    // 패널 폭·접힘은 앱 상태에 있어 대화 호스트가 아니라 여기서 보낸다
    return panelsStateMessage(appStateStore).then((message) => post(entry.window, message));
  },
  send: (entry, args) => {
    const { text, files, imageIds } = required(parseSendArgs(args), "send");
    hostOf(entry)?.send(text, files, imageIds);
  },
  interrupt: (entry) => hostOf(entry)?.interrupt(),
  compact: (entry, args) => hostOf(entry)?.compact(required(parseCompactArgs(args), "compact").instruction),
  setMode: (entry, args) => hostOf(entry)?.setMode(required(parseModeArgs(args), "setMode")),
  setModel: (entry, args) => hostOf(entry)?.setModel(required(parseStringArg(args), "setModel")),
  listModels: async (entry) => (await hostOf(entry)?.listModels()) ?? [],
  runCommand: (entry, args) => {
    const line = required(parseStringArg(args), "runCommand");
    // 끝까지 기다린 뒤 resolve한다(화면은 끝난 뒤 인격 목록을 다시 읽는다)
    return entry.kind === "start" ? entry.commands.runCommand(line) : hostOf(entry)?.runCommand(line);
  },
  answerPermission: (entry, args) => {
    const { id, decision } = required(parseAnswerPermissionArgs(args), "answerPermission");
    hostOf(entry)?.answerPermission(id, decision);
  },
  answerQuestion: (entry, args) => {
    const { id, answers } = required(parseAnswerQuestionArgs(args), "answerQuestion");
    if (entry.kind === "start") entry.commands.answerQuestion(id, answers);
    else hostOf(entry)?.answerQuestion(id, answers);
  },
  listSessions: async (entry) => {
    if (entry.kind !== "chat" || services === undefined) return [];
    const summaries = await services.records.list(entry.cwd, SESSION_LIST_LIMIT);
    return sessionCards(summaries, {
      runnerId: CLAUDE_SDK_RUNNER_ID,
      windowOfSession: (sessionId) => windowManager.holderOfSession(sessionId)?.id,
      excludeSessionId: entry.host.hasRecord ? entry.host.sessionId : undefined,
    });
  },
  listPersonas: () => personaCards(),
  newConversation: (entry, args) => {
    const { persona, inNewWindow, carry } = required(parseNewConversationArgs(args), "newConversation");
    return newConversation(entry.window.id, persona, inNewWindow, carry);
  },
  openSession: (entry, args) => {
    const { sessionId, inNewWindow } = required(parseOpenSessionArgs(args), "openSession");
    return openSession(entry.window.id, sessionId, inNewWindow);
  },
  readHistory: () => loadHistory(historyFile),
  appendHistory: (_entry, args) => appendHistory(required(parseStringArg(args), "appendHistory")),
  listRecentProjects: async () => recentProjectCards(await appStateStore.read(), isDirectory, homedir()),
  openProject: (entry, args) => openProject(entry.window, required(parseOpenProjectArgs(args), "openProject").path),
  removeRecentProject: (_entry, args) => {
    const path = required(parseStringArg(args), "removeRecentProject");
    return updateAppState((state) => ({
      ...state,
      recentProjects: state.recentProjects.filter((project) => project.path !== path),
    }));
  },
  retryApiKey: () => retryStartup(),
  setPanels: (_entry, args) => {
    const panels = required(parsePanelsArgs(args), "setPanels");
    return updateAppState((state) => ({ ...state, panels }));
  },
  findInPage: (entry, args) => {
    const { text, forward } = required(parseFindArgs(args), "findInPage");
    // 같은 글을 이어 찾으면 다음 결과로 옮긴다
    entry.window.webContents.findInPage(text, { forward, findNext: entry.findText === text });
    entry.findText = text;
  },
  listDir: async (entry, args) => {
    const path = required(parsePathArg(args), "listDir");
    const files = await filesOf(entry);
    return files === undefined ? { error: "outside" } : files.listDir(path);
  },
  readFile: async (entry, args) => {
    const path = required(parsePathArg(args), "readFile");
    const files = await filesOf(entry);
    return files === undefined ? { kind: "error", reason: "outside" } : files.readFile(path);
  },
  openPath: async (entry, args) => {
    const path = required(parsePathArg(args), "openPath");
    return (await filesOf(entry))?.openPath(path) ?? false;
  },
  revealPath: async (entry, args) => {
    const path = required(parsePathArg(args), "revealPath");
    return (await filesOf(entry))?.revealPath(path) ?? false;
  },
  pathsExist: async (entry, args) => {
    const paths = required(parsePathsArg(args), "pathsExist");
    return (await filesOf(entry))?.pathsExist(paths) ?? paths.map(() => false);
  },
  costDetail: (entry) => costReader.detail(hostOf(entry)?.sessionId),
  setStartingCredit: (_entry, args) => setStartingCredit(required(parseUsdArg(args), "setStartingCredit")),
  stopFindInPage: (entry) => {
    entry.window.webContents.stopFindInPage("clearSelection");
    delete entry.findText;
  },
  continueWithPersona: (entry, args) => {
    const { sessionId, persona } = required(parseContinueWithPersonaArgs(args), "continueWithPersona");
    return continueWithPersona(entry.window.id, sessionId, persona);
  },
  resolveCarryFailure: (entry, args) => {
    const choice = required(parseCarryChoice(args), "resolveCarryFailure");
    return carryOf(entry)?.resolveFailure(choice);
  },
  retryGreeting: (entry) => carryOf(entry)?.retryGreeting(),
  prepareAttachment: (_entry, args) =>
    attachmentStore.prepare(required(parsePrepareAttachmentArgs(args), "prepareAttachment")),
  attachmentThumb: (_entry, args) => attachmentStore.thumbnail(required(parsePathArg(args), "attachmentThumb")),
  openManage: (_entry, args) => {
    // 화면을 고르지 않으면 마지막 화면으로 연다
    const section = args[0] === undefined ? undefined : required(parseManageSection(args), "openManage");
    return openManage(section);
  },
  manageState: () => manageHost.manageState(),
  setManageSection: (_entry, args) => manageHost.setManageSection(required(parseManageSection(args), "setManageSection")),
  // 키 글이 틀려도 던지지 않고 처리기가 invalid 상태로 돌려준다(오류 문구에 키를 싣지 않게)
  saveKey: (_entry, args) => manageHost.saveKey(required(parseKeyKind(args), "saveKey"), parseKeyValue(args) ?? ""),
  deleteKey: (_entry, args) => manageHost.deleteKey(required(parseKeyKind(args), "deleteKey")),
  checkKey: (_entry, args) => manageHost.checkKey(required(parseKeyKind(args), "checkKey")),
  setGeneral: (_entry, args) => manageHost.setGeneral(required(parseGeneralPatch(args), "setGeneral")),
  setPrice: (_entry, args) => {
    const { model, price } = required(parsePriceArgs(args), "setPrice");
    return afterPriceChange(manageHost.setPrice(model, price));
  },
  resetPrices: () => afterPriceChange(manageHost.resetPrices()),
  syncCost: () => manageHost.syncCost(),
  listAppKeys: () => manageHost.listAppKeys(),
  setAppKeyId: (_entry, args) => manageHost.setAppKeyId(required(parseAppKeyIdArg(args), "setAppKeyId")),
  setShortcut: (_entry, args) => {
    const { action, key } = required(parseShortcutArgs(args), "setShortcut");
    return manageHost.setShortcut(action, key);
  },
  // key가 null이면 처리기가 invalid로 거절한다
  forceShortcut: (_entry, args) => {
    const { action, key } = required(parseShortcutArgs(args), "forceShortcut");
    return manageHost.forceShortcut(action, key);
  },
  resetShortcuts: () => manageHost.resetShortcuts(),
  setRecordingShortcut: (entry, args) => {
    const on = required(parseRecordingArg(args), "setRecordingShortcut");
    // 관리 창에서 단축키를 기록하는 동안 메뉴 단축키가 먼저 먹지 않게 한다(spec 5.5)
    if (entry.kind === "manage") entry.window.webContents.setIgnoreMenuShortcuts(on);
  },
  readRulebook: (entry) => {
    manageOnly(entry, "readRulebook");
    return rulebookPage.read();
  },
  saveRulebook: (entry, args) => {
    manageOnly(entry, "saveRulebook");
    const { text, baseVersion, force } = required(parseSaveRulebookArgs(args), "saveRulebook");
    return rulebookPage.save(text, baseVersion, force);
  },
  rulebookFiles: (entry, args) => {
    manageOnly(entry, "rulebookFiles");
    return rulebookPage.files(required(parseOpenProjectArgs(args), "rulebookFiles").path);
  },
  openRulebookFile: (entry, args) => {
    manageOnly(entry, "openRulebookFile");
    return rulebookPage.open(required(parsePathArg(args), "openRulebookFile"));
  },
  skillList: (entry, args) => {
    manageOnly(entry, "skillList");
    return skillsPage.list(required(parseOpenProjectArgs(args), "skillList").path);
  },
  skillFiles: (entry, args) => {
    manageOnly(entry, "skillFiles");
    return skillsPage.files(required(parseSkillIdArg(args), "skillFiles"));
  },
  readSkillFile: (entry, args) => {
    manageOnly(entry, "readSkillFile");
    const { id, file } = required(parseReadSkillFileArgs(args), "readSkillFile");
    return skillsPage.readFile(id, file);
  },
  saveSkillFile: (entry, args) => {
    manageOnly(entry, "saveSkillFile");
    const { id, file, text, baseVersion, force } = required(parseSaveSkillFileArgs(args), "saveSkillFile");
    return skillsPage.saveFile(id, file, text, baseVersion, force);
  },
  setSkillEnabled: (entry, args) => {
    manageOnly(entry, "setSkillEnabled");
    const { id, enabled } = required(parseSetSkillEnabledArgs(args), "setSkillEnabled");
    return skillsPage.setEnabled(id, enabled);
  },
  createSkill: (entry, args) => {
    manageOnly(entry, "createSkill");
    const { name, description } = required(parseCreateSkillArgs(args), "createSkill");
    return skillsPage.create(name, description);
  },
  deleteSkill: (entry, args) => {
    manageOnly(entry, "deleteSkill");
    return skillsPage.remove(required(parseSkillIdArg(args), "deleteSkill"));
  },
  revealSkill: (entry, args) => {
    manageOnly(entry, "revealSkill");
    return skillsPage.reveal(required(parseSkillIdArg(args), "revealSkill"));
  },
  setManageDirty: (entry, args) => {
    manageOnly(entry, "setManageDirty");
    manageClose.setDirty(required(parseRecordingArg(args), "setManageDirty"));
  },
  closeManage: (entry) => {
    manageOnly(entry, "closeManage");
    manageClose.closeManage();
  },
};

function registerIpc(): void {
  for (const name of INVOKE_CHANNELS) {
    ipcMain.handle(invokeChannel(name), async (event, ...args: unknown[]) => {
      const entry = entryOf(event.sender);
      if (entry === undefined) throw new Error("알 수 없는 창입니다");
      return handlers[name](entry, args);
    });
  }
}

// ---- 메뉴 ----

function focusedWindow(): BrowserWindow | undefined {
  return BrowserWindow.getFocusedWindow() ?? undefined;
}

function sendToFocused(action: UiMenuAction): void {
  const window = focusedWindow();
  if (window !== undefined && entries.has(window.id)) post(window, menuActionToMessage(action));
}

/**
 * 공용 기능 전에 저장된 설정(밝기·언어·단축키)을 읽어 적용한다. 설정을 읽지 못하면 경고 없이 기본값.
 * 잘못된 값의 경고는 여기서 내지 않고, API 키를 읽은 뒤 loadServices 경로(result.warnings)에서 나온다.
 */
async function applySavedSettings(): Promise<void> {
  try {
    appConfig.setFallback((await readUserConfig(configRoot)).config);
  } catch {
    appConfig.setFallback({});
  }
  nativeTheme.themeSource = currentTheme();
}

function zoom(dir: "in" | "out" | "reset"): void {
  const contents = focusedWindow()?.webContents;
  if (contents === undefined) return;
  const level = dir === "reset" ? 0 : contents.getZoomLevel() + (dir === "in" ? ZOOM_STEP : -ZOOM_STEP);
  contents.setZoomLevel(level);
}

function rebuildMenu(): void {
  const settings = currentUiSettings();
  const template = buildMenuTemplate({
    productName: productName(app),
    showThinking: settings.showThinking,
    theme: currentTheme(),
    language: settings.language,
    shortcuts: settings.shortcuts,
    actions: {
      openManage: () => void openManage(),
      newConversation: () => sendToFocused("newConversation"),
      newWindow: () => sendToFocused("newWindow"),
      openProject: () => void openProject(focusedWindow(), undefined),
      openSessions: () => sendToFocused("openSessions"),
      closeWindow: () => focusedWindow()?.close(),
      togglePersonaPanel: () => sendToFocused("togglePersonaPanel"),
      toggleSidePanel: () => sendToFocused("toggleSidePanel"),
      focusInput: () => sendToFocused("focusInput"),
      find: () => sendToFocused("find"),
      toggleShowThinking: () => void menuSettings.toggleShowThinking(),
      setTheme: (theme) => void menuSettings.setTheme(theme),
      zoom,
    },
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---- 시작·종료 ----

/** 시작 창을 오류 화면으로. 다시 확인(retryApiKey)으로 처음부터 다시 돈다 */
function showStartError(message: string, kind?: ScreenErrorKind): void {
  startPhase = "error";
  startError = message;
  startErrorKind = kind;
  postStartStates();
}

/**
 * API 키 → 앱 설정 → 공용 기능. 어느 단계가 실패해도 시작 창을 오류 화면으로 두고
 * retryApiKey를 기다린다(시작 창이 loading에 머물지 않게)
 */
function loadServices(): Promise<void> {
  loadingServices ??= (async () => {
    startPhase = "loading";
    startError = undefined;
    startErrorKind = undefined;
    postStartStates();
    const result = await loadAppServicesSteps({
      readApiKey: () => readApiKey(),
      readUserConfig: () => readUserConfig(configRoot),
      create: (keys, config) =>
        createAppServices({
          apiKey: keys.api,
          userConfig: config,
          onWarning: warn,
          configDir: configRoot,
          ...(app.isPackaged ? { claudeExecutablePath: join(process.resourcesPath, PACKAGED_CLAUDE_PATH) } : {}),
        }),
    });
    if (!result.ok) {
      showStartError(result.message, result.kind);
      return;
    }
    services = result.services;
    for (const warning of result.warnings) warn(warning);
    void result.services.migration.done.then(postStartStates);
    await prepareServices(result.services);
  })()
    .catch((error: unknown) => showStartError(`${START_FAILED_PREFIX}: ${errorText(error)}`))
    .finally(() => {
      loadingServices = undefined;
    });
  return loadingServices;
}

/** 공용 기능을 만든 뒤의 준비 단계. 실패하면 오류 화면으로 두고, 다시 확인이 이 단계만 다시 돈다 */
async function prepareServices(appServices: AppServices): Promise<void> {
  try {
    // 알림 채널은 프로세스 공용이라 한 번만 구독해 모든 창에 보낸다
    if (!noticesSubscribed) {
      appServices.notices.subscribe((text, kind) => notifyAll(text, kind === "info" ? "info" : "warn"));
      noticesSubscribed = true;
    }
    nativeTheme.themeSource = currentTheme();
    broadcast(settingsMessage());
    rebuildMenu();
    // Admin 키가 있으면 첫 동기화와 1시간 타이머(다시 확인으로 이 단계를 다시 돌면 처음부터)
    costSync.start();
    // 관리 창이 열려 있으면 공용 기능으로 읽는 값(가져올 설정 수 등)을 다시 보낸다
    void refreshManage();
    startError = undefined;
    startErrorKind = undefined;
    await refreshStartPhase();
  } catch (error) {
    showStartError(`${START_FAILED_PREFIX}: ${errorText(error)}`);
  }
}

/** 시작 창의 "다시 확인" */
async function retryStartup(): Promise<void> {
  const action = retryAction({ hasServices: services !== undefined, phase: startPhase });
  if (action === "load") await loadServices();
  else if (action === "prepare" && services !== undefined) {
    startPhase = "loading";
    startError = undefined;
    startErrorKind = undefined;
    postStartStates();
    await prepareServices(services);
  }
}

async function boot(): Promise<void> {
  // Dock에서 연 앱은 셸 PATH를 모르므로 로그인 셸 환경을 먼저 적용한다. 실패하면 시작 창에 알린다
  const shellEnv = await loadLoginShellEnv({});
  if ("error" in shellEnv) warn(shellEnv.error);
  else applyShellEnv(process.env, shellEnv.env);
  await loadServices();
}

/** 모든 대화를 닫고, 옮기기 중이면 알린 뒤 끝날 때까지 기다리고 끝낸다 */
async function shutdown(): Promise<void> {
  costSync.stop();
  await Promise.allSettled(
    chatEntries().map((entry) => {
      cancelCarry(entry);
      return entry.host.close();
    }),
  );
  if (services !== undefined) {
    await waitForMigrationBeforeExit(services.migration, (line) => {
      void dialog.showMessageBox({ message: line, buttons: ["확인"] });
    });
  }
  readyToQuit = true;
  app.quit();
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
    const window = focusedWindow() ?? BrowserWindow.getAllWindows()[0];
    if (window === undefined) showStartWindow();
    else focusWindow(window);
  });

  app.on("before-quit", (event) => {
    if (readyToQuit) return;
    event.preventDefault();
    if (quitting) return;
    // 관리 창에 저장 안 한 편집이 있으면 묻는다. 화면이 저장·버리기 뒤 closeManage로 종료를 이어 간다
    if (manageClose.onQuit()) return;
    quitting = true;
    // 대화를 닫고 옮기기를 기다리는 동안 관리 창에서 고친 글은 지킬 수 없으므로 편집을 받지 않게 한다
    postToManage({ channel: "manage:quitting" });
    void shutdown();
  });

  void app.whenReady().then(async () => {
    installContentSecurityPolicy();
    registerIpc();
    await applySavedSettings(); // 서비스 로드와 무관하게, 창과 메뉴를 만들기 전에 적용한다
    rebuildMenu();
    // 셸 환경·키를 읽는 동안 시작 창은 phase "loading"으로 보인다
    showStartWindow();
    void boot();
    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) showStartWindow();
    });
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
}
