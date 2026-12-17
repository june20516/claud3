#!/usr/bin/env node
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs as parseNodeArgs } from "node:util";
import { openConversation } from "./app/conversation.js";
import { createAppServices, waitForMigrationBeforeExit } from "./app/services.js";
import { MissingApiKeyError, readApiKey } from "./auth.js";
import type { PermissionPrompter, UserQuestionPrompter } from "./harness/prompts.js";
import { parsePermissionMode, unknownPermissionModeMessage } from "./permissionModes.js";
import { setActionLineStyling } from "./markdown.js";
import { validatePersonaFile } from "./persona/validateFile.js";
import type { SelectablePermissionMode } from "./permissionModes.js";
import { createInkUi } from "./ui/ink/index.js";
import { createPlainUi } from "./ui/plain.js";
import type { ChatUi } from "./ui/runOptions.js";
import { addUsage } from "./usageStore.js";
import { readUserConfig, resolvePermissionMode } from "./userConfig.js";
import { readWorkspaceInfo } from "./workspaceInfo.js";

// 조립 코드는 src/app/로 옮겼다. 기존 import 경로를 지키려고 다시 내보낸다.
export { createChatSession, type ChatSessionParams } from "./app/conversation.js";
export {
  MIGRATING_BEFORE_EXIT_MESSAGE,
  startMigration,
  summarizeMigrationWarnings,
  waitForMigrationBeforeExit,
  type MigrationStatus,
} from "./app/services.js";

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

export const UI_NOT_READY_MESSAGE = "화면이 아직 준비되지 않았습니다";

/**
 * 화면(ChatUi)은 대화를 연 뒤에 만든다(인격을 열지 못하면 화면 없이 끝낸다). 그런데 세션은 열 때 권한·질문 창을 받아야 하므로,
 * 화면이 생기면 그쪽으로 넘기는 늦게 묶는 창을 먼저 넘긴다. 창은 세션이 시작된 뒤에야 불리므로 그때는 화면이 묶여 있다.
 */
export function lateBoundUiPrompts(): {
  prompter: PermissionPrompter;
  asker: UserQuestionPrompter;
  bind(ui: Pick<ChatUi, "prompter" | "asker">): void;
} {
  let bound: Pick<ChatUi, "prompter" | "asker"> | undefined;
  const ui = (): Pick<ChatUi, "prompter" | "asker"> => {
    if (bound === undefined) throw new Error(UI_NOT_READY_MESSAGE);
    return bound;
  };
  return {
    // 묶기 전 호출은 거절된 promise로 돌려준다
    prompter: async (request) => ui().prompter(request),
    asker: async (request) => ui().asker(request),
    bind: (next) => {
      bound = next;
    },
  };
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
  const warn = (message: string): void => console.error(message);
  // 저장소·기록·모델 클라이언트·알림 채널을 만들고 이전 대화 옮기기를 백그라운드로 시작한다.
  const services = createAppServices({ apiKey, userConfig, onWarning: warn });
  // 시작 질문(첫 실행 가져오기·처음 여는 프로젝트)·관계 검토·성장 승인 질문은 답할 사람이 있을 때만 띄운다.
  const interactive = isInteractive({ stdinIsTty: process.stdin.isTTY === true, stdoutIsTty: process.stdout.isTTY === true });
  const prompts = lateBoundUiPrompts();
  const opened = await openConversation(services, {
    cwd,
    ...(args.persona === undefined ? {} : { persona: args.persona }),
    prompter: prompts.prompter,
    asker: prompts.asker,
    ...(args.model === undefined ? {} : { model: args.model }),
    initialMode: resolvePermissionMode(args.permissionMode, userConfig),
    interactive,
  });
  if (!opened.ok) {
    console.error(opened.message);
    return 1;
  }
  const { conversation } = opened;
  if (conversation.persona !== undefined) {
    setActionLineStyling(true);
  }

  const historyFile = join(services.configDir, "history");
  const ui: ChatUi =
    shouldUsePlainUi({
      plain: args.plain,
      stdinIsTty: process.stdin.isTTY === true,
      stdoutIsTty: process.stdout.isTTY === true,
    })
      ? createPlainUi({ input: process.stdin, output: process.stdout, historyFile })
      : createInkUi({ stdin: process.stdin, stdout: process.stdout, historyFile });
  prompts.bind(ui);
  conversation.bindGrowthAsker(growthAskerFor(interactive, ui.asker));
  const startupCommand = chooseStartupCommand({
    pickResume: args.pickResume === true,
    pendingProposal: conversation.pendingProposal,
    interactive,
  });
  await ui.run(conversation.session, {
    commandContext: conversation.commandContext,
    ...(startupCommand === undefined ? {} : { startupCommand }),
    ...(args.resume === undefined ? {} : { resume: args.resume }),
    readWorkspace: () => readWorkspaceInfo({ cwd }),
    // 턴 비용은 하네스가 토큰×가격표로 추정한 값이다.
    recordUsage: (costUsd) => addUsage(costUsd, services.configDir),
    ...(conversation.persona === undefined ? {} : { persona: conversation.persona }),
    notices: services.notices,
    beforeStart: conversation.beforeStart,
  });
  await waitForMigrationBeforeExit(services.migration, warn);
  for (const line of services.notices.drain()) {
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
