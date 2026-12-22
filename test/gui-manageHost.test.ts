import { describe, expect, it, vi } from "vitest";
import type { KeyKind } from "../src/auth.js";
import { DEFAULT_PRICE_TABLE } from "../src/harness/pricing.js";
import type { AppState } from "../src/gui/main/appState.js";
import { createManageHost, type ManageHostDeps } from "../src/gui/main/manageHost.js";
import { defaultPanels, type CostSyncStatus, type ManageState } from "../src/gui/shared/ipc.js";
import { ConfigBrokenError, type UserConfig } from "../src/userConfig.js";
import { InvalidKeyInputError } from "../src/auth.js";

const API_KEY = "sk-ant-api03-SECRETVALUE-abcd";
const TODAY = "2026-12-22";
const NOW_ISO = "2026-12-22T03:00:00.000Z";

interface Fixture {
  host: ReturnType<typeof createManageHost>;
  deps: ManageHostDeps;
  /** 디스크의 설정(write가 바꾼다) */
  disk: { value: UserConfig };
  /** 순서를 보는 기록 */
  log: string[];
  keychain: Map<KeyKind, string>;
  states: ManageState[];
  appState: { value: AppState };
}

function setup(options: { config?: UserConfig; keys?: Partial<Record<KeyKind, string>>; broken?: boolean } = {}): Fixture {
  const log: string[] = [];
  const disk = { value: structuredClone(options.config ?? {}) };
  // read()는 reload() 전까지 앞의 값을 돌려준다(공용 기능처럼)
  let loaded: UserConfig = structuredClone(disk.value);
  const keychain = new Map<KeyKind, string>(Object.entries(options.keys ?? {}) as [KeyKind, string][]);
  const states: ManageState[] = [];
  const appState = { value: { recentProjects: [], panels: defaultPanels() } as AppState };
  let syncStatus: CostSyncStatus = { state: "disabled" };
  const deps: ManageHostDeps = {
    config: {
      read: () => loaded,
      write: vi.fn(async (patch: Partial<UserConfig>) => {
        log.push("write");
        if (options.broken) throw new ConfigBrokenError("/x/config.json이 깨져 있어 저장하지 않았습니다");
        const next: Record<string, unknown> = { ...disk.value };
        for (const [key, value] of Object.entries(patch)) {
          if (value === undefined) delete next[key];
          else next[key] = value;
        }
        disk.value = structuredClone(next) as UserConfig;
      }),
      reload: vi.fn(async () => {
        log.push("reload");
        loaded = structuredClone(disk.value);
      }),
    },
    keychain: {
      read: vi.fn(async (kind: KeyKind) => keychain.get(kind)),
      write: vi.fn(async (kind: KeyKind, value: string) => {
        log.push(`keychain.write:${kind}`);
        keychain.set(kind, value);
      }),
      delete: vi.fn(async (kind: KeyKind) => {
        log.push(`keychain.delete:${kind}`);
        keychain.delete(kind);
      }),
    },
    keys: { invalidate: vi.fn((kind: KeyKind) => void log.push(`invalidate:${kind}`)) },
    checkKey: vi.fn(async () => {
      log.push("checkKey");
      return "ok" as const;
    }),
    costSync: {
      status: () => syncStatus,
      syncNow: vi.fn(async () => {
        syncStatus = { state: "idle", syncedAt: "2026-12-22T01:00:00.000Z" };
        return syncStatus;
      }),
      stop: vi.fn(() => void log.push("stop")),
      fail: vi.fn((code) => void log.push(`fail:${code}`)),
      keysChanged: vi.fn(() => void log.push("keysChanged")),
      listAppKeys: vi.fn(async () => [{ id: "k1", name: "앱", hint: "sk-ant-api03-R2D...igAA", createdAt: "2026-01-01" }]),
    },
    usage: { read: async () => ({ startingCreditUsd: 100, spentUsd: 3, startedOn: "2026-12-01" }) },
    importPending: async () => 2,
    appState: {
      read: async () => appState.value,
      update: async (patch) => {
        appState.value = patch(appState.value);
        return appState.value;
      },
    },
    today: () => TODAY,
    now: () => new Date("2026-12-22T03:00:00.000Z"),
    onSettingsChanged: vi.fn(() => void log.push("settingsChanged")),
    onStateChanged: (state) => void states.push(state),
    onKeysChanged: vi.fn((kind: KeyKind) => void log.push(`keysChangedEvent:${kind}`)),
    onWarning: vi.fn(),
  };
  return { host: createManageHost(deps), deps, disk, log, keychain, states, appState };
}

describe("manageState", () => {
  it("기본값으로 채우고 키 값은 싣지 않는다", async () => {
    const { host } = setup({ keys: { api: API_KEY }, config: { keys: { api: { changedOn: "2026-12-01" } } } });
    const state = await host.manageState();
    expect(JSON.stringify(state)).not.toContain("sk-ant");
    expect(state.section).toBe("settings:keys");
    expect(state.keys).toEqual({ api: { registered: true, changedOn: "2026-12-01" }, admin: { registered: false } });
    expect(state.general).toEqual({
      permissionMode: "default",
      showThinking: true,
      theme: "system",
      uiLanguage: "system",
      rulebookNames: ["AGENTS.md", "CLAUDE.md"],
      holidays: [],
    });
    expect(state.startingCredit).toEqual({ usd: 100, startedOn: "2026-12-01" });
    expect(state.sync).toEqual({ state: "disabled" });
    expect(state.importPending).toBe(2);
    expect(state.shortcuts.find((row) => row.action === "find")).toEqual({
      action: "find", key: "CmdOrCtrl+F", defaultKey: "CmdOrCtrl+F", fixed: false,
    });
    expect(state.prices.map((row) => row.model)).toEqual(Object.keys(DEFAULT_PRICE_TABLE));
  });

  it("고친 가격과 더한 모델을 표에 보인다", async () => {
    const price = { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 1.5 };
    const { host } = setup({ config: { prices: { "claude-opus-5-5": price, "my-model": price } } });
    const { prices } = await host.manageState();
    expect(prices.find((row) => row.model === "claude-opus-5-5")).toEqual({
      model: "claude-opus-5-5", price, isDefault: false, defaultPrice: DEFAULT_PRICE_TABLE["claude-opus-5-5"],
    });
    expect(prices.find((row) => row.model === "claude-haiku-5-5")?.isDefault).toBe(true);
    expect(prices.at(-1)).toEqual({ model: "my-model", price, isDefault: false });
  });

  it("가져오기 수를 읽지 못하면 0이고 경고한다", async () => {
    const fixture = setup();
    fixture.deps.importPending = async () => {
      throw new Error("읽기 실패");
    };
    const host = createManageHost(fixture.deps);
    expect((await host.manageState()).importPending).toBe(0);
    expect(fixture.deps.onWarning).toHaveBeenCalled();
  });

  it("setManageSection은 앱 상태에 화면을 적고, 화면이 이미 고른 화면이라 상태는 다시 보내지 않는다", async () => {
    const { host, appState, states } = setup();
    await host.setManageSection("settings:cost");
    expect(appState.value.manage).toEqual({ section: "settings:cost" });
    expect((await host.manageState()).section).toBe("settings:cost");
    expect(states).toEqual([]);
  });

  it("refreshState가 겹치면 가장 나중에 시작한 상태만 보낸다", async () => {
    const fixture = setup();
    const reads: Array<(value: { startingCreditUsd: number; spentUsd: number }) => void> = [];
    fixture.deps.usage.read = () => new Promise((resolve) => reads.push(resolve));
    const host = createManageHost(fixture.deps);
    const first = host.refreshState();
    const second = host.refreshState();
    await vi.waitFor(() => expect(reads).toHaveLength(2));
    reads[1]({ startingCreditUsd: 2, spentUsd: 0 });
    await second;
    reads[0]({ startingCreditUsd: 1, spentUsd: 0 });
    await first;
    expect(fixture.states.map((state) => state.startingCredit.usd)).toEqual([2]);
  });
});

describe("saveKey", () => {
  it("API 키: 저장 → 동기화 멈춤 → 날짜·키 id 지우기 → 캐시 지움 → 다시 읽기 → 동기화 다시 → 연결 확인", async () => {
    const { host, deps, disk, log, keychain, states } = setup({
      config: { costSync: { apiKeyId: "old" }, showThinking: false },
    });
    const status = await host.saveKey("api", `  ${API_KEY}  `);
    expect(keychain.get("api")).toBe(API_KEY);
    // 바꾼 시각도 적는다. 비용 동기화가 그 앞 시간을 확정으로 보지 않는다
    expect(disk.value).toEqual({ showThinking: false, keys: { api: { changedOn: TODAY, changedAt: NOW_ISO } } });
    expect(log).toEqual([
      "keychain.write:api", "stop", "reload", "write", "invalidate:api", "reload", "keysChanged", "keysChangedEvent:api", "checkKey",
    ]);
    expect(deps.checkKey).toHaveBeenCalledWith("api", API_KEY);
    expect(status).toEqual({ registered: true, changedOn: TODAY, check: "ok", checkedAt: "2026-12-22T03:00:00.000Z" });
    expect(JSON.stringify(states)).not.toContain("sk-ant");
    expect(states.at(-1)?.keys.api).toEqual(status);
    expect(deps.onWarning).not.toHaveBeenCalled();
  });

  it("Admin 키: 동기화를 멈추지 않고 키 id도 두며, 캐시를 지운 뒤 keysChanged", async () => {
    const { host, disk, log } = setup({ config: { costSync: { apiKeyId: "k1" }, keys: { api: { changedOn: "2026-12-01" } } } });
    await host.saveKey("admin", "sk-ant-admin01-xyz");
    expect(disk.value).toEqual({
      costSync: { apiKeyId: "k1" },
      keys: { api: { changedOn: "2026-12-01" }, admin: { changedOn: TODAY, changedAt: NOW_ISO } },
    });
    expect(log).toEqual(["keychain.write:admin", "reload", "write", "invalidate:admin", "reload", "keysChanged", "keysChangedEvent:admin", "checkKey"]);
  });

  it("다듬을 수 없는 값이면 저장하지 않고 invalid", async () => {
    const { host, deps, keychain } = setup({ keys: { api: API_KEY } });
    const status = await host.saveKey("api", "sk-ant\nabc");
    expect(status).toEqual({ registered: true, error: "invalid" });
    expect(deps.keychain.write).not.toHaveBeenCalled();
    expect(keychain.get("api")).toBe(API_KEY);
  });

  it("키체인 쓰기 실패면 날짜를 바꾸지 않고 error keychain", async () => {
    const { host, deps, log } = setup();
    deps.keychain.write = vi.fn(async () => {
      throw new Error("security 실패");
    });
    const status = await host.saveKey("api", API_KEY);
    expect(status).toEqual({ registered: false, error: "keychain" });
    expect(deps.config.write).not.toHaveBeenCalled();
    expect(log).not.toContain("invalidate:api");
    expect(log).not.toContain("keysChanged");
  });

  it("연결 확인이 실패해도 저장은 남고 결과를 보인다", async () => {
    const { host, deps, keychain } = setup();
    deps.checkKey = vi.fn(async () => {
      throw new Error("네트워크");
    });
    const status = await host.saveKey("api", API_KEY);
    expect(keychain.get("api")).toBe(API_KEY);
    expect(status.check).toBe("failed");
  });

  it("설정 파일이 깨졌으면 키는 저장하되 error configBroken이고, API 키 id를 못 지웠으니 동기화를 다시 시작하지 않고 쓰기 실패로 둔다", async () => {
    const { host, log, keychain } = setup({ broken: true });
    const status = await host.saveKey("api", API_KEY);
    expect(keychain.get("api")).toBe(API_KEY);
    expect(status.error).toBe("configBroken");
    expect(log).toContain("invalidate:api");
    expect(log).not.toContain("keysChanged");
    expect(log).toContain("fail:write");
  });

  it("키체인이 키 형식을 거절하면 invalid", async () => {
    const { host, deps } = setup();
    deps.keychain.write = vi.fn(async () => {
      throw new InvalidKeyInputError("키체인 명령이 너무 깁니다");
    });
    expect((await host.saveKey("api", API_KEY)).error).toBe("invalid");
  });

  it("깨짐이 아닌 설정 쓰기 실패는 configWrite이고 경고에 키 값이 없다", async () => {
    const { host, deps, log } = setup();
    deps.config.write = vi.fn(async () => {
      throw new Error("잠금 실패");
    });
    const status = await host.saveKey("api", API_KEY);
    expect(status.error).toBe("configWrite");
    expect(log).not.toContain("keysChanged");
    // 동기화 상태도 쓰기 실패로 드러낸다
    expect(log).toContain("fail:write");
    expect(JSON.stringify(vi.mocked(deps.onWarning).mock.calls)).not.toContain("sk-ant");
  });

  it("Admin 키는 설정 파일이 깨져도 동기화를 다시 시작한다", async () => {
    const { host, log } = setup({ broken: true });
    const status = await host.saveKey("admin", "sk-ant-admin01-xyz");
    expect(status.error).toBe("configBroken");
    expect(log).toContain("keysChanged");
  });
});

describe("deleteKey·checkKey", () => {
  it("API 키 삭제: 동기화 멈춤 → 날짜·키 id → 캐시 → 다시 읽기 → keysChanged", async () => {
    const { host, disk, log } = setup({ keys: { api: API_KEY }, config: { costSync: { apiKeyId: "k1" } } });
    const status = await host.deleteKey("api");
    expect(status).toEqual({ registered: false, changedOn: TODAY });
    expect(disk.value).toEqual({ keys: { api: { changedOn: TODAY, changedAt: NOW_ISO } } });
    expect(log).toEqual(["keychain.delete:api", "stop", "reload", "write", "invalidate:api", "reload", "keysChanged", "keysChangedEvent:api"]);
  });

  it("Admin 키 삭제는 costSync.keysChanged를 부른다", async () => {
    const { host, deps } = setup({ keys: { admin: "sk-ant-admin01-xyz" } });
    await host.deleteKey("admin");
    expect(deps.costSync.keysChanged).toHaveBeenCalledTimes(1);
    expect(deps.keys.invalidate).toHaveBeenCalledWith("admin");
  });

  it("삭제 실패면 error keychain이고 아무것도 바꾸지 않는다", async () => {
    const { host, deps } = setup({ keys: { api: API_KEY } });
    deps.keychain.delete = vi.fn(async () => {
      throw new Error("x");
    });
    expect(await host.deleteKey("api")).toEqual({ registered: true, error: "keychain" });
    expect(deps.config.write).not.toHaveBeenCalled();
  });

  it("삭제하면 앞의 연결 결과를 지운다", async () => {
    const { host } = setup({ keys: { api: API_KEY } });
    await host.checkKey("api");
    await host.deleteKey("api");
    expect((await host.manageState()).keys.api.check).toBeUndefined();
  });

  it("checkKey는 등록된 키로 확인하고 결과를 기억한다", async () => {
    const { host, deps } = setup({ keys: { admin: "sk-ant-admin01-xyz" } });
    deps.checkKey = vi.fn(async () => "unauthorized" as const);
    const status = await host.checkKey("admin");
    expect(status).toEqual({ registered: true, check: "unauthorized", checkedAt: "2026-12-22T03:00:00.000Z" });
    expect((await host.manageState()).keys.admin).toEqual(status);
  });

  it("확인하는 사이 키를 바꾸면 옛 확인의 늦은 결과를 버린다", async () => {
    const { host, deps } = setup({ keys: { api: API_KEY } });
    let releaseOld: (result: "unauthorized") => void = () => undefined;
    deps.checkKey = vi.fn(async (_kind: KeyKind, key: string) => {
      if (key === API_KEY) return new Promise<"unauthorized">((resolve) => (releaseOld = resolve));
      return "ok" as const;
    });
    const oldCheck = host.checkKey("api");
    await vi.waitFor(() => expect(deps.checkKey).toHaveBeenCalledTimes(1));
    const saved = await host.saveKey("api", "sk-ant-api03-NEWKEY");
    expect(saved.check).toBe("ok");
    releaseOld("unauthorized");
    await oldCheck;
    expect((await host.manageState()).keys.api.check).toBe("ok");
  });

  it("키가 없으면 앞의 연결 결과를 붙이지 않는다", async () => {
    const { host, keychain } = setup({ keys: { admin: "sk-ant-admin01-xyz" } });
    await host.checkKey("admin");
    // 밖(다른 도구)에서 지웠다
    keychain.delete("admin");
    expect((await host.manageState()).keys.admin).toEqual({ registered: false });
  });

  it("등록되지 않은 키는 확인하지 않는다", async () => {
    const { host, deps } = setup();
    expect(await host.checkKey("api")).toEqual({ registered: false });
    expect(deps.checkKey).not.toHaveBeenCalled();
  });
});

describe("setGeneral", () => {
  it("쓰고 다시 읽은 뒤 바뀐 화면 설정을 알린다", async () => {
    const { host, disk, log, deps } = setup();
    const result = await host.setGeneral({ theme: "dark", showThinking: false, uiLanguage: "en", permissionMode: "plan" });
    expect(result).toEqual({ ok: true });
    expect(disk.value).toEqual({ guiTheme: "dark", showThinking: false, uiLanguage: "en", permissionMode: "plan" });
    expect(log).toEqual(["reload", "write", "reload", "settingsChanged"]);
    expect(deps.config.read().guiTheme).toBe("dark");
  });

  it("쓰기 뒤 다시 읽기가 실패해도 바뀐 화면 설정을 알린다", async () => {
    const { host, deps } = setup();
    deps.config.reload = vi.fn(async () => {
      throw new Error("읽기 실패");
    });
    expect(await host.setGeneral({ uiLanguage: "en" })).toEqual({ ok: true });
    expect(deps.onSettingsChanged).toHaveBeenCalledTimes(1);
    expect(deps.onWarning).toHaveBeenCalled();
  });

  it("화면 설정이 바뀌지 않았으면 알리지 않는다", async () => {
    const { host, deps } = setup({ config: { showThinking: false } });
    await host.setGeneral({ showThinking: false, permissionMode: "plan" });
    await host.setGeneral({ holidays: ["2026-12-24"] });
    expect(deps.onSettingsChanged).not.toHaveBeenCalled();
  });

  it("룰북 이름 둘 다 끄기는 invalid", async () => {
    const { host, deps } = setup();
    expect(await host.setGeneral({ rulebookNames: [] })).toEqual({ ok: false, reason: "invalid" });
    expect(deps.config.write).not.toHaveBeenCalled();
  });

  it("룰북 이름이 파일 이름이 아니면 invalid", async () => {
    const { host } = setup();
    for (const name of ["", "a/b.md", "..", "a\\b.md"]) {
      expect(await host.setGeneral({ rulebookNames: [name] })).toEqual({ ok: false, reason: "invalid" });
    }
  });

  it("합치기 바탕은 쓰기 직전에 다시 읽은 값이다(밖에서 바뀐 키를 덮지 않는다)", async () => {
    const { host, disk } = setup({ config: { prices: { "a-model": { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 } } } });
    // 처리기가 들고 있는 값과 달리, 디스크에 다른 모델 가격이 더해졌다
    disk.value = { prices: { ...disk.value.prices, "b-model": { input: 2, output: 2, cacheRead: 2, cacheWrite: 2 } } };
    await host.setPrice("c-model", { input: 3, output: 3, cacheRead: 3, cacheWrite: 3 });
    expect(Object.keys(disk.value.prices ?? {})).toEqual(["a-model", "b-model", "c-model"]);
  });

  it("기본 룰북 이름이면 키를 지우고, 아니면 중복 없이 적는다", async () => {
    const { host, disk } = setup({ config: { rulebookNames: ["CLAUDE.md"] } });
    await host.setGeneral({ rulebookNames: ["AGENTS.md", "CLAUDE.md"] });
    expect(disk.value).toEqual({});
    await host.setGeneral({ rulebookNames: ["CLAUDE.md", "CLAUDE.md"] });
    expect(disk.value).toEqual({ rulebookNames: ["CLAUDE.md"] });
  });

  it("휴가는 날짜만 받고 정렬·중복 제거, 비면 키를 지운다", async () => {
    const { host, disk } = setup({ config: { holidays: ["2026-01-01"] } });
    expect(await host.setGeneral({ holidays: ["2026-13-01"] })).toEqual({ ok: false, reason: "invalid" });
    await host.setGeneral({ holidays: ["2026-12-31", "2026-12-24", "2026-12-31"] });
    expect(disk.value).toEqual({ holidays: ["2026-12-24", "2026-12-31"] });
    await host.setGeneral({ holidays: [] });
    expect(disk.value).toEqual({});
  });

  it("깨진 설정 파일이면 configBroken", async () => {
    const { host, deps } = setup({ broken: true });
    expect(await host.setGeneral({ showThinking: false })).toEqual({ ok: false, reason: "configBroken" });
    // 합치기 바탕을 읽는 한 번뿐, 쓰기 뒤 다시 읽지 않는다
    expect(deps.config.reload).toHaveBeenCalledTimes(1);
    expect(deps.onSettingsChanged).not.toHaveBeenCalled();
  });

  it("깨진 파일이 아닌 쓰기 실패는 던진다", async () => {
    const { host, deps } = setup();
    deps.config.write = vi.fn(async () => {
      throw new Error("잠금 실패");
    });
    await expect(host.setGeneral({ showThinking: false })).rejects.toThrow("잠금 실패");
  });
});

describe("가격", () => {
  const price = { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 1.5 };

  it("setPrice는 그 모델만 덮고 다시 읽는다", async () => {
    const { host, disk, log } = setup();
    expect(await host.setPrice("claude-opus-5-5", price)).toEqual({ ok: true });
    expect(disk.value).toEqual({ prices: { "claude-opus-5-5": price } });
    expect(log).toEqual(["reload", "write", "reload"]);
  });

  it("기본값과 같은 가격이나 null이면 키를 지운다", async () => {
    const { host, disk } = setup({ config: { prices: { "claude-opus-5-5": price, "my-model": price } } });
    await host.setPrice("claude-opus-5-5", { ...DEFAULT_PRICE_TABLE["claude-opus-5-5"] });
    expect(disk.value).toEqual({ prices: { "my-model": price } });
    await host.setPrice("my-model", null);
    expect(disk.value).toEqual({});
  });

  it("resetPrices는 prices를 지운다", async () => {
    const { host, disk } = setup({ config: { prices: { "my-model": price }, showThinking: true } });
    expect(await host.resetPrices()).toEqual({ ok: true });
    expect(disk.value).toEqual({ showThinking: true });
  });

  it("깨진 설정 파일이면 configBroken", async () => {
    const { host } = setup({ broken: true });
    expect(await host.setPrice("claude-opus-5-5", price)).toEqual({ ok: false, reason: "configBroken" });
    expect(await host.resetPrices()).toEqual({ ok: false, reason: "configBroken" });
  });
});

describe("단축키", () => {
  it("겹침이면 저장하지 않고 conflict", async () => {
    const { host, deps } = setup();
    expect(await host.setShortcut("find", "CmdOrCtrl+K")).toEqual({ conflict: "openSessions" });
    expect(deps.config.write).not.toHaveBeenCalled();
  });

  it("예약 키·수정키 없음·읽을 수 없는 글은 reject", async () => {
    const { host, deps } = setup();
    expect(await host.setShortcut("find", "CmdOrCtrl+Q")).toEqual({ reject: "reserved" });
    expect(await host.setShortcut("find", "Shift+J")).toEqual({ reject: "needsModifier" });
    expect(await host.setShortcut("find", "Hyper+J")).toEqual({ reject: "invalid" });
    expect(await host.forceShortcut("find", "CmdOrCtrl+C")).toEqual({ reject: "reserved" });
    expect(deps.config.write).not.toHaveBeenCalled();
  });

  it("바꿀 수 없는 동작은 reject invalid", async () => {
    const { host } = setup();
    expect(await host.setShortcut("quit", "CmdOrCtrl+J")).toEqual({ reject: "invalid" });
    expect(await host.forceShortcut("interrupt", "CmdOrCtrl+J")).toEqual({ reject: "invalid" });
  });

  it("수정키 순서를 맞춰 저장하고 설정 변경을 알린다", async () => {
    const { host, disk, log } = setup();
    expect(await host.setShortcut("find", "CmdOrCtrl+Shift+J")).toEqual({ ok: true });
    expect(disk.value).toEqual({ shortcuts: { find: "Shift+CmdOrCtrl+J" } });
    expect(log).toEqual(["reload", "write", "reload", "settingsChanged"]);
  });

  it("기본값과 같은 키나 null은 설정에서 지운다", async () => {
    const { host, disk } = setup({ config: { shortcuts: { find: "CmdOrCtrl+J", focusInput: "CmdOrCtrl+M" } } });
    await host.setShortcut("find", "CmdOrCtrl+F");
    expect(disk.value).toEqual({ shortcuts: { focusInput: "CmdOrCtrl+M" } });
    await host.setShortcut("focusInput", null);
    expect(disk.value).toEqual({});
  });

  it("null로 기본값에 돌릴 때도 그 키를 다른 동작이 쓰면 conflict", async () => {
    const { host, deps } = setup({ config: { shortcuts: { find: "CmdOrCtrl+K", openSessions: "CmdOrCtrl+J" } } });
    expect(await host.setShortcut("openSessions", null)).toEqual({ conflict: "find" });
    expect(deps.config.write).not.toHaveBeenCalled();
  });

  it("forceShortcut은 상대를 해제한다", async () => {
    const { host, disk, deps } = setup();
    expect(await host.forceShortcut("find", "CmdOrCtrl+K")).toEqual({ ok: true });
    expect(disk.value).toEqual({ shortcuts: { openSessions: "", find: "CmdOrCtrl+K" } });
    expect(deps.onSettingsChanged).toHaveBeenCalledTimes(1);
    const state = await host.manageState();
    expect(state.shortcuts.find((row) => row.action === "openSessions")?.key).toBe("");
  });

  it("forceShortcut은 겹침이 없으면 그 동작만 저장한다", async () => {
    const { host, disk } = setup({ config: { shortcuts: { focusInput: "CmdOrCtrl+M" } } });
    expect(await host.forceShortcut("find", "CmdOrCtrl+J")).toEqual({ ok: true });
    expect(disk.value).toEqual({ shortcuts: { focusInput: "CmdOrCtrl+M", find: "CmdOrCtrl+J" } });
  });

  it("forceShortcut은 key가 null이면 거절한다", async () => {
    const { host, deps } = setup();
    expect(await host.forceShortcut("find", null)).toEqual({ reject: "invalid" });
    expect(deps.config.write).not.toHaveBeenCalled();
  });

  it("resetShortcuts는 shortcuts를 지운다", async () => {
    const { host, disk, deps } = setup({ config: { shortcuts: { find: "CmdOrCtrl+J" } } });
    expect(await host.resetShortcuts()).toEqual({ ok: true });
    expect(disk.value).toEqual({});
    expect(deps.onSettingsChanged).toHaveBeenCalledTimes(1);
  });

  it("깨진 설정 파일이면 configBroken", async () => {
    const { host } = setup({ broken: true });
    expect(await host.setShortcut("find", "CmdOrCtrl+J")).toEqual({ ok: false, reason: "configBroken" });
  });
});

describe("비용 동기화", () => {
  it("syncCost는 지금 동기화하고 상태를 알린다", async () => {
    const { host, states } = setup();
    expect(await host.syncCost()).toEqual({ state: "idle", syncedAt: "2026-12-22T01:00:00.000Z" });
    expect(states.at(-1)?.sync).toEqual({ state: "idle", syncedAt: "2026-12-22T01:00:00.000Z" });
  });

  it("setAppKeyId는 키 id를 적고 다시 읽은 뒤 동기화를 다시 시작한다", async () => {
    const { host, disk, log } = setup({ config: { keys: { admin: { changedOn: "2026-12-01" } } } });
    await host.setAppKeyId("k1");
    expect(disk.value).toEqual({ keys: { admin: { changedOn: "2026-12-01" } }, costSync: { apiKeyId: "k1" } });
    expect(log).toEqual(["reload", "write", "reload", "keysChanged"]);
  });

  it("setAppKeyId는 설정이 깨졌으면 던지고 동기화를 다시 시작하지 않는다", async () => {
    const { host, deps, states } = setup({ broken: true });
    await expect(host.setAppKeyId("k1")).rejects.toThrow("앱 키 ID를 저장하지 않았습니다");
    expect(deps.costSync.keysChanged).not.toHaveBeenCalled();
    expect(states).toEqual([]);
  });

  it("listAppKeys는 동기화 쪽 목록을 그대로 돌려준다", async () => {
    const { host } = setup();
    expect((await host.listAppKeys()).map((key) => key.id)).toEqual(["k1"]);
  });
});
