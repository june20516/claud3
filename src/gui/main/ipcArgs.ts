// 화면이 invoke로 보낸 인자(unknown[])를 좁힌다. 맞지 않으면 undefined. Electron을 모른다.
import { isAbsolute } from "node:path";
import { normalizeKeyInput, type KeyKind } from "../../auth.js";
import { isRecord } from "../../harness/guards.js";
import type { PermissionMode } from "../../harness/events.js";
import type { PermissionDecision, UserQuestionAnswers } from "../../harness/prompts.js";
import type { ModelPrice } from "../../harness/pricing.js";
import { parsePermissionMode } from "../../permissionModes.js";
import { isGuiTheme, isUiLanguage, readPrice } from "../../userConfig.js";
import {
  ATTACHMENT_MAX_PER_MESSAGE,
  ATTACHMENT_MAX_SOURCE_BYTES,
  CREDIT_MAX_USD,
  MANAGE_SECTIONS,
  MODEL_NAME_PATTERN,
  SIDE_TABS,
  isPositiveNumber,
  isRatio,
  mergeSummaryBlocks,
  type CarryChoice,
  type GeneralSettings,
  type ManageSection,
  type PanelsState,
} from "../shared/ipc.js";
import { SHORTCUT_ACTIONS, type ShortcutAction } from "../shared/shortcuts.js";

const DECISIONS: readonly PermissionDecision[] = ["allow", "deny", "always", "allowAcceptEdits"];
const CARRY_CHOICES: readonly CarryChoice[] = ["retry", "fresh", "cancel"];

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function isRequestId(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

function isDecision(value: unknown): value is PermissionDecision {
  return typeof value === "string" && (DECISIONS as readonly string[]).includes(value);
}

function isAnswers(value: unknown): value is UserQuestionAnswers {
  return isRecord(value) && !Array.isArray(value) && Object.values(value).every((item) => typeof item === "string");
}

export function parseStringArg(args: unknown[]): string | undefined {
  const [value] = args;
  return typeof value === "string" ? value : undefined;
}

export function parseSendArgs(args: unknown[]): { text: string; files: string[]; imageIds: string[] } | undefined {
  const [text, files, imageIds] = args;
  if (typeof text !== "string" || !isStringArray(files) || !isStringArray(imageIds)) return undefined;
  if (imageIds.length > ATTACHMENT_MAX_PER_MESSAGE) return undefined;
  return { text, files, imageIds };
}

export function parseCompactArgs(args: unknown[]): { instruction: string | undefined } | undefined {
  const [instruction] = args;
  if (instruction === undefined) return { instruction: undefined };
  return typeof instruction === "string" ? { instruction } : undefined;
}

export function parseModeArgs(args: unknown[]): PermissionMode | undefined {
  const value = parseStringArg(args);
  return value === undefined ? undefined : parsePermissionMode(value);
}

export function parseAnswerPermissionArgs(args: unknown[]): { id: number; decision: PermissionDecision } | undefined {
  const [id, decision] = args;
  if (!isRequestId(id) || !isDecision(decision)) return undefined;
  return { id, decision };
}

export function parseAnswerQuestionArgs(
  args: unknown[],
): { id: number; answers: UserQuestionAnswers | undefined } | undefined {
  const [id, answers] = args;
  if (!isRequestId(id)) return undefined;
  if (answers === undefined) return { id, answers: undefined };
  return isAnswers(answers) ? { id, answers } : undefined;
}

export function parseNewConversationArgs(
  args: unknown[],
): { persona: string; inNewWindow: boolean; carry: boolean } | undefined {
  const [persona, inNewWindow, carry] = args;
  if (!isNonEmptyString(persona) || typeof inNewWindow !== "boolean" || typeof carry !== "boolean") return undefined;
  return { persona, inNewWindow, carry };
}

export function parseContinueWithPersonaArgs(args: unknown[]): { sessionId: string; persona: string } | undefined {
  const [sessionId, persona] = args;
  if (!isNonEmptyString(sessionId) || !isNonEmptyString(persona)) return undefined;
  return { sessionId, persona };
}

export function parseCarryChoice(args: unknown[]): CarryChoice | undefined {
  const [value] = args;
  return CARRY_CHOICES.find((choice) => choice === value);
}

/** 붙여넣은 그림에는 이름이 없다. 원본 크기 상한을 넘는 바이트는 받지 않는다 */
export function parsePrepareAttachmentArgs(args: unknown[]): { name?: string; bytes: Uint8Array } | undefined {
  const [input] = args;
  if (!isRecord(input)) return undefined;
  const { name, bytes } = input;
  if (!(bytes instanceof Uint8Array) || bytes.length > ATTACHMENT_MAX_SOURCE_BYTES) return undefined;
  if (name === undefined) return { bytes };
  return typeof name === "string" ? { name, bytes } : undefined;
}

export function parseOpenSessionArgs(args: unknown[]): { sessionId: string; inNewWindow: boolean } | undefined {
  const [sessionId, inNewWindow] = args;
  if (!isNonEmptyString(sessionId) || typeof inNewWindow !== "boolean") return undefined;
  return { sessionId, inNewWindow };
}

/** 경로가 없으면 폴더 고르기 창을 띄운다. 끌어 놓은 폴더 경로는 절대 경로여야 한다 */
export function parseOpenProjectArgs(args: unknown[]): { path: string | undefined } | undefined {
  const [path] = args;
  if (path === undefined) return { path: undefined };
  return typeof path === "string" && isAbsolute(path) ? { path } : undefined;
}

export function parsePanelsArgs(args: unknown[]): PanelsState | undefined {
  const [panels] = args;
  if (!isRecord(panels)) return undefined;
  const { personaWidth, personaCollapsed, sideWidth, sideCollapsed, sideTab, summaryBlocks, portrait } = panels;
  if (!isPositiveNumber(personaWidth) || !isPositiveNumber(sideWidth)) return undefined;
  if (typeof personaCollapsed !== "boolean" || typeof sideCollapsed !== "boolean") return undefined;
  const tab = SIDE_TABS.find((known) => known === sideTab);
  if (tab === undefined) return undefined;
  if (!Array.isArray(summaryBlocks)) return undefined;
  if (!isRecord(portrait) || !isRatio(portrait.x) || !isRatio(portrait.y)) return undefined;
  return {
    personaWidth,
    personaCollapsed,
    sideWidth,
    sideCollapsed,
    sideTab: tab,
    summaryBlocks: mergeSummaryBlocks(summaryBlocks),
    portrait: { x: portrait.x, y: portrait.y },
  };
}

/** 파일·폴더 경로: 비어 있지 않은 문자열 */
export function parsePathArg(args: unknown[]): string | undefined {
  const [path] = args;
  return isNonEmptyString(path) ? path : undefined;
}

const PATHS_MAX = 500;

export function parsePathsArg(args: unknown[]): string[] | undefined {
  const [paths] = args;
  return isStringArray(paths) && paths.length <= PATHS_MAX ? paths : undefined;
}

/** 금액: 유한한 0 이상 */
export function parseUsdArg(args: unknown[]): number | undefined {
  const [usd] = args;
  // 화면 시트와 같은 상한을 main에서도 지킨다
  return typeof usd === "number" && Number.isFinite(usd) && usd >= 0 && usd <= CREDIT_MAX_USD ? usd : undefined;
}

export function parseFindArgs(args: unknown[]): { text: string; forward: boolean } | undefined {
  const [text, forward] = args;
  if (!isNonEmptyString(text) || typeof forward !== "boolean") return undefined;
  return { text, forward };
}

export function parseManageSection(args: unknown[]): ManageSection | undefined {
  const [value] = args;
  return MANAGE_SECTIONS.find((section) => section === value);
}

export function parseKeyKind(args: unknown[]): KeyKind | undefined {
  const [kind] = args;
  return kind === "api" || kind === "admin" ? kind : undefined;
}

/** `saveKey(kind, value)`의 value. 앞뒤 공백을 자른 값을 돌려준다 */
export function parseKeyValue(args: unknown[]): string | undefined {
  const [, value] = args;
  return typeof value === "string" ? normalizeKeyInput(value) : undefined;
}

/** 아는 키만 옮긴다. 아는 키의 타입이 틀리면 전부 거절한다 */
export function parseGeneralPatch(args: unknown[]): Partial<GeneralSettings> | undefined {
  const [input] = args;
  if (!isRecord(input) || Array.isArray(input)) return undefined;
  const patch: Partial<GeneralSettings> = {};
  if ("permissionMode" in input) {
    const mode = typeof input.permissionMode === "string" ? parsePermissionMode(input.permissionMode) : undefined;
    if (mode === undefined) return undefined;
    patch.permissionMode = mode;
  }
  if ("showThinking" in input) {
    if (typeof input.showThinking !== "boolean") return undefined;
    patch.showThinking = input.showThinking;
  }
  if ("theme" in input) {
    if (!isGuiTheme(input.theme)) return undefined;
    patch.theme = input.theme;
  }
  if ("uiLanguage" in input) {
    if (!isUiLanguage(input.uiLanguage)) return undefined;
    patch.uiLanguage = input.uiLanguage;
  }
  if ("rulebookNames" in input) {
    if (!isStringArray(input.rulebookNames)) return undefined;
    patch.rulebookNames = input.rulebookNames;
  }
  if ("holidays" in input) {
    if (!isStringArray(input.holidays)) return undefined;
    patch.holidays = input.holidays;
  }
  return patch;
}

/** price가 null이면 고친 가격을 지운다 */
export function parsePriceArgs(args: unknown[]): { model: string; price: ModelPrice | null } | undefined {
  const [model, input] = args;
  if (typeof model !== "string" || !MODEL_NAME_PATTERN.test(model)) return undefined;
  if (input === null) return { model, price: null };
  const price = readPrice(input);
  return price === undefined ? undefined : { model, price };
}

/** 키 글 길이 상한. 키 글의 뜻(예약 키·수정키)은 관리 창 처리기가 `validateAccelerator`로 본다 */
const SHORTCUT_TEXT_MAX = 100;

/** 바꿀 수 있는 동작과 키 글. key가 null인 뜻은 부르는 쪽이 정한다 */
export function parseShortcutArgs(args: unknown[]): { action: ShortcutAction; key: string | null } | undefined {
  const [actionName, key] = args;
  const action = SHORTCUT_ACTIONS.find((spec) => !spec.fixed && spec.action === actionName)?.action;
  if (action === undefined) return undefined;
  if (key === null) return { action, key };
  if (typeof key !== "string" || key.length > SHORTCUT_TEXT_MAX) return undefined;
  return { action, key };
}

const APP_KEY_ID_MAX = 200;

/** `setAppKeyId(id)`의 비용 API 키 id */
export function parseAppKeyIdArg(args: unknown[]): string | undefined {
  const [id] = args;
  return isNonEmptyString(id) && id.length <= APP_KEY_ID_MAX ? id : undefined;
}

/** `setRecordingShortcut(on)` */
export function parseRecordingArg(args: unknown[]): boolean | undefined {
  const [on] = args;
  return typeof on === "boolean" ? on : undefined;
}

/** 룰북 버전: 내용의 sha256(16진수 64자) */
const RULEBOOK_VERSION_PATTERN = /^[0-9a-f]{64}$/;

/** 룰북 저장 인자. 크기 상한은 처리기가 보고 tooLarge로 답한다 */
export function parseSaveRulebookArgs(args: unknown[]): { text: string; baseVersion: string; force: boolean } | undefined {
  const [text, baseVersion, force] = args;
  if (typeof text !== "string" || typeof force !== "boolean") return undefined;
  if (typeof baseVersion !== "string" || !RULEBOOK_VERSION_PATTERN.test(baseVersion)) return undefined;
  return { text, baseVersion, force };
}

/** 스킬 id: 폴더 절대 경로 */
export function parseSkillIdArg(args: unknown[]): string | undefined {
  const [id] = args;
  return typeof id === "string" && isAbsolute(id) ? id : undefined;
}

/** 파일이 목록에 든 것인지는 처리기가 본다 */
export function parseReadSkillFileArgs(args: unknown[]): { id: string; file: string } | undefined {
  const id = parseSkillIdArg(args);
  const file = args[1];
  return id !== undefined && isNonEmptyString(file) ? { id, file } : undefined;
}

export function parseSaveSkillFileArgs(
  args: unknown[],
): { id: string; file: string; text: string; baseVersion: string; force: boolean } | undefined {
  const target = parseReadSkillFileArgs(args);
  const content = parseSaveRulebookArgs(args.slice(2));
  return target !== undefined && content !== undefined ? { ...target, ...content } : undefined;
}

export function parseSetSkillEnabledArgs(args: unknown[]): { id: string; enabled: boolean } | undefined {
  const id = parseSkillIdArg(args);
  const enabled = args[1];
  return id !== undefined && typeof enabled === "boolean" ? { id, enabled } : undefined;
}

/** 이름·설명 규칙은 처리기가 보고 invalid로 답한다 */
export function parseCreateSkillArgs(args: unknown[]): { name: string; description: string } | undefined {
  const [name, description] = args;
  return typeof name === "string" && typeof description === "string" ? { name, description } : undefined;
}
