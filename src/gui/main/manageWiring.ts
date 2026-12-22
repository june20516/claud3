// 관리 창 처리기를 앱에 잇는 조립(spec 3c-1). 공용 기능이 없어도(시작 오류 화면) 관리 창이 돌게
// 설정 읽기를 파일로 대신하고, API 키를 저장하면 시작 단계를 다시 돈다. Electron을 모른다.
import type { AppServices } from "../../app/services.js";
import { createOnceWarning } from "../../harness/session.js";
import type { UserConfig, UserConfigResult } from "../../userConfig.js";
import type { CostSyncState, CostSyncStatus } from "../shared/ipc.js";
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
      fallback = result.config;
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
): Promise<void> {
  await config.reload();
  const costSync = { ...config.read().costSync };
  if (id === undefined) delete costSync.apiKeyId;
  else costSync.apiKeyId = id;
  await config.write({ costSync: Object.keys(costSync).length > 0 ? costSync : undefined });
  await config.reload();
}

/** 동기화 상태 → 비용 패널에 보일 상태 */
export function syncStateOf(status: CostSyncStatus): CostSyncState {
  if (status.state === "disabled" || status.state === "needsKeyChoice") return status.state;
  return status.lastError === undefined ? "ok" : "failed";
}

export interface ManageWiringParams<S extends ManageServices = ManageServices>
  extends Omit<ManageHostDeps, "config" | "keys" | "importPending" | "onKeysChanged"> {
  services(): S | undefined;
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
