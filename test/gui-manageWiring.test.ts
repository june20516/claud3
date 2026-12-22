import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { KeyKind } from "../src/auth.js";
import type { AppState } from "../src/gui/main/appState.js";
import type { FetchLike } from "../src/gui/main/keyCheck.js";
import {
  createAppConfigAccess,
  createManageRuntime,
  createManageWiring,
  createMenuSettings,
  syncStateOf,
  writeCostSyncKeyId,
  type ManageServices,
  type ManageWiringParams,
} from "../src/gui/main/manageWiring.js";
import { defaultPanels, type GeneralSettings, type SettingsResult } from "../src/gui/shared/ipc.js";
import type { UserConfig, UserConfigResult } from "../src/userConfig.js";

function fakeServices(config: UserConfig = {}): ManageServices & { current: { value: UserConfig } } {
  const current = { value: config };
  return {
    current,
    userConfig: () => current.value,
    reloadUserConfig: vi.fn(async () => undefined),
    keys: { api: async () => "unused", invalidate: vi.fn() },
    configWarning: vi.fn(),
  };
}

describe("createAppConfigAccess", () => {
  it("공용 기능이 있으면 그 설정을 읽고 다시 읽기도 공용 기능에 맡긴다", async () => {
    const services = fakeServices({ showThinking: false });
    const readConfig = vi.fn(async (): Promise<UserConfigResult> => ({ config: {}, warnings: [] }));
    const access = createAppConfigAccess({ services: () => services, readConfig, writeConfig: vi.fn(), onWarning: vi.fn() });
    access.setFallback({ showThinking: true });
    expect(access.read()).toEqual({ showThinking: false });
    await access.reload();
    expect(services.reloadUserConfig).toHaveBeenCalledOnce();
    expect(readConfig).not.toHaveBeenCalled();
  });

  it("공용 기능이 없으면(시작 오류) 파일에서 직접 읽고, 같은 경고는 한 번만 낸다", async () => {
    const onWarning = vi.fn();
    const readConfig = vi.fn(async (): Promise<UserConfigResult> => ({ config: { uiLanguage: "en" }, warnings: ["잘못된 값"] }));
    const access = createAppConfigAccess({ services: () => undefined, readConfig, writeConfig: vi.fn(), onWarning });
    expect(access.read()).toEqual({});
    await access.reload();
    await access.reload();
    expect(access.read()).toEqual({ uiLanguage: "en" });
    expect(onWarning).toHaveBeenCalledTimes(1);
    expect(onWarning).toHaveBeenCalledWith("잘못된 값");
  });

  it("공용 기능이 없을 때 파일이 깨졌으면 들고 있던 설정을 그대로 둔다", async () => {
    const access = createAppConfigAccess({
      services: () => undefined,
      readConfig: async () => ({ config: {}, warnings: ["깨짐"], broken: true }),
      writeConfig: vi.fn(),
      onWarning: vi.fn(),
    });
    access.setFallback({ showThinking: false });
    await access.reload();
    expect(access.read()).toEqual({ showThinking: false });
  });

  it("setFallback은 경고 없이 공용 기능 전의 설정을 정한다", () => {
    const access = createAppConfigAccess({ services: () => undefined, readConfig: vi.fn(), writeConfig: vi.fn(), onWarning: vi.fn() });
    access.setFallback({ guiTheme: "dark" });
    expect(access.read()).toEqual({ guiTheme: "dark" });
  });
});

describe("writeCostSyncKeyId", () => {
  function memoryConfig(initial: UserConfig) {
    const disk = { value: initial };
    let loaded = initial;
    return {
      disk,
      access: {
        read: () => loaded,
        reload: vi.fn(async () => {
          loaded = disk.value;
        }),
        write: vi.fn(async (patch: Partial<UserConfig>) => {
          const next: Record<string, unknown> = { ...disk.value };
          for (const [key, value] of Object.entries(patch)) {
            if (value === undefined) delete next[key];
            else next[key] = value;
          }
          disk.value = next as UserConfig;
        }),
      },
    };
  }

  it("다시 읽은 costSync에 키 id를 합쳐 쓰고 다시 읽는다", async () => {
    const { disk, access } = memoryConfig({ showThinking: false });
    disk.value = { showThinking: false, costSync: {} };
    await writeCostSyncKeyId(access, "key_1");
    expect(disk.value).toEqual({ showThinking: false, costSync: { apiKeyId: "key_1" } });
    expect(access.read()).toEqual(disk.value);
  });

  it("바꾼 시각을 주면 keys.api.changedAt도 같은 쓰기 한 번으로 남기고 날짜는 그대로 둔다", async () => {
    const { disk, access } = memoryConfig({
      keys: { api: { changedOn: "2026-12-01", changedAt: "2026-12-01T00:00:00.000Z" }, admin: { changedOn: "2026-11-01" } },
      costSync: { apiKeyId: "old" },
    });
    await writeCostSyncKeyId(access, "key_1", "2026-12-22T10:30:00.000Z");
    expect(access.write).toHaveBeenCalledTimes(1);
    expect(disk.value).toEqual({
      keys: { api: { changedOn: "2026-12-01", changedAt: "2026-12-22T10:30:00.000Z" }, admin: { changedOn: "2026-11-01" } },
      costSync: { apiKeyId: "key_1" },
    });
  });

  it("API 키 기록이 없으면 바꾼 시각의 로컬 날짜를 changedOn으로 둔다", async () => {
    const { disk, access } = memoryConfig({});
    const at = new Date(2026, 11, 22, 10, 30).toISOString();
    await writeCostSyncKeyId(access, "key_1", at);
    expect(disk.value).toEqual({ keys: { api: { changedOn: "2026-12-22", changedAt: at } }, costSync: { apiKeyId: "key_1" } });
  });

  it("undefined면 키 id를 지우고 남는 것이 없으면 costSync 키도 지운다", async () => {
    const { disk, access } = memoryConfig({ costSync: { apiKeyId: "old" } });
    await writeCostSyncKeyId(access, undefined);
    expect(disk.value).toEqual({});
  });
});

describe("syncStateOf", () => {
  it("동기화 상태를 비용 패널 상태로 줄인다", () => {
    expect(syncStateOf({ state: "disabled" })).toBe("disabled");
    expect(syncStateOf({ state: "needsKeyChoice" })).toBe("needsKeyChoice");
    expect(syncStateOf({ state: "idle", syncedAt: "x" })).toBe("ok");
    expect(syncStateOf({ state: "running" })).toBe("ok");
    expect(syncStateOf({ state: "idle", lastError: "auth" })).toBe("failed");
    expect(syncStateOf({ state: "running", lastError: "network" })).toBe("failed");
  });
});

describe("createManageWiring", () => {
  function params(over: Partial<ManageWiringParams> & { services?: () => ManageServices | undefined } = {}): ManageWiringParams {
    const services = over.services ?? (() => undefined);
    let appState: AppState = { recentProjects: [], panels: defaultPanels() };
    const keychain = new Map<KeyKind, string>();
    return {
      services,
      config: createAppConfigAccess({
        services,
        readConfig: async () => ({ config: {}, warnings: [] }),
        writeConfig: async () => undefined,
        onWarning: vi.fn(),
      }),
      keychain: {
        read: async (kind) => keychain.get(kind),
        write: async (kind, value) => void keychain.set(kind, value),
        delete: async (kind) => void keychain.delete(kind),
      },
      checkKey: async () => "ok",
      costSync: {
        status: () => ({ state: "disabled" }),
        syncNow: async () => ({ state: "disabled" }),
        stop: vi.fn(),
        fail: vi.fn(),
        keysChanged: vi.fn(),
        listAppKeys: async () => [],
      },
      usage: { read: async () => ({ startingCreditUsd: 0, spentUsd: 0 }) },
      importPending: vi.fn(async () => 3),
      appState: {
        read: async () => appState,
        update: async (patch) => (appState = patch(appState)),
      },
      today: () => "2026-12-22",
      now: () => new Date("2026-12-22T00:00:00Z"),
      onSettingsChanged: vi.fn(),
      onStateChanged: vi.fn(),
      isOpen: () => true,
      retryStartup: vi.fn(),
      onWarning: vi.fn(),
      ...over,
    };
  }

  it("공용 기능이 없을 때 API 키를 저장하면 시작 단계를 다시 돈다", async () => {
    const p = params();
    const host = createManageWiring(p);
    await host.saveKey("api", "sk-ant-api03-new");
    expect(p.retryStartup).toHaveBeenCalledOnce();
  });

  it("공용 기능이 있으면 API 키를 바꿔도 시작 단계를 다시 돌지 않고 키 캐시를 지운다", async () => {
    const services = fakeServices();
    const p = params({ services: () => services });
    const host = createManageWiring(p);
    await host.saveKey("api", "sk-ant-api03-new");
    expect(p.retryStartup).not.toHaveBeenCalled();
    expect(services.keys.invalidate).toHaveBeenCalledWith("api");
  });

  it("Admin 키를 저장해도 시작 단계를 다시 돌지 않는다", async () => {
    const p = params();
    await createManageWiring(p).saveKey("admin", "sk-ant-admin01-new");
    expect(p.retryStartup).not.toHaveBeenCalled();
  });

  it("공용 기능이 없으면 가져올 설정 수는 0이고 읽지 않는다", async () => {
    const p = params();
    const state = await createManageWiring(p).manageState();
    expect(state.importPending).toBe(0);
    expect(p.importPending).not.toHaveBeenCalled();
  });

  it("가져올 설정 수를 읽지 못하면 구성 경고 거르기로 알리고 0으로 둔다", async () => {
    const services = fakeServices();
    const p = params({
      services: () => services,
      importPending: vi.fn(async () => {
        throw new Error("읽기 실패");
      }),
    });
    const state = await createManageWiring(p).manageState();
    expect(state.importPending).toBe(0);
    expect(services.configWarning).toHaveBeenCalledWith("가져올 설정 수를 읽지 못했습니다: 읽기 실패");
    expect(p.onWarning).not.toHaveBeenCalled();
  });

  it("공용 기능이 있으면 가져올 설정 수를 그 공용 기능으로 읽는다", async () => {
    const services = fakeServices();
    const p = params({ services: () => services });
    expect((await createManageWiring(p).manageState()).importPending).toBe(3);
    expect(p.importPending).toHaveBeenCalledWith(services);
  });

  it("관리 창이 닫혀 있으면 상태를 계산하지도 보내지도 않는다", async () => {
    const services = fakeServices();
    const p = params({ services: () => services, isOpen: () => false });
    const host = createManageWiring(p);
    await host.saveKey("admin", "sk-ant-admin01-new");
    await host.refreshState();
    expect(p.onStateChanged).not.toHaveBeenCalled();
    expect(p.importPending).not.toHaveBeenCalled();
  });
});

describe("createMenuSettings", () => {
  function menu(options: { saved?: UserConfig; results?: Array<SettingsResult | Error> } = {}) {
    const saved = { value: options.saved ?? {} };
    const results = [...(options.results ?? [])];
    const applied: string[] = [];
    const deps = {
      config: { read: () => saved.value },
      setGeneral: vi.fn(async (patch: Partial<GeneralSettings>): Promise<SettingsResult> => {
        const next = results.shift() ?? { ok: true };
        if (next instanceof Error) throw next;
        if (next.ok && patch.theme !== undefined) saved.value = { ...saved.value, guiTheme: patch.theme };
        return next;
      }),
      applyTheme: vi.fn((theme: string) => void applied.push(theme)),
      rebuildMenu: vi.fn(),
      onWarning: vi.fn(),
    };
    return { settings: createMenuSettings(deps), deps, applied };
  }

  it("밝기를 저장하지 못하면 이번 실행에는 고른 밝기를 쓴다", async () => {
    const { settings, deps, applied } = menu({ saved: { guiTheme: "light" }, results: [{ ok: false, reason: "configBroken" }] });
    await settings.setTheme("dark");
    expect(settings.currentTheme()).toBe("dark");
    expect(applied).toEqual(["dark"]);
    expect(deps.rebuildMenu).toHaveBeenCalled();
    expect(deps.onWarning).toHaveBeenCalledWith("설정을 저장하지 못했습니다: 설정 파일을 읽을 수 없습니다");
  });

  it("저장하지 못한 밝기가 있을 때 저장된 값과 같은 밝기를 고르면 그 밝기로 돌아온다", async () => {
    const { settings, deps, applied } = menu({ saved: { guiTheme: "light" }, results: [{ ok: false, reason: "configBroken" }] });
    await settings.setTheme("dark");
    deps.rebuildMenu.mockClear();
    await settings.setTheme("light");
    expect(settings.currentTheme()).toBe("light");
    expect(applied.at(-1)).toBe("light");
    expect(deps.rebuildMenu).toHaveBeenCalled();
  });

  it("reset은 저장하지 못한 밝기를 지운다", async () => {
    const { settings } = menu({ saved: { guiTheme: "light" }, results: [{ ok: false, reason: "configBroken" }] });
    await settings.setTheme("dark");
    settings.reset();
    expect(settings.currentTheme()).toBe("light");
  });

  it("혼잣말 저장이 거절되면 영어 코드 없이 한국어 문구로 경고하고 메뉴를 되돌린다", async () => {
    const { settings, deps } = menu({ saved: { showThinking: true }, results: [{ ok: false, reason: "invalid" }] });
    await settings.toggleShowThinking();
    expect(deps.setGeneral).toHaveBeenCalledWith({ showThinking: false });
    expect(deps.onWarning).toHaveBeenCalledWith("설정을 저장하지 못했습니다");
    expect(deps.rebuildMenu).toHaveBeenCalled();
  });

  it("처리기가 던지면 그 이유를 붙여 경고한다", async () => {
    const { settings, deps } = menu({ results: [new Error("잠금을 얻지 못했습니다")] });
    await settings.toggleShowThinking();
    expect(deps.onWarning).toHaveBeenCalledWith("설정을 저장하지 못했습니다: 잠금을 얻지 못했습니다");
  });
});

describe("createManageRuntime", () => {
  async function runtime(keys: Partial<Record<KeyKind, string>>, fetch: FetchLike = vi.fn(async () => ({ status: 200, json: async () => ({}) }))) {
    const dir = await mkdtemp(join(tmpdir(), "manage-runtime-"));
    const keychain = new Map<KeyKind, string>(Object.entries(keys) as [KeyKind, string][]);
    let appState: AppState = { recentProjects: [], panels: defaultPanels() };
    const onStateChanged = vi.fn();
    const onSyncChange = vi.fn();
    const made = createManageRuntime({
      configDir: dir,
      services: () => undefined,
      fetch,
      keychain: {
        read: vi.fn(async (kind: KeyKind) => keychain.get(kind)),
        write: vi.fn(async (kind: KeyKind, value: string) => void keychain.set(kind, value)),
        delete: vi.fn(async (kind: KeyKind) => void keychain.delete(kind)),
      },
      appState: { read: async () => appState, update: async (patch) => (appState = patch(appState)) },
      isOpen: () => true,
      onSettingsChanged: vi.fn(),
      onStateChanged,
      onSyncChange,
      retryStartup: vi.fn(),
      onWarning: vi.fn(),
    });
    return { ...made, dir, onStateChanged, onSyncChange, fetch, cleanup: () => rm(dir, { recursive: true, force: true }) };
  }

  it("동기화 상태가 바뀌면 알리고 관리 창 상태를 다시 보낸다", async () => {
    const r = await runtime({});
    try {
      r.costSync.start();
      await vi.waitFor(() => expect(r.onSyncChange).toHaveBeenCalledWith({ state: "disabled" }));
      await vi.waitFor(() => expect(r.onStateChanged).toHaveBeenCalled());
      expect(vi.mocked(r.fetch)).not.toHaveBeenCalled();
    } finally {
      r.costSync.stop();
      await r.cleanup();
    }
  });

  it("주입한 키체인의 Admin 키로 동기화하고, 설정의 API 키 교체 시각부터 확정으로 받는다", async () => {
    const fetch = vi.fn(async (_url: string, init?: { headers?: Record<string, string> }) => {
      expect(init?.headers?.["x-api-key"]).toBe("sk-ant-admin01-fake");
      return {
        status: 200,
        json: async () => ({ data: [], data_refreshed_at: "2026-12-22T00:00:00Z", has_more: false, next_page: null }),
      };
    });
    const r = await runtime({ admin: "sk-ant-admin01-fake" }, fetch);
    try {
      const changedAt = new Date(Date.now() - 2 * 3_600_000 - 60_000).toISOString();
      r.config.setFallback({ costSync: { apiKeyId: "apikey_01" }, keys: { api: { changedOn: "2026-12-22", changedAt } } });
      await r.costSync.syncNow();
      const file = JSON.parse(await readFile(join(r.dir, "usage", "confirmed.json"), "utf8")) as { coveredFrom: string };
      expect(file.coveredFrom).toBe(new Date(Math.ceil(Date.parse(changedAt) / 3_600_000) * 3_600_000).toISOString());
    } finally {
      await r.cleanup();
    }
  });
});
