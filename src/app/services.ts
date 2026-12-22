import { homedir } from "node:os";
import { join } from "node:path";
import type { KeyKind } from "../auth.js";
import type { MigrationProgress } from "../commands.js";
import { resolveHarnessConfig, type HarnessUserConfig, type ResolvedHarnessConfig } from "../harness/config/resolve.js";
import { allSources } from "../harness/import/sources/index.js";
import { createRecordingModelClient } from "./recordingModelClient.js";
import type { ModelClient } from "../harness/model/client.js";
import { createAnthropicModelClient } from "../harness/model/anthropic.js";
import { resolvePriceTable, type PriceTable } from "../harness/pricing.js";
import { MIGRATE_FAILED_PREFIX, migrateSdkSessions, type MigrateResult } from "../harness/record/migrate.js";
import { createRecordStore, type RecordStore } from "../harness/record/store.js";
import type { Runner } from "../harness/runner.js";
import { createOnceWarning } from "../harness/session.js";
import { createHarnessStore, type HarnessStore } from "../harness/store/store.js";
import type { ImportFlowDeps } from "../importFlow.js";
import { findPersonaBySession } from "../persona/memory/memoryStore.js";
import { createChatSdkRunner, createResearchSdkRunner } from "../runner/claudeSdk/factory.js";
import { createNoticeChannel, type NoticeChannel } from "../ui/notices.js";
import { configDir as defaultConfigDir } from "../usageStore.js";
import { recordCall, type UsageCall } from "../usageLog.js";
import { readUserConfig, userConfigAppSettings, type UserConfig, type UserConfigResult } from "../userConfig.js";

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

export interface AppServicesOptions {
  /** 키체인에서 API 키를 읽는다. 공용 기능이 기억해 두고 `keys.invalidate("api")` 뒤에 다시 부른다 */
  apiKey: () => Promise<string>;
  /** 시작 때 읽은 앱 설정. `reloadUserConfig`가 바꾼다 */
  userConfig: UserConfig;
  /** 테스트용. 없으면 `configDir`의 `config.json`을 읽는다 */
  readUserConfig?: () => Promise<UserConfigResult>;
  onWarning: (message: string) => void;
  homeDir?: string;
  configDir?: string;
  /** 테스트·GUI 패키징용. 없으면 createChatSdkRunner/createResearchSdkRunner */
  runners?: { chat: () => Runner; research: () => Runner };
  claudeExecutablePath?: string;
  /** 테스트용. 없으면 Anthropic API 클라이언트 */
  modelClient?: ModelClient;
}

/** 키체인 키. 읽은 값을 기억하고, 관리 창에서 키를 바꾸면 `invalidate`로 지운다 */
export interface AppKeys {
  api(): Promise<string>;
  invalidate(kind: KeyKind): void;
}

/** 프로세스당 한 번 만드는 공용 기능. 대화(창)마다 `openConversation`이 이것을 함께 쓴다. */
export interface AppServices {
  /** 지금의 앱 설정. 부를 때마다 읽어 관리 창에서 바꾼 값이 다음 연결부터 쓰이게 한다 */
  userConfig(): UserConfig;
  /** `config.json`을 다시 읽는다. 읽기 경고는 같은 문구 한 번(`configWarning`), 파일이 깨졌으면 들고 있던 값을 둔다 */
  reloadUserConfig(): Promise<void>;
  /** 기본 가격표에 앱 설정 `prices`를 덮은 표 */
  priceTable(): PriceTable;
  keys: AppKeys;
  harnessStore: HarnessStore;
  records: RecordStore;
  /** 호출마다 사용량을 기록하는 모델 클라이언트. 세션 id는 늦게 읽는다(인격이 세션보다 먼저 열린다) */
  modelClientFor(sessionId: () => string | undefined): ModelClient;
  /** 사용량 한 줄을 기록한다. 실패는 경고하고 던지지 않으며, 기다리지 않아도 된다 */
  recordCall(call: UsageCall): Promise<void>;
  notices: NoticeChannel;
  migration: MigrationStatus;
  /** 구성 경고 거르기. 세션 연결과 /permissions가 같은 거르기를 써서 같은 문구를 한 번만 낸다 */
  configWarning: (message: string) => void;
  /** 그 밖 경고(터미널은 stderr) */
  onWarning: (message: string) => void;
  /** 앱 설정 폴더와 홈. 인격·사용량·가져오기가 같은 폴더를 쓴다 */
  configDir: string;
  homeDir: string;
  resolveConfig(cwd: string): (onWarning: (m: string) => void) => Promise<ResolvedHarnessConfig>;
  importDeps(cwd: string): ImportFlowDeps;
  chatRunner(): Runner;
  researchRunner(): Runner;
}

/**
 * 읽은 키를 종류별로 기억한다. 읽기가 실패하면 기억하지 않아 다음 호출에서 다시 읽는다.
 * 공용 기능이 읽는 키는 API 키뿐이다(Admin 키는 비용 동기화가 따로 읽는다)
 */
function createKeyCache(readApiKey: () => Promise<string>): AppKeys {
  const cache = new Map<KeyKind, Promise<string>>();
  return {
    api() {
      const cached = cache.get("api");
      if (cached !== undefined) return cached;
      const reading = readApiKey();
      cache.set("api", reading);
      reading.catch(() => {
        if (cache.get("api") === reading) cache.delete("api");
      });
      return reading;
    },
    invalidate(kind) {
      cache.delete(kind);
    },
  };
}

export function createAppServices(options: AppServicesOptions): AppServices {
  const { onWarning } = options;
  const homeDir = options.homeDir ?? homedir();
  const configDir = options.configDir ?? defaultConfigDir();
  let userConfig = options.userConfig;
  const readConfig = options.readUserConfig ?? (() => readUserConfig(configDir));
  const keys = createKeyCache(options.apiKey);
  const priceTable = (): PriceTable => resolvePriceTable(userConfig.prices);
  // 구성 경고는 세션 연결과 /permissions가 같은 거르기를 써서 같은 문구를 한 번만 낸다.
  const configWarning = createOnceWarning(onWarning);
  // 하네스 공통 저장소. 연결마다 구성을 다시 읽고(캐시하지 않음), "항상 허용" 규칙을 저장한다.
  const harnessStore = createHarnessStore({ configDir, onWarning });
  // 인격 기능의 짧은 구조화 호출은 SDK 하위 프로세스 없이 Anthropic API를 직접 부른다. 키·가격표는 부를 때마다 읽는다.
  const innerModelClient = options.modelClient ?? createAnthropicModelClient({ apiKey: keys.api, priceTable });
  const recordUsage = (call: UsageCall): Promise<void> => recordCall(call, configDir, onWarning);
  const modelClientFor = (sessionId: () => string | undefined): ModelClient =>
    createRecordingModelClient(innerModelClient, { sessionId, record: recordUsage, priceTable });
  const records = createRecordStore({ configDir, onWarning });
  // 옮기기 경고는 끝난 뒤 한 줄로 화면에 보낸다. 화면이 닫힌 뒤면 종료 때 터미널에 낸다.
  const notices = createNoticeChannel();
  const migration = startMigration(
    (migrateWarning) =>
      migrateSdkSessions({
        claudeProjectsDir: join(homeDir, ".claude", "projects"),
        configDir,
        records,
        findPersona: (sessionId) => findPersonaBySession(sessionId, join(configDir, "personas")),
        onWarning: migrateWarning,
      }),
    (line) => notices.publish(line),
  );
  // 룰북 이름은 연결마다 그때의 앱 설정에서 읽는다.
  const rulebookConfig = (): HarnessUserConfig =>
    userConfig.rulebookNames === undefined ? {} : { rulebookNames: userConfig.rulebookNames };
  // 어댑터·가져오기 경고는 알림 채널로 화면에 보낸다.
  const publishNotice = (line: string): void => notices.publish(line);
  // 시스템 프롬프트·훅·하네스 도구·모델·권한 모드는 하네스 구성으로 실행기가 정한다. API 키는 연결마다 읽어 env로만 넘긴다.
  const executable = options.claudeExecutablePath === undefined ? {} : { claudeExecutablePath: options.claudeExecutablePath };
  const runners = options.runners ?? {
    chat: () => createChatSdkRunner({ apiKey: keys.api, ...executable }),
    // 인격 조사 세션은 사용자 설정·인격 훅과 섞이지 않게 기본 옵션만 쓴다.
    research: () => createResearchSdkRunner({ apiKey: keys.api, ...executable }),
  };

  return {
    userConfig: () => userConfig,
    async reloadUserConfig() {
      const result = await readConfig();
      // 깨진 파일은 빈 설정으로 읽힌다. 그 값으로 바꾸면 관리 창이 쓰기를 거절하기 전까지 모든 설정이 기본값이 된다
      if (!result.broken) userConfig = result.config;
      // 관리 창은 저장 한 번에 두 번 다시 읽는다. 같은 경고를 거듭 내지 않는다
      for (const warning of result.warnings) configWarning(warning);
    },
    priceTable,
    keys,
    harnessStore,
    records,
    modelClientFor,
    recordCall: recordUsage,
    notices,
    migration,
    configWarning,
    onWarning,
    configDir,
    homeDir,
    resolveConfig: (cwd) => (configOnWarning) =>
      resolveHarnessConfig({ store: harnessStore, cwd, homeDir, userConfig: rulebookConfig(), onWarning: configOnWarning }),
    importDeps: (cwd) => ({
      store: harnessStore,
      sources: allSources({ homeDir, env: process.env, onWarning: publishNotice }),
      appSettings: userConfigAppSettings(configDir),
      homeDir,
      model: modelClientFor(() => undefined),
      records,
      configDir,
      cwd,
      onWarning: publishNotice,
    }),
    chatRunner: () => runners.chat(),
    researchRunner: () => runners.research(),
  };
}
