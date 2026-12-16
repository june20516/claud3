#!/usr/bin/env node
import { readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs as parseNodeArgs } from "node:util";
import { MissingApiKeyError, readApiKey } from "./auth.js";
import type { PermissionMode } from "./harness/events.js";
import { projectSettingFiles, resolveHarnessConfig, type ResolvedHarnessConfig } from "./harness/config/resolve.js";
import { allSources } from "./harness/import/sources/index.js";
import { findProjectRoot } from "./harness/config/rulebook.js";
import { createAnthropicModelClient } from "./harness/model/anthropic.js";
import type { AllowScope } from "./harness/permissionRules/alwaysAllow.js";
import { saveAllowRules } from "./harness/permissionRules/save.js";
import type { PermissionPrompter, UserQuestionPrompter } from "./harness/prompts.js";
import { MIGRATE_FAILED_PREFIX, migrateSdkSessions } from "./harness/record/migrate.js";
import type { MigrateResult } from "./harness/record/migrate.js";
import { createRecordStore } from "./harness/record/store.js";
import type { RecordStore } from "./harness/record/store.js";
import type { Runner } from "./harness/runner.js";
import { createOnceWarning, HarnessSession } from "./harness/session.js";
import { createHarnessStore } from "./harness/store/store.js";
import type { ImportFlowDeps } from "./importFlow.js";
import { parsePermissionMode, unknownPermissionModeMessage } from "./permissionModes.js";
import { setActionLineStyling } from "./markdown.js";
import { openPersona } from "./persona/bootstrap.js";
import { createConditionSheet } from "./persona/condition/create.js";
import { createPersona } from "./persona/create.js";
import type { PersonaGrowth } from "./persona/growth/commands.js";
import type { MigrationProgress } from "./commands.js";
import { createNoticeChannel } from "./ui/notices.js";
import type { GrowthTools } from "./persona/growth/tools.js";
import { findPersonaBySession } from "./persona/memory/memoryStore.js";
import { validatePersonaFile } from "./persona/validateFile.js";
import type { PersonaRelationship } from "./persona/relationship/review.js";
import type { PersonaRuntime } from "./persona/runtime.js";
import type { SelectablePermissionMode } from "./permissionModes.js";
import { createChatSdkRunner, createResearchSdkRunner } from "./runner/claudeSdk/factory.js";
import { loadSessionList } from "./sessionList.js";
import { countGlobalRules, runStartupFlow } from "./startupFlow.js";
import { createInkUi } from "./ui/ink/index.js";
import { createPlainUi } from "./ui/plain.js";
import type { ChatUi } from "./ui/runOptions.js";
import { addUsage, configDir, readUsage, recordUsageInBackground } from "./usageStore.js";
import { readUserConfig, resolvePermissionMode, userConfigAppSettings } from "./userConfig.js";
import { readWorkspaceInfo } from "./workspaceInfo.js";

export interface CliArgs {
  resume?: string;
  /** 값 없는 --resume. 시작한 뒤 세션 목록에서 고른다. */
  pickResume?: boolean;
  model?: string;
  permissionMode?: SelectablePermissionMode;
  /** --persona <이름>. 인격을 켜고 시작한다. */
  persona?: string;
  /** --validate-persona <파일>. 인격 파일만 검사하고 끝낸다. */
  validatePersona?: string;
  plain: boolean;
  help: boolean;
  version: boolean;
}

const USAGE = `사용법: claud3 [옵션]

Claude Agent SDK로 실행하는 터미널 코딩 CLI입니다. API 키는 macOS 키체인 'anthropic-api'에서 읽습니다.

옵션:
  --resume [id]   이전 세션을 이어서 실행 (id를 생략하면 세션 목록에서 고름)
  --model <name>  사용할 모델 (예: claude-sonnet-5-5)
  --permission-mode <mode>  권한 모드 (default, acceptEdits, plan, auto, bypass)
                  생략하면 ~/.config/claud3/config.json의 permissionMode, 없으면 default
  --persona <이름>  인격을 켜고 시작 (세션에서 /persona-create <이름>으로 만듦)
  --validate-persona <파일>  인격 파일 검사 (유효 0, 형식·이름 문제 1, 파일·JSON 오류 2)
  --plain         readline 화면으로 시작 (기본은 Ink 화면)
  -v, --version   버전 출력
  -h, --help      이 도움말 출력

조작:
  Esc / Ctrl+C    실행 중인 턴 중단 (권한 질문 중 Ctrl+C는 거부)
  Ctrl+C 두 번    종료
  Ctrl+D          종료
  Shift+Tab       권한 모드 순환`;

export function readVersion(): string {
  const packageJsonUrl = new URL("../package.json", import.meta.url);
  const { version } = JSON.parse(readFileSync(packageJsonUrl, "utf8")) as { version: string };
  return version;
}

/** Ink 화면은 입출력이 모두 터미널일 때만 쓴다. 나머지는 readline 화면으로 동작한다. */
export function shouldUsePlainUi(params: { plain: boolean; stdinIsTty: boolean; stdoutIsTty: boolean }): boolean {
  return params.plain || !params.stdinIsTty || !params.stdoutIsTty;
}

/**
 * 답할 사람이 있는지(stdin·stdout 모두 TTY). 시작 질문·관계 검토·성장 승인 질문이 모두 이 기준을 쓴다.
 */
export function isInteractive(params: { stdinIsTty: boolean; stdoutIsTty: boolean }): boolean {
  return params.stdinIsTty && params.stdoutIsTty;
}

const RESUME_FLAG = "--resume";

/** 값 없이 쓴 --resume(맨 끝이거나 다음이 옵션)을 빼고, 있었는지 돌려준다. node의 parseArgs는 선택적 값을 지원하지 않는다. */
function extractBareResume(argv: string[]): { args: string[]; pickResume: boolean } {
  const index = argv.findIndex((arg, position) => arg === RESUME_FLAG && (argv[position + 1] ?? "-").startsWith("-"));
  if (index === -1) {
    return { args: argv, pickResume: false };
  }
  return { args: [...argv.slice(0, index), ...argv.slice(index + 1)], pickResume: true };
}

export function parseArgs(argv: string[]): CliArgs {
  const { args, pickResume } = extractBareResume(argv);
  const { values } = parseNodeArgs({
    args,
    options: {
      resume: { type: "string" },
      model: { type: "string" },
      "permission-mode": { type: "string" },
      persona: { type: "string" },
      "validate-persona": { type: "string" },
      plain: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
      version: { type: "boolean", short: "v", default: false },
    },
    strict: true,
    allowPositionals: false,
  });
  const permissionModeValue = values["permission-mode"];
  const permissionMode = permissionModeValue === undefined ? undefined : parsePermissionMode(permissionModeValue);
  if (permissionModeValue !== undefined && permissionMode === undefined) {
    throw new Error(unknownPermissionModeMessage(permissionModeValue));
  }
  return {
    plain: values.plain ?? false,
    help: values.help ?? false,
    version: values.version ?? false,
    ...(pickResume ? { pickResume } : {}),
    ...(values.resume === undefined ? {} : { resume: values.resume }),
    ...(values.model === undefined ? {} : { model: values.model }),
    ...(permissionMode === undefined ? {} : { permissionMode }),
    ...(values.persona === undefined ? {} : { persona: values.persona }),
    ...(values["validate-persona"] === undefined ? {} : { validatePersona: values["validate-persona"] }),
  };
}

/**
 * 시작 때 자동으로 실행할 명령. 세션 고르기가 우선이고, 대기 중인 관계 제안은 파일에 남아 다음 세션에 뜬다.
 * 답할 사람이 없으면(`isInteractive`가 거짓) 관계 검토를 띄우지 않는다.
 */
export function chooseStartupCommand(input: {
  pickResume: boolean;
  pendingProposal: boolean;
  interactive: boolean;
}): string | undefined {
  if (input.pickResume) {
    return "/resume";
  }
  return input.pendingProposal && input.interactive ? "/relationship review" : undefined;
}

/** 성장 도구의 승인 질문 창. 답할 사람이 없으면(`isInteractive`가 거짓) 묶지 않는다(도구가 승인을 받지 못했다고 답한다). */
export function growthAskerFor(interactive: boolean, asker: UserQuestionPrompter): UserQuestionPrompter | undefined {
  return interactive ? asker : undefined;
}

export interface ChatSessionParams {
  runner: Runner;
  records: RecordStore;
  cwd: string;
  prompter: PermissionPrompter;
  askUser: UserQuestionPrompter;
  /** --persona로 켠 인격. 시스템 append·훅 처리기·기록 머리의 인격 이름을 준다. */
  persona?: Pick<PersonaRuntime, "systemAppend" | "hookHandlers" | "snapshot">;
  /** 성장이 켜졌을 때만. 같은 처리기를 하네스 도구로 연결마다 실행기에 넣는다. */
  growthTools?: Pick<GrowthTools, "harnessTools">;
  /** 연결마다 하네스 구성(룰북·스킬·MCP·사용자 훅·권한 규칙)을 다시 읽는다. 경고는 받은 onWarning으로(세션이 한 번만 냄). */
  resolveConfig: (onWarning: (message: string) => void) => Promise<ResolvedHarnessConfig>;
  /** "항상 허용" 규칙 저장 */
  saveAllowRules: (rules: string[], scope: AllowScope) => Promise<void>;
  /** 하위 디렉터리 룰북 파일 이름(앱 설정 rulebookNames) */
  rulebookNames?: readonly string[];
  model?: string;
  initialMode: PermissionMode;
  onWarning: (message: string) => void;
  /** 구성 경고 거르기(`createOnceWarning`). `/permissions`와 함께 써서 같은 경고를 한 번만 낸다 */
  configWarning?: (message: string) => void;
}

/** 본 대화 하네스 세션. 화면은 이것만 본다. */
export function createChatSession(params: ChatSessionParams): HarnessSession {
  const { persona, growthTools } = params;
  return new HarnessSession({
    runner: params.runner,
    cwd: params.cwd,
    records: params.records,
    prompter: params.prompter,
    askUser: params.askUser,
    hookHandlers: persona === undefined ? [] : [persona.hookHandlers],
    extraTools: () => growthTools?.harnessTools() ?? [],
    personaAppend: persona?.systemAppend ?? "",
    resolveConfig: params.resolveConfig,
    saveAllowRules: params.saveAllowRules,
    ...(params.rulebookNames === undefined ? {} : { rulebookNames: params.rulebookNames }),
    ...(persona === undefined ? {} : { persona: persona.snapshot().profile.name }),
    ...(params.model === undefined ? {} : { model: params.model }),
    initialMode: params.initialMode,
    initialTotalUsd: 0,
    onWarning: params.onWarning,
    ...(params.configWarning === undefined ? {} : { configWarning: params.configWarning }),
  });
}

export interface MigrationStatus extends MigrationProgress {
  done: Promise<void>;
}

/** 옮기기 경고들을 한 줄로 줄인다. 세션별 실패는 개수로, 그 밖 경고는 첫 경고와 나머지 수로. */
export function summarizeMigrationWarnings(warnings: readonly string[], failed: number): string | undefined {
  const others = warnings.filter((warning) => !warning.startsWith(`${MIGRATE_FAILED_PREFIX} (`));
  const parts: string[] = [];
  if (failed > 0) parts.push(`이전 대화 ${failed}개를 옮기지 못했어요`);
  const [first] = others;
  if (first !== undefined) parts.push(others.length === 1 ? first : `${first} 외 경고 ${others.length - 1}건`);
  return parts.length === 0 ? undefined : parts.join(" · ");
}

/**
 * 이전 대화 옮기기를 백그라운드로 돌린다. 화면 시작을 막지 않는다.
 * 옮기는 동안 난 경고는 모았다가 끝난 뒤 한 줄로 `notify`에 넘긴다(던지면 그 이유 한 줄).
 */
export function startMigration(
  run: (onWarning: (message: string) => void) => Promise<MigrateResult>,
  notify: (line: string) => void,
): MigrationStatus {
  let running = true;
  const warnings: string[] = [];
  const done = run((message) => warnings.push(message)).then(
    (result) => summarizeMigrationWarnings(warnings, result.failed),
    (error: unknown) => `${MIGRATE_FAILED_PREFIX}: ${error instanceof Error ? error.message : String(error)}`,
  );
  const finished = done.then((line) => {
    running = false;
    if (line !== undefined) notify(line);
  });
  return { inProgress: () => running, done: finished };
}

export const MIGRATING_BEFORE_EXIT_MESSAGE = "이전 대화를 옮기는 중이에요. 끝나면 종료합니다";

/** 종료 전에 옮기기가 돌고 있으면 한 줄을 보이고 끝날 때까지 기다린다. 표시 파일까지 쓰고 끝내기 위해서다. */
export async function waitForMigrationBeforeExit(migration: MigrationProgress, print: (line: string) => void): Promise<void> {
  if (!migration.inProgress()) return;
  print(MIGRATING_BEFORE_EXIT_MESSAGE);
  await migration.done;
}

export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  let args: CliArgs;
  try {
    args = parseArgs(argv);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    console.error(USAGE);
    return 1;
  }

  if (args.help) {
    console.log(USAGE);
    return 0;
  }

  if (args.version) {
    console.log(readVersion());
    return 0;
  }

  if (args.validatePersona !== undefined) {
    const { exitCode, errors } = await validatePersonaFile(args.validatePersona);
    for (const line of errors) {
      console.error(line);
    }
    return exitCode;
  }

  let apiKey: string;
  try {
    apiKey = await readApiKey();
  } catch (error) {
    if (error instanceof MissingApiKeyError) {
      console.error(error.message);
      return 1;
    }
    throw error;
  }

  const { config: userConfig, warnings: configWarnings } = await readUserConfig();
  for (const warning of configWarnings) {
    console.error(`설정 무시: ${warning}`);
  }

  const cwd = process.cwd();
  const startupMode = resolvePermissionMode(args.permissionMode, userConfig);
  const warn = (message: string): void => console.error(message);
  // 구성 경고는 세션 연결과 /permissions가 같은 거르기를 써서 같은 문구를 한 번만 낸다.
  const configWarning = createOnceWarning(warn);
  // 하네스 공통 저장소. 연결마다 구성을 다시 읽고(캐시하지 않음), "항상 허용" 규칙을 저장한다.
  const harnessStore = createHarnessStore({ configDir: configDir(), onWarning: warn });
  const resolveConfig = (onWarning: (message: string) => void): Promise<ResolvedHarnessConfig> =>
    resolveHarnessConfig({
      store: harnessStore,
      cwd,
      homeDir: homedir(),
      userConfig: userConfig.rulebookNames === undefined ? {} : { rulebookNames: userConfig.rulebookNames },
      onWarning,
    });
  // 인격 기능의 짧은 구조화 호출은 SDK 하위 프로세스 없이 Anthropic API를 직접 부른다.
  const modelClient = createAnthropicModelClient({ apiKey });
  const records = createRecordStore({ configDir: configDir(), onWarning: warn });
  // 옮기기 경고는 끝난 뒤 한 줄로 화면에 보낸다. 화면이 닫힌 뒤면 종료 때 터미널에 낸다.
  const notices = createNoticeChannel();
  const migration = startMigration(
    (onWarning) =>
      migrateSdkSessions({
        claudeProjectsDir: join(homedir(), ".claude", "projects"),
        configDir: configDir(),
        records,
        findPersona: (sessionId) => findPersonaBySession(sessionId),
        onWarning,
      }),
    (line) => notices.publish(line),
  );
  // 시작 질문(첫 실행 가져오기·처음 여는 프로젝트)·관계 검토·성장 승인 질문은 답할 사람이 있을 때만 띄운다.
  const interactive = isInteractive({ stdinIsTty: process.stdin.isTTY === true, stdoutIsTty: process.stdout.isTTY === true });
  // /import와 첫 실행 가져오기의 의존성. 어댑터·가져오기 경고는 알림 채널로 화면에 보낸다.
  const publishNotice = (line: string): void => notices.publish(line);
  const importDeps: ImportFlowDeps = {
    store: harnessStore,
    sources: allSources({ homeDir: homedir(), env: process.env, onWarning: publishNotice }),
    appSettings: userConfigAppSettings(),
    homeDir: homedir(),
    model: modelClient,
    records,
    configDir: configDir(),
    cwd,
    onWarning: publishNotice,
  };
  let persona: PersonaRuntime | undefined;
  let relationship: PersonaRelationship | undefined;
  let growth: PersonaGrowth | undefined;
  let growthTools: GrowthTools | undefined;
  if (args.persona !== undefined) {
    const opened = await openPersona(args.persona, {
      modelClient,
      onCost: (usd) => void recordUsageInBackground(usd, warn),
      onWarning: warn,
      extraHolidays: userConfig.holidays ?? [],
      // 기억 기록기는 본 대화와 같은 하네스 기록 저장소를 읽는다.
      readEntries: async (sessionId, entriesCwd) => (await records.open(sessionId, entriesCwd))?.entries ?? [],
      // 옮기는 중인 기록을 읽어 경험이 겹치지 않게, 기억 따라잡기는 옮기기가 끝난 뒤에 한다.
      catchUpAfter: migration.done,
    });
    if (!opened.ok) {
      console.error(opened.message);
      return 1;
    }
    persona = opened.runtime;
    relationship = opened.relationship;
    growth = opened.growth;
    growthTools = opened.growthTools;
    setActionLineStyling(true);
  }

  // 시스템 프롬프트·훅·하네스 도구·모델·권한 모드는 하네스 구성으로 실행기가 정한다. API 키는 env로만 넘긴다.
  const runner = createChatSdkRunner({ apiKey });
  // 인격 조사 세션은 사용자 설정·인격 훅과 섞이지 않게 기본 옵션만 쓴다.
  const researchRunner = createResearchSdkRunner({ apiKey });
  const historyFile = join(configDir(), "history");
  const ui: ChatUi =
    shouldUsePlainUi({
      plain: args.plain,
      stdinIsTty: process.stdin.isTTY === true,
      stdoutIsTty: process.stdout.isTTY === true,
    })
      ? createPlainUi({ input: process.stdin, output: process.stdout, historyFile })
      : createInkUi({ stdin: process.stdin, stdout: process.stdout, historyFile });
  growthTools?.bindAsker(growthAskerFor(interactive, ui.asker));
  const session = createChatSession({
    runner,
    records,
    cwd,
    prompter: ui.prompter,
    askUser: ui.asker,
    ...(persona === undefined ? {} : { persona }),
    ...(growthTools === undefined ? {} : { growthTools }),
    ...(args.model === undefined ? {} : { model: args.model }),
    resolveConfig,
    saveAllowRules: async (rules, scope) => saveAllowRules(harnessStore, await findProjectRoot(cwd), rules, scope),
    ...(userConfig.rulebookNames === undefined ? {} : { rulebookNames: userConfig.rulebookNames }),
    initialMode: startupMode,
    onWarning: warn,
    configWarning,
  });
  const startupCommand = chooseStartupCommand({
    pickResume: args.pickResume === true,
    pendingProposal: relationship?.hasPendingProposal() ?? false,
    interactive,
  });
  await ui.run(session, {
    commandContext: {
      session,
      readUsage: () => readUsage(),
      listSessions: () => loadSessionList({ cwd, records }),
      migration,
      ...(persona === undefined
        ? {}
        : { showCondition: () => persona.conditionReport(), currentPersonaName: persona.snapshot().profile.name }),
      ...(relationship === undefined ? {} : { relationship }),
      ...(growth === undefined ? {} : { growth }),
      importFlow: importDeps,
      harnessSettings: { store: harnessStore, cwd, homeDir: homedir(), onWarning: configWarning },
      createConditionSheet: (name, io) =>
        createConditionSheet(name, io, {
          modelClient,
          onCost: (usd) => void recordUsageInBackground(usd, warn),
          clock: () => new Date(),
          onSaved: async (sheet) => {
            if (persona !== undefined && sheet.persona === persona.snapshot().profile.name) {
              await persona.setConditionSheet(sheet);
            }
          },
        }),
      createPersona: (name, io) =>
        createPersona(name, io, {
          runner: researchRunner,
          modelClient,
          onCost: (usd) => void recordUsageInBackground(usd, warn),
          clock: () => new Date(),
        }),
    },
    ...(startupCommand === undefined ? {} : { startupCommand }),
    ...(args.resume === undefined ? {} : { resume: args.resume }),
    readWorkspace: () => readWorkspaceInfo({ cwd }),
    // 턴 비용은 하네스가 토큰×가격표로 추정한 값이다.
    recordUsage: (costUsd) => addUsage(costUsd),
    ...(persona === undefined ? {} : { persona }),
    notices,
    // 연결 전에 묻는다. 끝난 뒤 화면이 세션을 열고 시작 명령(/resume·/relationship review)을 낸다.
    beforeStart: (io) =>
      runStartupFlow(io, {
        store: harnessStore,
        cwd,
        interactive,
        importDeps,
        listProjectSettingFiles: projectSettingFiles,
        globalRuleCount: () => countGlobalRules(harnessStore),
        // 바뀐 설정 안내는 경고가 아니라 일반 안내다
        notify: (line) => notices.publish(line, "info"),
      }),
  });
  await waitForMigrationBeforeExit(migration, warn);
  for (const line of notices.drain()) {
    warn(line);
  }
  return 0;
}

function isEntryPoint(): boolean {
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  // npm link로 설치하면 심볼릭 링크를 거쳐 실행되므로 실제 경로로 비교한다.
  return import.meta.url === pathToFileURL(realpathSync(entry)).href;
}

if (isEntryPoint()) {
  // SDK 하위 프로세스가 이벤트 루프를 붙잡지 않도록 끝나면 명시적으로 종료한다.
  main().then(
    (exitCode) => process.exit(exitCode),
    (error: unknown) => {
      console.error(error);
      process.exit(1);
    },
  );
}
