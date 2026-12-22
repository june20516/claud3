// 관리 창 처리기를 앱에 잇는 조립(spec 3c-1). 공용 기능이 없어도(시작 오류 화면) 관리 창이 돌게
// 설정 읽기를 파일로 대신하고, API 키를 저장하면 시작 단계를 다시 돈다. Electron을 모른다.
import type { AppServices } from "../../app/services.js";
import { allSources } from "../../harness/import/sources/index.js";
import { pendingCount, scanSources } from "../../harness/import/status.js";
import { createOnceWarning } from "../../harness/session.js";
import { readUsage } from "../../usageStore.js";
import {
  readUserConfig,
  userConfigAppSettings,
  writeUserConfig,
  type GuiTheme,
  type UserConfig,
  type UserConfigResult,
} from "../../userConfig.js";
import type { CostSyncState, CostSyncStatus, GeneralSettings, SettingsResult } from "../shared/ipc.js";
import { dayKey } from "./costSummary.js";
import { createCostSync, type CostSync } from "./costSync.js";
import { checkKey, type FetchLike } from "./keyCheck.js";
import { createManageHost, type ManageHost, type ManageHostDeps } from "./manageHost.js";

/** 관리 창 조립이 쓰는 공용 기능의 부분 */
export type ManageServices = Pick<AppServices, "userConfig" | "reloadUserConfig" | "keys" | "configWarning">;

/** 앱 설정 읽기·쓰기. 공용 기능이 있으면 그 값을, 없으면 파일에서 직접 읽은 값을 쓴다 */
export interface AppConfigAccess {
  read(): UserConfig;
  /** 공용 기능이 있으면 그 다시 읽기, 없으면 파일을 다시 읽는다(경고는 같은 문구 한 번) */
  reload(): Promise<void>;
  /** patch 키만 바꾼다. 파일이 깨졌으면 `ConfigBrokenError` */
  write(patch: Partial<UserConfig>): Promise<void>;
  /** 공용 기능을 만들기 전의 설정(앱 시작 때 읽은 값). 경고는 내지 않는다 */
  setFallback(config: UserConfig): void;
}

export function createAppConfigAccess(params: {
  services(): ManageServices | undefined;
  readConfig(): Promise<UserConfigResult>;
  writeConfig(patch: Partial<UserConfig>): Promise<void>;
  onWarning(text: string): void;
}): AppConfigAccess {
  let fallback: UserConfig = {};
  const warnOnce = createOnceWarning(params.onWarning);
  return {
    read: () => params.services()?.userConfig() ?? fallback,
    async reload() {
      const services = params.services();
      if (services !== undefined) {
        await services.reloadUserConfig();
        return;
      }
      const result = await params.readConfig();
      if (!result.broken) fallback = result.config;
      for (const warning of result.warnings) warnOnce(warning);
    },
    write: (patch) => params.writeConfig(patch),
    setFallback(config) {
      fallback = config;
    },
  };
}

/** 비용 동기화가 찾은 앱 키 id를 쓴다. 다시 읽은 `costSync`에 합치고, undefined면 지운다 */
export async function writeCostSyncKeyId(
  config: Pick<AppConfigAccess, "read" | "reload" | "write">,
  id: string | undefined,
  changedAt?: string,
): Promise<void> {
  await config.reload();
  const current = config.read();
  const costSync = { ...current.costSync };
  if (id === undefined) delete costSync.apiKeyId;
  else costSync.apiKeyId = id;
  const patch: Partial<UserConfig> = { costSync: Object.keys(costSync).length > 0 ? costSync : undefined };
  // 동기화가 저장된 id를 바로잡았으면 그 시각을 API 키를 바꾼 시각으로 같은 쓰기에 남긴다(날짜는 있던 값을 둔다)
  if (changedAt !== undefined) {
    const api = current.keys?.api;
    patch.keys = { ...current.keys, api: { changedOn: api?.changedOn ?? dayKey(new Date(changedAt)), changedAt } };
  }
  await config.write(patch);
  await config.reload();
}

/** 동기화 상태 → 비용 패널에 보일 상태 */
export function syncStateOf(status: CostSyncStatus): CostSyncState {
  if (status.state === "disabled" || status.state === "needsKeyChoice") return status.state;
  return status.lastError === undefined ? "ok" : "failed";
}

export interface ManageWiringParams<S extends ManageServices = ManageServices>
  extends Omit<ManageHostDeps, "config" | "keys" | "importPending" | "onKeysChanged" | "isOpen"> {
  services(): S | undefined;
  /** 관리 창이 열려 있는지(닫혀 있으면 상태를 계산하지 않는다) */
  isOpen(): boolean;
  config: Pick<AppConfigAccess, "read" | "reload" | "write">;
  /** 가져올 설정 수. 공용 기능이 있을 때만 부른다 */
  importPending(services: S): Promise<number>;
  /** 공용 기능 없이(시작 오류 화면) API 키를 바꿨다 → 시작 단계를 다시 돈다 */
  retryStartup(): void;
}

export function createManageWiring<S extends ManageServices>(params: ManageWiringParams<S>): ManageHost {
  const { services, config, importPending, retryStartup, ...rest } = params;
  return createManageHost({
    ...rest,
    config,
    keys: { invalidate: (kind) => services()?.keys.invalidate(kind) },
    async importPending() {
      const current = services();
      if (current === undefined) return 0;
      try {
        return await importPending(current);
      } catch (error) {
        // 관리 창 상태를 읽을 때마다 부르므로 같은 문구는 한 번만 낸다
        current.configWarning(`가져올 설정 수를 읽지 못했습니다: ${error instanceof Error ? error.message : String(error)}`);
        return 0;
      }
    },
    onKeysChanged(kind) {
      if (kind === "api" && services() === undefined) retryStartup();
    },
  });
}

/** 메뉴에서 바꾸는 혼잣말·밝기. 관리 창과 같은 처리기로 저장하고, 저장하지 못한 밝기는 이번 실행에만 쓴다 */
export interface MenuSettings {
  /** 저장하지 못한 밝기가 있으면 그것, 아니면 저장된 밝기 */
  currentTheme(): GuiTheme;
  /** 저장된 설정을 다시 알릴 때 저장하지 못한 밝기를 지운다 */
  reset(): void;
  toggleShowThinking(): Promise<void>;
  setTheme(theme: GuiTheme): Promise<void>;
}

export const SETTINGS_WRITE_FAILED_MESSAGE = "설정을 저장하지 못했습니다";
const CONFIG_BROKEN_MESSAGE = "설정 파일을 읽을 수 없습니다";

export function createMenuSettings(deps: {
  config: Pick<AppConfigAccess, "read">;
  setGeneral(patch: Partial<GeneralSettings>): Promise<SettingsResult>;
  /** nativeTheme에 적용한다 */
  applyTheme(theme: GuiTheme): void;
  rebuildMenu(): void;
  onWarning(text: string): void;
}): MenuSettings {
  let themeOverride: GuiTheme | undefined;
  const currentTheme = (): GuiTheme => themeOverride ?? deps.config.read().guiTheme ?? "system";

  /** 저장했으면 true. 못 했으면 경고한다(결과 코드는 문구에 넣지 않는다) */
  async function save(patch: Partial<GeneralSettings>): Promise<boolean> {
    let text: string;
    try {
      const result = await deps.setGeneral(patch);
      if (result.ok) return true;
      text =
        result.reason === "configBroken"
          ? `${SETTINGS_WRITE_FAILED_MESSAGE}: ${CONFIG_BROKEN_MESSAGE}`
          : SETTINGS_WRITE_FAILED_MESSAGE;
    } catch (error) {
      text = `${SETTINGS_WRITE_FAILED_MESSAGE}: ${error instanceof Error ? error.message : String(error)}`;
    }
    deps.onWarning(text);
    return false;
  }

  return {
    currentTheme,
    reset() {
      themeOverride = undefined;
    },
    async toggleShowThinking() {
      const next = !(deps.config.read().showThinking ?? true);
      // 저장하지 못했으면 체크 표시를 원래 값으로 되돌린다
      if (!(await save({ showThinking: next }))) deps.rebuildMenu();
    },
    async setTheme(theme) {
      // 저장하지 못해도 이번 실행에는 고른 밝기를 쓴다. 저장했으면(저장된 값과 같아 알림이 없었어도) 저장된 밝기로 맞춘다
      themeOverride = (await save({ theme })) ? undefined : theme;
      deps.applyTheme(currentTheme());
      deps.rebuildMenu();
    },
  };
}

/** 관리 창·비용 동기화 조립에 앱이 넘기는 것 */
export interface ManageRuntimeParams {
  configDir: string;
  services(): AppServices | undefined;
  fetch: FetchLike;
  /** 키체인(앱은 `auth.ts`의 readKey·writeKey·deleteKey, 테스트는 가짜) */
  keychain: ManageHostDeps["keychain"];
  appState: ManageHostDeps["appState"];
  isOpen(): boolean;
  onSettingsChanged(): void;
  onStateChanged: ManageHostDeps["onStateChanged"];
  /** 동기화 상태가 바뀌었다(관리 창 상태는 여기서 다시 보낸다) */
  onSyncChange(status: CostSyncStatus): void;
  retryStartup(): void;
  onWarning(text: string): void;
}

export interface ManageRuntime {
  config: AppConfigAccess;
  costSync: CostSync;
  host: ManageHost;
}

/** 앱 설정 접근·확정 금액 동기화·관리 창 처리기를 넘겨받은 키체인·API와 설정 폴더의 파일로 만든다 */
export function createManageRuntime(params: ManageRuntimeParams): ManageRuntime {
  const { configDir, services, onWarning } = params;
  const config = createAppConfigAccess({
    services,
    readConfig: () => readUserConfig(configDir),
    writeConfig: (patch) => writeUserConfig(patch, configDir),
    onWarning,
  });
  // host는 아래에서 만든다. 동기화 알림은 만든 뒤에만 오므로 늦게 읽는다
  let host: ManageHost | undefined;
  const costSync = createCostSync({
    adminKey: () => params.keychain.read("admin"),
    appKey: async () => services()?.keys.api() ?? params.keychain.read("api"),
    fetch: params.fetch,
    dir: configDir,
    now: () => new Date(),
    startedOn: async () => (await readUsage(configDir)).startedOn,
    readKeyId: () => config.read().costSync?.apiKeyId,
    writeKeyId: (id, changedAt) => writeCostSyncKeyId(config, id, changedAt),
    apiKeyChangedAt: () => config.read().keys?.api?.changedAt,
    onChange: (status) => {
      params.onSyncChange(status);
      void host?.refreshState();
    },
    onWarning,
  });
  host = createManageWiring({
    services,
    config,
    keychain: params.keychain,
    checkKey: (kind, key) => checkKey(kind, key, params.fetch),
    costSync,
    usage: { read: () => readUsage(configDir) },
    importPending: async (appServices) =>
      pendingCount(
        await scanSources({
          // 관리 창 상태를 읽을 때마다 훑으므로 어댑터 경고도 같은 문구 한 번
          sources: allSources({ homeDir: appServices.homeDir, env: process.env, onWarning: appServices.configWarning }),
          store: appServices.harnessStore,
          appSettings: userConfigAppSettings(appServices.configDir),
        }),
      ),
    appState: params.appState,
    today: () => dayKey(new Date()),
    now: () => new Date(),
    isOpen: params.isOpen,
    onSettingsChanged: params.onSettingsChanged,
    onStateChanged: params.onStateChanged,
    retryStartup: params.retryStartup,
    onWarning,
  });
  return { config, costSync, host };
}
