// 화면이 invoke로 보낸 인자(unknown[])를 좁힌다. 맞지 않으면 undefined. Electron을 모른다.
import { isAbsolute } from "node:path";
import { isRecord } from "../../harness/guards.js";
import type { PermissionMode } from "../../harness/events.js";
import type { PermissionDecision, UserQuestionAnswers } from "../../harness/prompts.js";
import { parsePermissionMode } from "../../permissionModes.js";

const DECISIONS: readonly PermissionDecision[] = ["allow", "deny", "always", "allowAcceptEdits"];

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

export function parseSendArgs(args: unknown[]): { text: string; files: string[] } | undefined {
  const [text, files] = args;
  if (typeof text !== "string" || !isStringArray(files)) return undefined;
  return { text, files };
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

export function parseNewConversationArgs(args: unknown[]): { persona: string; inNewWindow: boolean } | undefined {
  const [persona, inNewWindow] = args;
  if (!isNonEmptyString(persona) || typeof inNewWindow !== "boolean") return undefined;
  return { persona, inNewWindow };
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

export function parsePanelsArgs(args: unknown[]): { personaWidth: number; personaCollapsed: boolean } | undefined {
  const [panels] = args;
  if (!isRecord(panels)) return undefined;
  const { personaWidth, personaCollapsed } = panels;
  if (typeof personaWidth !== "number" || !Number.isFinite(personaWidth) || personaWidth <= 0) return undefined;
  if (typeof personaCollapsed !== "boolean") return undefined;
  return { personaWidth, personaCollapsed };
}

export function parseFindArgs(args: unknown[]): { text: string; forward: boolean } | undefined {
  const [text, forward] = args;
  if (!isNonEmptyString(text) || typeof forward !== "boolean") return undefined;
  return { text, forward };
}
