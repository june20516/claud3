// 화면이 invoke로 보낸 인자(unknown[])를 좁힌다. 맞지 않으면 undefined. Electron을 모른다.
import { isAbsolute } from "node:path";
import { isRecord } from "../../harness/guards.js";
import type { PermissionMode } from "../../harness/events.js";
import type { PermissionDecision, UserQuestionAnswers } from "../../harness/prompts.js";
import { parsePermissionMode } from "../../permissionModes.js";
import {
  CREDIT_MAX_USD,
  SIDE_TABS,
  isPositiveNumber,
  isRatio,
  mergeSummaryBlocks,
  type CarryChoice,
  type PanelsState,
} from "../shared/ipc.js";
import { ATTACHMENT_LIMITS } from "./attachments.js";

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
  if (imageIds.length > ATTACHMENT_LIMITS.maxPerMessage) return undefined;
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
  if (!(bytes instanceof Uint8Array) || bytes.length > ATTACHMENT_LIMITS.maxSourceBytes) return undefined;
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
