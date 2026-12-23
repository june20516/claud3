// main ↔ 화면 메시지 계약 (I/O 없음). 화면이 import하므로 하네스 모듈은 타입으로만 가져온다.
import type { KeyKind } from "../../auth.js";
import type { HarnessEvent, PermissionMode } from "../../harness/events.js";
import type { PermissionDecision, PermissionRequest, UserQuestionAnswers, UserQuestionRequest } from "../../harness/prompts.js";
import type { ModelOption } from "../../harness/runner.js";
import type { PersonaDisplay } from "../../persona/display.js";
import type { CostApprox, ModelPrice } from "../../harness/pricing.js";
import type { SelectablePermissionMode } from "../../permissionModes.js";
import type { GuiTheme, UiLanguage } from "../../userConfig.js";
import { isRecord } from "../../harness/guards.js";
import { SHORTCUT_ACTIONS, type ShortcutAction } from "./shortcuts.js";

export type PermissionCardRequest = Omit<PermissionRequest, "signal">;
export type QuestionSource = "ask_user" | "command" | "startup";
export type QuestionCardRequest = Omit<UserQuestionRequest, "signal"> & { source: QuestionSource };
export type ScreenPhase = "loading" | "startup" | "empty" | "chat" | "error";
/** 오류 화면의 종류. "apiKey"면 키체인에 키가 없어 시작 창이 등록 안내를 보인다 */
export type ScreenErrorKind = "apiKey";

export interface WindowState {
  windowId: number;
  cwd: string;
  /** 파일 접근과 같은 findProjectRoot(cwd) 결과. 아직 모르거나 읽지 못하면 없고, 화면은 cwd로 대체한다 */
  projectRoot?: string;
  cwdLabel: string;
  branch?: string;
  persona: PersonaDisplay;
  model?: string;
  mode: PermissionMode;
  phase: ScreenPhase;
  errorMessage?: string;
  errorKind?: ScreenErrorKind;
  migrating: boolean;
  busy: boolean;
  /** 지금 세션에 기록 파일이 있다(이어받을 것이 있다). 대화 창만 보낸다 */
  hasRecord?: boolean;
}

export interface SessionCard {
  sessionId: string;
  title: string;
  lastModified: number;
  persona?: string;
  resumable: boolean;
  reason?: string;
  openInWindow?: number;
}

/** 그림 원본 하나의 크기 상한 */
export const ATTACHMENT_MAX_SOURCE_BYTES = 20 * 1024 * 1024;
/** 저장하는 그림의 긴 변 상한(px) */
export const ATTACHMENT_MAX_EDGE = 1568;
/** 한 메시지에 싣는 그림 수 상한 */
export const ATTACHMENT_MAX_PER_MESSAGE = 5;

/** 화면이 붙인 그림을 main이 준비한 결과. 그림은 id로 보낸다 */
export type AttachmentResult =
  | { ok: true; kind: "image"; id: string; name: string; thumb: string }
  | { ok: false; name: string; reason: string };

/** 교체 중 보낸 말 하나. images는 저장된 그림 경로 */
export interface ResentInput {
  text: string;
  /** 그림 파일 경로(그리기용) */
  images?: string[];
  /** 그 그림의 main 첨부 id. 이 턴이 실패하면 다시 보내기가 같은 id를 보낸다 */
  imageIds?: string[];
}

/** 이어받기가 실패했을 때 사용자의 선택 */
export type CarryChoice = "retry" | "fresh" | "cancel";

/** 이어가기 진행 상태: 요약 중 → 넘기는 중, 실패하면 어느 단계였는지 */
export type CarryState =
  | { phase: "idle" }
  | { phase: "summarizing" }
  | { phase: "handoff"; toDisplayName: string }
  | { phase: "failed"; kind: "summary" | "handoff" };

export interface PersonaCard {
  name: string;
  displayName: string;
  summary: string;
  color: string;
  face: string;
  openInWindow?: number;
}

export interface RecentProject {
  path: string;
  label: string;
  /** 홈 아래면 ~로 줄인 경로(화면은 홈을 모른다) */
  pathLabel: string;
  lastUsedAt: string;
  lastPersona?: string;
  missing: boolean;
}

export type SideTab = "summary" | "diff" | "files" | "generated" | "work" | "cost" | "plan";
export type SummaryBlockId = "diff" | "work" | "cost" | "generated" | "files" | "plan";
export interface SummaryBlockState {
  id: SummaryBlockId;
  collapsed: boolean;
}

export interface PanelsState {
  personaWidth: number;
  personaCollapsed: boolean;
  sideWidth: number;
  sideCollapsed: boolean;
  sideTab: SideTab;
  summaryBlocks: SummaryBlockState[];
  /** 초상화 위치(0~1 비율) */
  portrait: { x: number; y: number };
}

/** 유한한 숫자 */
export function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** 유한한 양수 */
export function isPositiveNumber(value: unknown): value is number {
  return isFiniteNumber(value) && value > 0;
}

/** 0~1 사이 유한한 숫자 */
export function isRatio(value: unknown): value is number {
  return isFiniteNumber(value) && value >= 0 && value <= 1;
}

export const SIDE_TABS: readonly SideTab[] = ["summary", "diff", "files", "generated", "work", "cost", "plan"];
export const SUMMARY_BLOCK_IDS: readonly SummaryBlockId[] = ["diff", "work", "cost", "generated", "files", "plan"];

/** 패널 상태 기본값. main(앱 상태)과 화면이 함께 쓴다. 쓰는 쪽이 고치지 못하게 함수로 새 복사본을 준다 */
export function defaultPanels(): PanelsState {
  return {
    personaWidth: 280,
    personaCollapsed: false,
    sideWidth: 360,
    sideCollapsed: false,
    sideTab: "summary",
    summaryBlocks: SUMMARY_BLOCK_IDS.map((id) => ({ id, collapsed: false })),
    portrait: { x: 0, y: 0 },
  };
}

export const DEFAULT_PANELS: PanelsState = defaultPanels();

/** 시작 잔액 바꾸기 결과. 실패는 코드만 담고 화면이 사전 문구로 보인다 */
export type SetStartingCreditResult = { ok: true } | { ok: false; reason: "write" };

/** 시작 잔액 상한(달러). 화면의 시트와 main의 인자 검사(`setStartingCredit`)가 함께 쓴다 */
export const CREDIT_MAX_USD = 1_000_000;

/** 가격표에 둘 수 있는 모델 이름. 화면의 모델 추가와 main의 인자 검사(`setPrice`)가 함께 쓴다 */
export const MODEL_NAME_PATTERN = /^[a-z0-9.-]{1,100}$/;

/** 저장된 요약 블록을 정리한다: 모르는 id·중복은 버리고 빠진 id는 기본 순서대로 끝에 붙인다 */
export function mergeSummaryBlocks(saved: unknown): SummaryBlockState[] {
  const result: SummaryBlockState[] = [];
  const seen = new Set<SummaryBlockId>();
  if (Array.isArray(saved)) {
    for (const item of saved) {
      if (!isRecord(item)) continue;
      const id = SUMMARY_BLOCK_IDS.find((known) => known === item.id);
      if (id === undefined || seen.has(id)) continue;
      seen.add(id);
      result.push({ id, collapsed: item.collapsed === true });
    }
  }
  for (const id of SUMMARY_BLOCK_IDS) {
    if (!seen.has(id)) result.push({ id, collapsed: false });
  }
  return result;
}

export interface DirEntry {
  name: string;
  path: string;
  isDir: boolean;
  ignored: boolean;
}

export interface DirListing {
  entries: DirEntry[];
  /** 개수 제한으로 보이지 않은 항목 수 */
  more: number;
}

export type FileView =
  | { kind: "text"; text: string; language?: string }
  | { kind: "image"; dataUrl: string }
  | { kind: "hidden"; reason: "tooLarge" | "binary" }
  | { kind: "error"; reason: "outside" | "unreadable" };

export interface CostRow {
  at: string;
  /** sent = 입력 + 캐시 읽기 + 캐시 쓰기, received = 출력 */
  models: { model: string; sent: number; received: number; usd: number; approx?: CostApprox }[];
  usd: number;
  approx?: CostApprox;
  /** 이 턴 앞에 쌓인 인격 호출 묶음 */
  persona?: { count: number; usd: number; byPurpose: { purpose: string; count: number; usd: number }[] };
}

/** 기간 금액(spec D8). 확정이 없으면 `usd`(추정)만 */
export interface PeriodCost {
  usd: number;
  confirmedUsd?: number;
  /** 확정 기준 시각(`data_refreshed_at`을 UTC 정각으로 내린 ISO 시각) */
  confirmedUntil?: string;
  estimatedUsd?: number;
}

/** 확정 금액 동기화 상태를 비용 패널에 보일 만큼 줄인 값 */
export type CostSyncState = "disabled" | "needsKeyChoice" | "ok" | "failed";

export interface CostDetail {
  /** 늘 추정(spec D9) */
  sessionUsd: number;
  today: PeriodCost;
  month: PeriodCost;
  startingCreditUsd: number;
  remainingUsd: number;
  /** 잔액에서 뺀 사용분이 모두 확정분인지(spec D23). 추정이 섞이면 거짓 */
  remainingConfirmed: boolean;
  confirmedUntil?: string;
  syncState: CostSyncState;
  startedOn?: string;
  rows: CostRow[];
  readFailed: boolean;
}

export interface CostBrief {
  sessionUsd: number;
  today: PeriodCost;
  remaining: { usd: number; confirmed: boolean };
}

/** 동기화 실패 이유. 화면이 사전으로 문구를 고른다 */
export type CostSyncErrorCode = "auth" | "network" | "format" | "write";

/** 확정 금액 동기화 상태(spec 4.3). Admin 키가 없으면 disabled, 앱 키 id를 못 정하면 needsKeyChoice */
export type CostSyncStatus =
  | { state: "disabled" }
  | { state: "needsKeyChoice" }
  | { state: "idle" | "running"; syncedAt?: string; refreshedAt?: string; lastError?: CostSyncErrorCode };

/** 앱 키 id를 고를 때 보이는 Admin API 키 목록 한 줄 */
export interface AppKeyChoice {
  id: string;
  name: string;
  hint: string;
  createdAt: string;
}

export const MANAGE_SECTIONS = [
  "persona",
  "harness:rulebook",
  "harness:skills",
  "harness:mcp",
  "harness:hooks",
  "harness:permissions",
  "harness:generated",
  "harness:import",
  "settings:keys",
  "settings:general",
  "settings:cost",
  "settings:shortcuts",
] as const;

/** 관리 창의 화면 */
export type ManageSection = (typeof MANAGE_SECTIONS)[number];

/**
 * 키 저장·삭제 실패. invalid는 저장할 수 없는 키 글, keychain은 키체인 명령 실패,
 * configBroken·configWrite는 키는 바꿨지만 변경 날짜(API 키면 키 id 지우기)를 설정 파일에 쓰지 못함
 */
export type KeyErrorCode = "invalid" | "keychain" | "configBroken" | "configWrite";

/** 키 한 종류의 상태. 키 값은 싣지 않는다 */
export interface KeyStatus {
  registered: boolean;
  changedOn?: string;
  /** 연결 확인 결과 */
  check?: "ok" | "unauthorized" | "failed";
  checkedAt?: string;
  error?: KeyErrorCode;
}

export interface GeneralSettings {
  permissionMode: SelectablePermissionMode;
  showThinking: boolean;
  theme: GuiTheme;
  uiLanguage: UiLanguage;
  rulebookNames: string[];
  holidays: string[];
}

/** 관리 창이 그리는 상태 전부 */
export interface ManageState {
  section: ManageSection;
  keys: { api: KeyStatus; admin: KeyStatus; apiKeyId?: string };
  general: GeneralSettings;
  prices: { model: string; price: ModelPrice; isDefault: boolean; defaultPrice?: ModelPrice }[];
  startingCredit: { usd: number; startedOn?: string };
  sync: CostSyncStatus;
  shortcuts: { action: ShortcutAction; key: string; defaultKey: string; fixed: boolean }[];
  importPending: number;
}

/**
 * 단축키를 바꾼 결과. conflict는 그 키를 이미 쓰는 동작, reject는 줄 수 없는 키(invalid는 읽을 수 없는 키 글이나
 * 바꿀 수 없는 동작), configBroken은 설정 파일이 깨져 저장하지 않음
 */
export type ShortcutResult =
  | { ok: true }
  | { ok: false; reason: "configBroken" }
  | { conflict: ShortcutAction }
  | { reject: "reserved" | "needsModifier" | "invalid" };

/** 관리 창에서 고치는 글 파일(룰북·스킬)의 크기 상한(UTF-8 바이트). 화면과 main이 함께 쓴다 */
export const TEXT_FILE_MAX_BYTES = 1024 * 1024;
export const RULEBOOK_MAX_BYTES = TEXT_FILE_MAX_BYTES;

/** 전역 룰북 읽기. version은 내용의 sha256(파일이 없으면 빈 글의 것). 읽지 못하면 오류 코드 */
export type RulebookDoc = { text: string; version: string } | { error: "read" };

/**
 * 글 파일(룰북·스킬) 저장 결과. conflict는 지금 디스크가 바탕 version과 다름, tooLarge는 상한을 넘어 저장하지 않음,
 * write는 쓰기 실패
 */
export type TextSaveResult = { ok: true; version: string } | { ok: false; reason: "conflict" | "tooLarge" | "write" };
export type RulebookSaveResult = TextSaveResult;

/** 대화가 읽는 룰북 파일 한 줄 */
export interface RulebookFile {
  path: string;
  /** 홈 아래면 ~로 줄인 경로 */
  display: string;
  kind: "global" | "project";
  /** 파일이 없거나 비었다(전역 룰북만) */
  empty: boolean;
}

/** 프로젝트 하나에서 대화가 읽는 룰북 파일 목록(읽는 순서). 최근 프로젝트가 없으면 projects가 비고 전역만 */
export type RulebookFiles =
  | { projects: { path: string; label: string }[]; selected?: string; files: RulebookFile[] }
  | { error: "read" };

/** 스킬 목록 한 줄 */
export interface SkillRow {
  /** 스킬 폴더 절대 경로 */
  id: string;
  name: string;
  description: string;
  origin: "app" | "plugin" | "project";
  /** origin이 plugin일 때 플러그인 이름 */
  plugin?: string;
  enabled: boolean;
  /** 켜져 있지만 앞 출처의 같은 이름이 이겨 쓰이지 않는다 */
  shadowed: boolean;
}

/** 스킬 목록(대화가 읽는 순서). 최근 프로젝트가 없으면 selected·projectTrusted가 없다 */
export type SkillList =
  | { projects: { path: string; label: string }[]; selected?: string; projectTrusted?: boolean; skills: SkillRow[] }
  | { error: "read" };

/** 스킬 폴더의 파일 상대 경로(`SKILL.md`가 맨 앞)와 다 보이지 못한 수 */
export interface SkillFileList {
  files: string[];
  more: number;
}

/** 스킬 파일 읽기. binary는 UTF-8 글이 아님, tooLarge는 상한을 넘음 */
export type SkillFileDoc = { text: string; version: string } | { error: "read" | "binary" | "tooLarge" };

export type SkillCreateResult = { ok: true; id: string } | { ok: false; reason: "invalid" | "exists" | "write" };

export const SKILL_NAME_MAX = 64;
export const SKILL_DESCRIPTION_MAX = 1024;
const SKILL_NAME_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** 새 스킬 이름: 소문자·숫자·하이픈(폴더 이름이 된다) */
export function isSkillName(name: string): boolean {
  return name.length <= SKILL_NAME_MAX && SKILL_NAME_PATTERN.test(name);
}

/** 줄바꿈은 공백으로 바꾸고 앞뒤 공백을 자른다 */
export function normalizeSkillDescription(text: string): string {
  return text.replace(/\s*[\r\n]+\s*/g, " ").trim();
}

/** 다듬은(`normalizeSkillDescription`) 설명이 비지 않고 상한 안인지. `---`는 `SKILL.md` 앞머리를 끝내므로 받지 않는다 */
export function isSkillDescription(description: string): boolean {
  return description !== "" && description !== "---" && [...description].length <= SKILL_DESCRIPTION_MAX;
}

export type SettingsResult = { ok: true } | { ok: false; reason: "configBroken" | "keychain" | "invalid" };

export type UiOpenTarget =
  | "sessionSheet" | "newConversation" | "newWindow" | "compact" | "find" | "focusInput" | "togglePersonaPanel" | "toggleSidePanel";

export type MainToRenderer =
  | { channel: "session:event"; event: HarnessEvent }
  | { channel: "persona:display"; display: PersonaDisplay }
  | { channel: "notice"; text: string; level: "info" | "warn" }
  | { channel: "permission:request"; id: number; request: PermissionCardRequest }
  | { channel: "question:request"; id: number; request: QuestionCardRequest }
  | { channel: "request:cancel"; id: number }
  | { channel: "command:print"; text: string }
  | { channel: "window:state"; state: WindowState }
  | {
      channel: "settings:changed";
      settings: { showThinking: boolean; language: "ko" | "en"; shortcuts: Record<ShortcutAction, string> };
    }
  /** 관리 창 상태 */
  | { channel: "manage:state"; state: ManageState }
  /**
   * 관리 창을 그 화면으로 연다(메뉴·비용 탭 링크 등 열기 요청). 화면은 이것과 첫 `manage:state`에서만 화면을 바꾸고,
   * 그 밖의 `manage:state`의 section은 따르지 않는다(화면 저장이 실패해도 고른 화면을 되돌리지 않게)
   */
  | { channel: "manage:navigate"; section: ManageSection }
  /** 저장 안 한 편집이 있어 관리 창 닫기(앱 종료 포함)를 막았다. 화면이 묻고 `closeManage()`로 닫는다 */
  | { channel: "manage:closeRequested" }
  /** 앱 종료가 시작됐다(막을 편집이 없었다). 관리 창은 그 뒤의 편집을 받지 않는다 */
  | { channel: "manage:quitting" }
  | { channel: "ui:open"; target: UiOpenTarget }
  | { channel: "find:result"; matches: number; active: number }
  /** 앱 상태에 기억한 패널 폭·접힘. 대화 창이 ready()를 부르면 main이 보낸다 */
  | { channel: "panels:state"; panels: PanelsState }
  /**
   * 빈 새 대화가 됐다(새 호스트 시작, 같은 인격 새 대화·/clear). 화면은 대화·카드·대기 메시지를 비운다.
   * 이전 세션 열기는 보내지 않는다(history가 대화를 갈아 끼운다).
   */
  | { channel: "conversation:reset" }
  /** 교체 중 사용자가 보낸 말(그림은 저장된 경로)을 새 대화(비우기·history 뒤)에 사용자 줄로 다시 그린다 */
  | { channel: "conversation:resent"; items: ResentInput[] }
  /** 도구 호출로 파일이 만들어졌다(생성물 목록을 다시 확인할 때) */
  | { channel: "tool:created"; toolUseId: string }
  /** 비용 요약(상태 줄·요약 블록) */
  | { channel: "cost:summary"; cost: CostBrief }
  /** 이어가기 진행 줄·실패 시트 */
  | { channel: "carry:state"; state: CarryState }
  /** 인수인계를 마쳤다 → 화면에 구분선을 그린다 */
  | { channel: "carry:handoffDone"; toDisplayName: string }
  /** 새 인격의 첫 마디를 받지 못했다 → 화면에 다시 시도를 보인다 */
  | { channel: "greeting:failed" };

export interface AppApi {
  on(listener: (message: MainToRenderer) => void): () => void;
  /** 화면이 구독을 마쳤다 → main이 상태·기다리던 요청을 다시 보낸다 */
  ready(): Promise<void>;
  send(text: string, files: string[], imageIds: string[]): Promise<void>;
  interrupt(): Promise<void>;
  compact(instruction?: string): Promise<void>;
  setMode(mode: PermissionMode): Promise<void>;
  setModel(model: string): Promise<void>;
  listModels(): Promise<ModelOption[]>;
  runCommand(line: string): Promise<void>;
  answerPermission(id: number, decision: PermissionDecision): Promise<void>;
  answerQuestion(id: number, answers: UserQuestionAnswers | undefined): Promise<void>;
  listSessions(): Promise<SessionCard[]>;
  listPersonas(): Promise<PersonaCard[]>;
  /** carry면 지금 대화를 이어받는다 */
  newConversation(persona: string, inNewWindow: boolean, carry: boolean): Promise<void>;
  /** 이전 세션을 다른 인격과 이어간다 */
  continueWithPersona(sessionId: string, persona: string): Promise<void>;
  resolveCarryFailure(choice: CarryChoice): Promise<void>;
  retryGreeting(): Promise<void>;
  prepareAttachment(input: { name?: string; bytes: Uint8Array }): Promise<AttachmentResult>;
  /** 저장해 둔 그림의 data URL. 저장 폴더 밖이거나 읽지 못하면 undefined */
  attachmentThumb(path: string): Promise<string | undefined>;
  openSession(sessionId: string, inNewWindow: boolean): Promise<void>;
  readHistory(): Promise<string[]>;
  appendHistory(line: string): Promise<void>;
  listRecentProjects(): Promise<RecentProject[]>;
  openProject(path?: string): Promise<void>;
  removeRecentProject(path: string): Promise<void>;
  retryApiKey(): Promise<void>;
  setPanels(panels: PanelsState): Promise<void>;
  listDir(path: string): Promise<DirListing | { error: "outside" | "unreadable" }>;
  readFile(path: string): Promise<FileView>;
  openPath(path: string): Promise<boolean>;
  revealPath(path: string): Promise<boolean>;
  pathsExist(paths: string[]): Promise<boolean[]>;
  costDetail(): Promise<CostDetail>;
  setStartingCredit(usd: number): Promise<SetStartingCreditResult>;
  /** webContents.findInPage, 결과는 find:result */
  findInPage(text: string, forward: boolean): Promise<void>;
  stopFindInPage(): Promise<void>;
  /** 관리 창을 연다(이미 있으면 앞으로) */
  openManage(section?: ManageSection): Promise<void>;
  manageState(): Promise<ManageState>;
  setManageSection(section: ManageSection): Promise<void>;
  saveKey(kind: KeyKind, value: string): Promise<KeyStatus>;
  deleteKey(kind: KeyKind): Promise<KeyStatus>;
  checkKey(kind: KeyKind): Promise<KeyStatus>;
  setGeneral(patch: Partial<GeneralSettings>): Promise<SettingsResult>;
  /** price가 null이면 그 모델의 고친 가격을 지운다 */
  setPrice(model: string, price: ModelPrice | null): Promise<SettingsResult>;
  resetPrices(): Promise<SettingsResult>;
  syncCost(): Promise<CostSyncStatus>;
  listAppKeys(): Promise<AppKeyChoice[]>;
  setAppKeyId(id: string): Promise<void>;
  setShortcut(action: ShortcutAction, key: string | null): Promise<ShortcutResult>;
  /** 겹치는 동작의 단축키를 비우고 바꾼다 */
  forceShortcut(action: ShortcutAction, key: string): Promise<ShortcutResult>;
  resetShortcuts(): Promise<SettingsResult>;
  /** 단축키를 기록하는 동안 메뉴 단축키를 멈춘다 */
  setRecordingShortcut(on: boolean): Promise<void>;
  readRulebook(): Promise<RulebookDoc>;
  /** baseVersion은 마지막으로 읽거나 저장한 version. force면 디스크가 달라도 덮어쓴다 */
  saveRulebook(text: string, baseVersion: string, force: boolean): Promise<RulebookSaveResult>;
  /** projectPath는 최근 프로젝트 목록에 든 것만, 아니면(없으면) 가장 최근 */
  rulebookFiles(projectPath?: string): Promise<RulebookFiles>;
  /** 마지막 rulebookFiles 결과에 든 `.md` 경로만 기본 앱으로 연다. 열었으면 true */
  openRulebookFile(path: string): Promise<boolean>;
  /** projectPath는 최근 프로젝트 목록에 든 것만, 아니면(없으면) 가장 최근. 아래 호출의 id는 마지막 결과에 든 것(과 새로 만든 것)만 받는다 */
  skillList(projectPath?: string): Promise<SkillList>;
  skillFiles(id: string): Promise<SkillFileList | { error: "read" }>;
  /** file은 `skillFiles`가 주는 상대 경로 */
  readSkillFile(id: string, file: string): Promise<SkillFileDoc>;
  /** 앱 스킬만. baseVersion·force는 `saveRulebook`과 같다 */
  saveSkillFile(id: string, file: string, text: string, baseVersion: string, force: boolean): Promise<TextSaveResult>;
  /** 앱·플러그인 스킬만. 저장했으면 true */
  setSkillEnabled(id: string, enabled: boolean): Promise<boolean>;
  createSkill(name: string, description: string): Promise<SkillCreateResult>;
  /** 앱 스킬만. 폴더째 휴지통으로 옮겼으면 true */
  deleteSkill(id: string): Promise<boolean>;
  /** Finder에서 스킬 폴더 위치만 보인다 */
  revealSkill(id: string): Promise<boolean>;
  /** 저장 안 한 편집이 있는지. 참이면 main이 창 닫기·앱 종료를 막고 `manage:closeRequested`를 보낸다 */
  setManageDirty(dirty: boolean): Promise<void>;
  /** 편집을 저장하거나 버린 뒤 관리 창을 닫는다(종료 중에 막았으면 종료를 이어 간다) */
  closeManage(): Promise<void>;
  /** webUtils.getPathForFile */
  pathForFile(file: File): string;
}

export type InvokeName = keyof Omit<AppApi, "on" | "pathForFile">;

/** invoke로 부르는 메서드 이름 전부(타입으로 `AppApi`와 어긋나면 컴파일 오류) */
export const INVOKE_CHANNELS = [
  "ready", "send", "interrupt", "compact", "setMode", "setModel", "listModels", "runCommand",
  "answerPermission", "answerQuestion", "listSessions", "listPersonas", "newConversation",
  "openSession", "readHistory", "appendHistory", "listRecentProjects", "openProject",
  "removeRecentProject", "retryApiKey", "setPanels", "findInPage", "stopFindInPage",
  "listDir", "readFile", "openPath", "revealPath", "pathsExist", "costDetail", "setStartingCredit",
  "continueWithPersona", "resolveCarryFailure", "retryGreeting", "prepareAttachment",
  "attachmentThumb",
  "openManage", "manageState", "setManageSection", "saveKey", "deleteKey", "checkKey", "setGeneral",
  "setPrice", "resetPrices", "syncCost", "listAppKeys", "setAppKeyId", "setShortcut", "forceShortcut",
  "resetShortcuts", "setRecordingShortcut",
  "readRulebook", "saveRulebook", "rulebookFiles", "openRulebookFile", "setManageDirty", "closeManage",
  "skillList", "skillFiles", "readSkillFile", "saveSkillFile", "setSkillEnabled", "createSkill", "deleteSkill",
  "revealSkill",
] as const satisfies readonly InvokeName[];

/** invoke 채널 이름은 `app:<메서드 이름>` */
export function invokeChannel(name: InvokeName): string {
  return `app:${name}`;
}

/** main → 화면 단방향 메시지가 오는 채널 */
export const MAIN_CHANNEL = "app:message";

const UI_OPEN_TARGETS: readonly string[] = [
  "sessionSheet", "newConversation", "newWindow", "compact", "find", "focusInput", "togglePersonaPanel", "toggleSidePanel",
];

function isResentInput(value: unknown): value is ResentInput {
  if (!isRecord(value) || typeof value.text !== "string") return false;
  return isOptionalStrings(value.images) && isOptionalStrings(value.imageIds);
}

function isOptionalStrings(value: unknown): boolean {
  return value === undefined || (Array.isArray(value) && value.every((item) => typeof item === "string"));
}

function isCarryState(value: unknown): value is CarryState {
  if (!isRecord(value)) return false;
  switch (value.phase) {
    case "idle":
    case "summarizing":
      return true;
    case "handoff":
      return typeof value.toDisplayName === "string";
    case "failed":
      return value.kind === "summary" || value.kind === "handoff";
    default:
      return false;
  }
}

function isSettings(value: unknown): boolean {
  if (!isRecord(value) || typeof value.showThinking !== "boolean") return false;
  if (value.language !== "ko" && value.language !== "en") return false;
  const { shortcuts } = value;
  return isRecord(shortcuts) && SHORTCUT_ACTIONS.every((spec) => typeof shortcuts[spec.action] === "string");
}

function isManageState(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return (
    (MANAGE_SECTIONS as readonly unknown[]).includes(value.section) &&
    isRecord(value.keys) &&
    isRecord(value.general) &&
    Array.isArray(value.prices) &&
    isRecord(value.startingCredit) &&
    isRecord(value.sync) &&
    Array.isArray(value.shortcuts) &&
    typeof value.importPending === "number"
  );
}

function isPeriodCost(value: unknown): value is PeriodCost {
  if (!isRecord(value) || typeof value.usd !== "number") return false;
  const optionalNumber = (field: unknown) => field === undefined || typeof field === "number";
  return (
    optionalNumber(value.confirmedUsd) &&
    optionalNumber(value.estimatedUsd) &&
    (value.confirmedUntil === undefined || typeof value.confirmedUntil === "string")
  );
}

/**
 * 계약의 메시지인지 얕게 판단한다: channel이 계약의 것이고, 그 채널의 필수 필드가 있고
 * 기본형(문자열·숫자·객체)이 맞으면 통과. 하네스 이벤트·카드 내부 같은 깊은 모양은 보지 않는다.
 */
export function isMainToRenderer(value: unknown): value is MainToRenderer {
  if (!isRecord(value)) return false;
  switch (value.channel) {
    case "session:event":
      return isRecord(value.event) && typeof value.event.type === "string";
    case "persona:display":
      return isRecord(value.display);
    case "notice":
      return typeof value.text === "string" && (value.level === "info" || value.level === "warn");
    case "permission:request":
    case "question:request":
      return typeof value.id === "number" && isRecord(value.request);
    case "request:cancel":
      return typeof value.id === "number";
    case "command:print":
      return typeof value.text === "string";
    case "window:state":
      return isRecord(value.state) && (value.state.errorKind === undefined || value.state.errorKind === "apiKey");
    case "settings:changed":
      return isSettings(value.settings);
    case "manage:state":
      return isManageState(value.state);
    case "manage:navigate":
      return (MANAGE_SECTIONS as readonly unknown[]).includes(value.section);
    case "manage:closeRequested":
    case "manage:quitting":
      return true;
    case "ui:open":
      return typeof value.target === "string" && UI_OPEN_TARGETS.includes(value.target);
    case "find:result":
      return typeof value.matches === "number" && typeof value.active === "number";
    case "panels:state":
      return (
        isRecord(value.panels) &&
        typeof value.panels.personaWidth === "number" &&
        typeof value.panels.personaCollapsed === "boolean" &&
        typeof value.panels.sideWidth === "number" &&
        typeof value.panels.sideCollapsed === "boolean" &&
        (SIDE_TABS as readonly unknown[]).includes(value.panels.sideTab) &&
        Array.isArray(value.panels.summaryBlocks) &&
        isRecord(value.panels.portrait) &&
        isFiniteNumber(value.panels.portrait.x) &&
        isFiniteNumber(value.panels.portrait.y)
      );
    case "conversation:reset":
      return true;
    case "conversation:resent":
      return Array.isArray(value.items) && value.items.every(isResentInput);
    case "tool:created":
      return typeof value.toolUseId === "string";
    case "cost:summary":
      return (
        isRecord(value.cost) &&
        typeof value.cost.sessionUsd === "number" &&
        isPeriodCost(value.cost.today) &&
        isRecord(value.cost.remaining) &&
        typeof value.cost.remaining.usd === "number" &&
        typeof value.cost.remaining.confirmed === "boolean"
      );
    case "carry:state":
      return isCarryState(value.state);
    case "carry:handoffDone":
      return typeof value.toDisplayName === "string";
    case "greeting:failed":
      return true;
    default:
      return false;
  }
}
