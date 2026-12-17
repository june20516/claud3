import type { UserQuestionPrompter } from "./harness/prompts.js";
import type { HarnessSession } from "./harness/session.js";
import { runPermissionsCommand, runTrustCommand, type HarnessSettingsDeps } from "./harnessSettingsCommands.js";
import { runImportFlow, runImportSessionsFlow, type ImportFlowDeps } from "./importFlow.js";
import {
  PERMISSION_MODES,
  PERMISSION_MODE_DESCRIPTIONS,
  parsePermissionMode,
  unknownPermissionModeMessage,
} from "./permissionModes.js";
import { NO_PERSONA_MESSAGE } from "./persona/condition/report.js";
import type { PersonaCreateIo } from "./persona/create.js";
import type { PersonaGrowth } from "./persona/growth/commands.js";
import type { PersonaRelationship } from "./persona/relationship/review.js";
import type { SessionListItem } from "./sessionList.js";
import { remainingCreditUsd } from "./usageStore.js";
import type { UsageSnapshot } from "./usageStore.js";

const COMMAND_NAMES = ["cost", "clear", "compact", "model", "mode", "resume", "help", "persona-create", "condition", "condition-create", "relationship", "growth", "import", "permissions", "trust"] as const;
type CommandName = (typeof COMMAND_NAMES)[number];

export type ParsedInput =
  | { kind: "command"; name: CommandName; argument: string }
  | { kind: "prompt"; text: string };

export interface CommandContext {
  session: Pick<
    HarnessSession,
    | "isBusy"
    | "totalCostUsd"
    | "currentModel"
    | "requestedModel"
    | "sessionId"
    | "hasRecord"
    | "setModel"
    | "listModels"
    | "replace"
    | "currentPermissionMode"
    | "setPermissionMode"
    | "send"
    | "compact"
  >;
  readUsage: () => Promise<UsageSnapshot>;
  print: (text: string) => void;
  /** 이 프로젝트의 세션 목록(최신순, 하네스 기록). 인자 없는 /resume에서 쓴다. */
  listSessions?: () => Promise<SessionListItem[]>;
  /** 시작 때 띄운 이전 대화 옮기기. 돌면 /resume 목록 위에 안내 줄을 보이고, /resume <id>는 끝난 뒤 연다. */
  migration?: MigrationProgress;
  /** 목록에서 세션을 고르게 한다. 화면이 제공하고, 취소하면 undefined. */
  pickSession?: (items: SessionListItem[]) => Promise<string | undefined>;
  /** 명령에서 질문을 띄운다(/persona-create). 화면이 제공한다. */
  askQuestions?: UserQuestionPrompter;
  /** 인격 만들기. main이 SDK·비용 기록을 묶어 제공한다. */
  createPersona?: (name: string, io: PersonaCreateIo) => Promise<void>;
  /** 오늘 인격 컨디션 문구. 인격을 켰을 때만 main이 제공한다. */
  showCondition?: () => Promise<string>;
  /** 지금 켜진 인격 이름. /condition-create의 기본 이름이다. */
  currentPersonaName?: string;
  /** 컨디션 시트 만들기. main이 SDK·비용 기록을 묶어 제공한다. */
  createConditionSheet?: (name: string, io: PersonaCreateIo) => Promise<void>;
  /** 인격과의 관계 보기·검토·다시 계산. 인격을 켰을 때만 main이 제공한다. */
  relationship?: Pick<PersonaRelationship, "report" | "review" | "recompute">;
  /** 인격 성장 기록 보기. 인격을 켰을 때만 main이 제공한다. */
  growth?: Pick<PersonaGrowth, "report" | "undo">;
  /** /import 가져오기 흐름의 의존성. main이 하네스 저장소·소스 목록·앱 설정을 묶어 제공한다. */
  importFlow?: ImportFlowDeps;
  /** /permissions·/trust가 보고 바꾸는 하네스 저장소와 프로젝트. main이 제공한다. */
  harnessSettings?: HarnessSettingsDeps;
  /** 이 명령의 중단 신호. 화면이 명령마다 만들고 Esc로 abort한다. */
  commandSignal?: AbortSignal;
}

/** 이전 대화 옮기기의 진행. */
export interface MigrationProgress {
  inProgress(): boolean;
  /** 끝나면(실패 포함) resolve한다. reject하지 않는다. */
  done: Promise<unknown>;
}

export const BUSY_MESSAGE = "턴이 끝난 뒤 다시 입력해 주세요";
export const MIGRATING_MESSAGE = "이전 대화를 옮기는 중이에요";

/** 옮기기가 돌면 안내 줄을 보이고 끝날 때까지 기다린다. 옮기는 중인 기록을 여는 일을 막는다. */
async function waitForMigration(migration: MigrationProgress | undefined, print: (text: string) => void): Promise<void> {
  if (migration?.inProgress() !== true) return;
  print(MIGRATING_MESSAGE);
  await migration.done;
}

export interface StartSessionContext {
  migration?: MigrationProgress;
  print: (text: string) => void;
  /** 연결 전에 묻는 시작 질문(첫 실행 가져오기·처음 여는 프로젝트). 끝난 뒤에 세션을 연다. */
  beforeStart?: () => Promise<void>;
  /** 시작 질문이 끝나 입력을 받을 수 있을 때 부른다. 화면은 여기서 시작 명령을 내고 프롬프트를 띄운다. */
  onReady?: () => void;
}

/** 화면이 세션을 시작한다. 시작 질문을 먼저 기다리고, --resume <id>는 옮기기가 끝난 뒤 연다. */
export async function startSession(
  session: { start(resume?: string): Promise<void> },
  resume: string | undefined,
  context: StartSessionContext,
): Promise<void> {
  if (context.beforeStart !== undefined) {
    try {
      await context.beforeStart();
    } catch (error) {
      // 시작 질문이 실패해도 연결은 한다(질문 전 기본값으로)
      context.print(`시작 질문을 마치지 못했습니다: ${errorText(error)}`);
    }
  }
  // 옮기기 중이 아니면 기다리지 않고 바로 시작한다(시작 명령보다 먼저 부른다).
  const started =
    resume !== undefined && context.migration?.inProgress() === true
      ? waitForMigration(context.migration, context.print).then(() => session.start(resume))
      : session.start(resume);
  context.onReady?.();
  await started;
}
const SESSION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MODEL_HINT = "바꾸려면: /model <ID>";
const MODE_HINT = "바꾸려면: /mode <이름> · Shift+Tab";

export const HELP_TEXT = [
  "명령",
  "  /cost            이번 세션 비용, 전체 누적 비용, 남은 크레딧 추정",
  "  /model           현재 모델과 쓸 수 있는 모델 목록",
  "  /model <ID>      모델 바꾸기 (예: /model claude-sonnet-5-5). 바꾼 뒤 첫 턴은 캐시가 새로 만들어져 비쌉니다",
  "  /clear           새 대화 시작",
  "  /compact [지시]  대화를 요약해 압축 (예: /compact 테스트 결과 위주로). 자동 압축도 결과가 표시됩니다",
  "  /resume          이 프로젝트의 세션 목록(최신순)에서 골라 이동",
  "  /resume <ID>     그 세션으로 바로 이동 (종료할 때 세션 ID가 출력됩니다)",
  "  /help            이 도움말",
  "  /import          Claude Code 등 다른 도구의 설정 가져오기",
  "  /import sessions 이 프로젝트의 Claude Code 대화 들여오기",
  "  /permissions     지금 적용되는 권한 규칙(전역·이 프로젝트·저장소) 번호 목록",
  "  /permissions rm <번호>  규칙 지우기 (저장소 규칙은 그 파일에서)",
  "  /permissions global on|off  이 프로젝트에 전역 규칙 적용 여부",
  "  /permissions new-projects ask|apply  새 프로젝트에 전역 규칙을 묻을지 바로 적용할지",
  "  /trust [on|off]  이 프로젝트의 설정(MCP·훅·스킬·권한 규칙) 읽기 여부 보기·바꾸기",
  "  /mode            현재 권한 모드와 선택지",
  "  /mode <이름>     권한 모드 바꾸기 (default, acceptEdits, plan, auto, bypass)",
  "  /persona-create <이름>  인격 만들기 (캐릭터 이름·링크로 조사 가능, 조사 중 Esc로 취소(Ink 화면))",
  "  /condition       오늘 인격 컨디션 (인격을 켰을 때)",
  "  /condition-create [이름]  인격 컨디션 시트 만들기",
  "  /relationship    인격과의 관계 수치·단계 (인격을 켰을 때)",
  "  /relationship review     대기 중인 관계 단계 제안 보기",
  "  /relationship recompute  관계를 지금 규칙으로 처음부터 다시 계산",
  "  /growth         인격이 자라 온 기록 (인격을 켰을 때)",
  "  그 밖의 /…       플러그인 스킬 등으로 Claude에게 그대로 전달 (예: /suberpower:brainstorming)",
  "키",
  "  Enter            보내기 · 줄 끝에 \\ 를 붙이고 Enter: 여러 줄 입력",
  "  Shift+Enter      줄바꿈 (Ink 화면, iTerm2 등 지원 터미널) · Option+Enter도 같음",
  "  ↑/↓              이전 입력",
  "  Esc / Ctrl+C     실행 중인 턴 중단 · 권한 질문 중 Ctrl+C는 거부",
  "  Ctrl+C 두 번     종료 · Ctrl+D 종료",
  "  Shift+Tab        권한 모드 순환 (default → acceptEdits → plan → auto)",
  "권한 질문",
  "  y 이번만 허용 · n 거부 · a 항상 허용(질문에 보인 범위를 전역 또는 이 프로젝트 권한 규칙으로 저장)",
  "  계획 승인(plan 모드): y 승인 · e 승인+편집 자동 허용 · n 계속 계획",
  "Claude의 질문",
  "  ↑/↓·Enter 또는 숫자로 답 · 복수 선택은 Space·숫자 체크 · 직접 입력 · Esc 취소",
  "실행 옵션 (터미널에서)",
  "  claud3 --model <ID>      모델 지정해 시작",
  "  claud3 --resume          세션 목록에서 골라 이어서 시작",
  "  claud3 --resume <ID>     세션 이어서 시작",
  "  claud3 --permission-mode <이름>  권한 모드 지정해 시작",
  "    (기본값은 ~/.config/claud3/config.json의 permissionMode)",
  "  claud3 --persona <이름>  인격을 켜고 시작",
  "  claud3 --plain           readline 화면으로 시작",
  "  claud3 --help · --version",
  "개발판·안정판",
  "  claud3                  안정판 (승격한 커밋으로 고정)",
  "  npm run dev -- [옵션]   저장소에서 개발판 실행",
  '  승격은 Claude에게 "안정판으로 승격해 줘"처럼 요청 (npm run promote)',
].join("\n");

function isCommandName(name: string): name is CommandName {
  return (COMMAND_NAMES as readonly string[]).includes(name);
}

/** 앞뒤 공백을 제거한 뒤 내장 명령인지 판정한다. 그 밖의 입력은 Claude에게 보낼 prompt다. */
export function parseInput(line: string): ParsedInput {
  const text = line.trim();
  if (text.startsWith("/")) {
    const [name = "", ...rest] = text.slice(1).split(/\s+/);
    if (isCommandName(name)) {
      return { kind: "command", name, argument: rest.join(" ") };
    }
  }
  return { kind: "prompt", text };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function formatModelList(session: CommandContext["session"]): Promise<string> {
  const lines = [`현재 모델: ${session.currentModel ?? "기본값"}`];
  try {
    for (const model of await session.listModels()) {
      // 보고된 모델은 전체 id라 목록의 별칭과 다를 수 있어, 요청한 모델과도 비교한다.
      const isCurrent = model.id === session.currentModel || model.id === session.requestedModel;
      const marker = isCurrent ? "*" : " ";
      const description = model.description === undefined ? "" : ` — ${model.description}`;
      lines.push(`${marker} ${model.id}  ${model.label}${description}`);
    }
  } catch (error) {
    lines.push(`모델 목록을 가져오지 못했습니다: ${errorText(error)}`);
  }
  lines.push(MODEL_HINT);
  return lines.join("\n");
}

function formatPermissionModeList(session: CommandContext["session"]): string {
  const current = session.currentPermissionMode;
  const lines = [`현재 모드: ${current}`];
  for (const mode of PERMISSION_MODES) {
    lines.push(`${mode === current ? "*" : " "} ${mode.padEnd(12)} ${PERMISSION_MODE_DESCRIPTIONS[mode]}`);
  }
  lines.push(MODE_HINT);
  return lines.join("\n");
}

async function formatCost({ session, readUsage }: CommandContext): Promise<string> {
  const usage = await readUsage();
  return (
    `세션 $${session.totalCostUsd.toFixed(4)} · 전체 누적 $${usage.spentUsd.toFixed(4)} · ` +
    `남은 크레딧 추정 $${remainingCreditUsd(usage).toFixed(2)} (정확한 값은 Console)`
  );
}

/** 상태를 바꾸는 동작을 실행하고 성공 문구를 돌려준다. busy면 실행하지 않고 안내 문구를 돌려준다. */
async function runMutation(
  context: CommandContext,
  action: () => Promise<void>,
  successMessage: string,
): Promise<string> {
  if (context.session.isBusy) {
    return BUSY_MESSAGE;
  }
  try {
    await action();
    return successMessage;
  } catch (error) {
    return errorText(error);
  }
}

/** 기록이 만들어진 세션일 때만 이전 세션 id를 붙인다(입력 없이 끝난 세션은 이어갈 수 없다) */
function withPreviousSession(message: string, previous: { sessionId: string; hasRecord: boolean }): string {
  return previous.hasRecord ? `${message} (이전 세션: ${previous.sessionId})` : message;
}

/**
 * 세션을 교체하고, 옮겼을 때만 성공 문구를 낸다. 옮기지 못한 이유는 세션이 error 이벤트로 이미 알렸다.
 * busy면 교체하지 않고 안내 문구를 낸다.
 */
async function replaceSession(context: CommandContext, resume: string | undefined, successMessage: string): Promise<void> {
  const { session, print } = context;
  if (session.isBusy) {
    print(BUSY_MESSAGE);
    return;
  }
  const previous = { sessionId: session.sessionId, hasRecord: session.hasRecord };
  try {
    const moved = resume === undefined ? await session.replace() : await session.replace(resume);
    if (moved) print(withPreviousSession(successMessage, previous));
  } catch (error) {
    print(errorText(error));
  }
}

async function resumeSession(context: CommandContext, sessionId: string): Promise<void> {
  await waitForMigration(context.migration, context.print);
  await replaceSession(context, sessionId, `세션 ${sessionId}(으)로 이동했습니다`);
}

async function runPersonaCreate(context: CommandContext, name: string): Promise<void> {
  const { session, print, askQuestions, createPersona, commandSignal } = context;
  if (name === "") {
    print("사용법: /persona-create <이름>");
    return;
  }
  if (session.isBusy) {
    print(BUSY_MESSAGE);
    return;
  }
  if (askQuestions === undefined || createPersona === undefined) {
    print("이 화면에서는 인격 만들기를 쓸 수 없습니다");
    return;
  }
  await createPersona(name, { ask: askQuestions, print, signal: commandSignal ?? new AbortController().signal });
}

async function runConditionCreate(context: CommandContext, argument: string): Promise<void> {
  const { session, print, askQuestions, createConditionSheet, currentPersonaName, commandSignal } = context;
  const name = argument === "" ? currentPersonaName : argument;
  if (name === undefined) {
    print("사용법: /condition-create [이름] (인격을 켜고 실행했다면 생략 가능)");
    return;
  }
  if (session.isBusy) {
    print(BUSY_MESSAGE);
    return;
  }
  if (askQuestions === undefined || createConditionSheet === undefined) {
    print("이 화면에서는 컨디션 시트 만들기를 쓸 수 없습니다");
    return;
  }
  await createConditionSheet(name, { ask: askQuestions, print, signal: commandSignal ?? new AbortController().signal });
}

async function runRelationship(context: CommandContext, argument: string): Promise<void> {
  const { session, print, askQuestions, relationship, commandSignal } = context;
  if (relationship === undefined) {
    print(NO_PERSONA_MESSAGE);
    return;
  }
  const action = argument.trim();
  if (action === "") {
    print(relationship.report());
    return;
  }
  if (action !== "review" && action !== "recompute") {
    print("사용법: /relationship [review|recompute]");
    return;
  }
  if (session.isBusy) {
    print(BUSY_MESSAGE);
    return;
  }
  if (askQuestions === undefined) {
    print("이 화면에서는 관계 질문을 쓸 수 없습니다");
    return;
  }
  const io = { ask: askQuestions, print, signal: commandSignal ?? new AbortController().signal };
  if (action === "review") {
    await relationship.review(io);
  } else {
    await relationship.recompute(io);
  }
}

async function runGrowth(context: CommandContext, argument: string): Promise<void> {
  const { session, print, askQuestions, growth, commandSignal } = context;
  if (growth === undefined) {
    print(NO_PERSONA_MESSAGE);
    return;
  }
  const action = argument.trim();
  if (action === "") {
    print(growth.report());
    return;
  }
  // 숨은 비상구(spec 4.6): 도움말·사용법에 내지 않는다.
  const [verb, changeId, ...extra] = action.split(/\s+/);
  if (verb !== "undo" || changeId === undefined || extra.length > 0) {
    print("사용법: /growth");
    return;
  }
  if (session.isBusy) {
    print(BUSY_MESSAGE);
    return;
  }
  if (askQuestions === undefined) {
    print("이 화면에서는 성장 질문을 쓸 수 없습니다");
    return;
  }
  await growth.undo(changeId, { ask: askQuestions, print, signal: commandSignal ?? new AbortController().signal });
}

async function runImport(context: CommandContext, argument: string): Promise<void> {
  const { session, print, askQuestions, importFlow, commandSignal } = context;
  const action = argument.trim();
  if (action !== "" && action !== "sessions") {
    print("사용법: /import [sessions]");
    return;
  }
  if (session.isBusy) {
    print(BUSY_MESSAGE);
    return;
  }
  if (importFlow === undefined || askQuestions === undefined) {
    print("이 화면에서는 가져오기를 쓸 수 없습니다");
    return;
  }
  const io = { ask: askQuestions, print, signal: commandSignal ?? new AbortController().signal };
  try {
    if (action === "sessions") {
      await runImportSessionsFlow(io, importFlow);
    } else {
      await runImportFlow(io, importFlow);
    }
  } catch (error) {
    print(`가져오기를 마치지 못했습니다: ${errorText(error)}`);
  }
}

async function runHarnessSettings(context: CommandContext, name: "permissions" | "trust", argument: string): Promise<string> {
  if (context.harnessSettings === undefined) return "이 화면에서는 권한·신뢰 설정을 쓸 수 없습니다";
  return name === "permissions"
    ? runPermissionsCommand(context.harnessSettings, argument)
    : runTrustCommand(context.harnessSettings, argument);
}

/** 인자 없는 /resume. 지금 세션을 뺀 목록에서 골라 이동한다. 화면이 고르기를 지원하지 않으면 사용법을 보인다. */
async function pickAndResume(context: CommandContext): Promise<void> {
  const { session, print, listSessions, pickSession } = context;
  if (listSessions === undefined || pickSession === undefined) {
    print(`사용법: /resume <session-id>  (현재 세션: ${session.sessionId})`);
    return;
  }
  if (session.isBusy) {
    print(BUSY_MESSAGE);
    return;
  }
  let items: SessionListItem[];
  try {
    items = (await listSessions()).filter((item) => item.sessionId !== session.sessionId);
  } catch (error) {
    print(`세션 목록을 가져오지 못했습니다: ${errorText(error)}`);
    return;
  }
  // 옮기기가 끝나기 전에는 이미 옮긴 기록만 목록에 있다.
  if (context.migration?.inProgress() === true) {
    print(MIGRATING_MESSAGE);
  }
  if (items.length === 0) {
    print("이어서 열 세션이 없습니다");
    return;
  }
  const picked = await pickSession(items);
  if (picked === undefined) {
    print("세션 선택을 취소했습니다");
    return;
  }
  await resumeSession(context, picked);
}

export async function runCommand(
  command: Extract<ParsedInput, { kind: "command" }>,
  context: CommandContext,
): Promise<void> {
  const { session, print } = context;
  const { argument } = command;

  switch (command.name) {
    case "cost":
      print(await formatCost(context));
      return;
    case "help":
      print(HELP_TEXT);
      return;
    case "clear":
      await replaceSession(context, undefined, "새 대화를 시작했습니다");
      return;
    case "compact":
      // 압축도 한 턴이다. 진행과 결과는 compact 이벤트로 화면에 표시된다.
      if (session.isBusy) {
        print(BUSY_MESSAGE);
        return;
      }
      try {
        await session.compact(argument === "" ? undefined : argument);
      } catch (error) {
        print(errorText(error));
      }
      return;
    case "model":
      if (argument === "") {
        print(await formatModelList(session));
        return;
      }
      print(await runMutation(context, () => session.setModel(argument), `모델을 ${argument}(으)로 바꿨습니다`));
      return;
    case "mode": {
      if (argument === "") {
        print(formatPermissionModeList(session));
        return;
      }
      const mode = parsePermissionMode(argument);
      if (mode === undefined) {
        print(unknownPermissionModeMessage(argument));
        return;
      }
      if (mode === session.currentPermissionMode) {
        print(`이미 ${mode} 모드입니다`);
        return;
      }
      // 실행 중에도 바꿀 수 있어 busy 검사를 하지 않는다. 결과는 permission_mode 이벤트로 화면에 표시된다.
      await session.setPermissionMode(mode);
      return;
    }
    case "resume":
      if (argument === "") {
        await pickAndResume(context);
        return;
      }
      if (!SESSION_ID_PATTERN.test(argument)) {
        print(`세션 ID 형식이 아닙니다: ${argument}`);
        return;
      }
      await resumeSession(context, argument);
      return;
    case "persona-create":
      await runPersonaCreate(context, argument);
      return;
    case "condition":
      context.print(context.showCondition === undefined ? NO_PERSONA_MESSAGE : await context.showCondition());
      return;
    case "condition-create":
      await runConditionCreate(context, argument);
      return;
    case "relationship":
      await runRelationship(context, argument);
      return;
    case "growth":
      await runGrowth(context, argument);
      return;
    case "import":
      await runImport(context, argument);
      return;
    case "permissions":
    case "trust":
      print(await runHarnessSettings(context, command.name, argument));
      return;
  }
}
