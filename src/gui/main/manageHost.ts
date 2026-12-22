// 관리 창(spec 3c-1)의 main 쪽 처리: 키·일반 설정·가격·단축키·비용 동기화를 읽고 바꾼다. Electron을 모른다.
// 키 값은 키체인과 연결 확인에만 넘기고 상태·경고·오류에 싣지 않는다.
import { InvalidKeyInputError, normalizeKeyInput, type KeyKind } from "../../auth.js";
import { DEFAULT_RULEBOOK_NAMES } from "../../harness/config/rulebook.js";
import { DEFAULT_PRICE_TABLE, type ModelPrice } from "../../harness/pricing.js";
import { isDateKey } from "../../persona/condition/dates.js";
import type { UsageSnapshot } from "../../usageStore.js";
import { ConfigBrokenError, isRulebookFileName, type UserConfig } from "../../userConfig.js";
import {
  SHORTCUT_ACTIONS,
  effectiveShortcuts,
  findConflict,
  validateAccelerator,
  type ShortcutAction,
} from "../shared/shortcuts.js";
import type {
  AppKeyChoice,
  CostSyncStatus,
  GeneralSettings,
  KeyStatus,
  ManageSection,
  ManageState,
  SettingsResult,
  ShortcutResult,
} from "../shared/ipc.js";
import { DEFAULT_MANAGE_SECTION, type AppState } from "./appState.js";
import type { CostSync } from "./costSync.js";
import type { KeyCheckResult } from "./keyCheck.js";

export interface ManageHostDeps {
  config: {
    /** 지금의 앱 설정(공용 기능이 들고 있는 값) */
    read(): UserConfig;
    /** patch 키만 바꾼다. 파일이 깨졌으면 `ConfigBrokenError` */
    write(patch: Partial<UserConfig>): Promise<void>;
    /** 공용 기능이 `config.json`을 다시 읽는다(spec D21) */
    reload(): Promise<void>;
  };
  keychain: {
    read(kind: KeyKind): Promise<string | undefined>;
    write(kind: KeyKind, value: string): Promise<void>;
    delete(kind: KeyKind): Promise<void>;
  };
  /** 공용 기능의 키 캐시 */
  keys: { invalidate(kind: KeyKind): void };
  checkKey(kind: KeyKind, key: string): Promise<KeyCheckResult>;
  costSync: Pick<CostSync, "status" | "syncNow" | "stop" | "fail" | "keysChanged" | "listAppKeys">;
  usage: { read(): Promise<UsageSnapshot> };
  /** 가져올 설정 수(`pendingCount`) */
  importPending(): Promise<number>;
  appState: { read(): Promise<AppState>; update(patch: (state: AppState) => AppState): Promise<AppState> };
  /** 로컬 날짜(`YYYY-MM-DD`) */
  today(): string;
  now(): Date;
  /** 혼잣말·밝기·언어·단축키가 바뀌었다(모든 창에 `settings:changed`, 메뉴 다시 만들기) */
  onSettingsChanged(): void;
  /** 관리 창에 보낼 상태 */
  onStateChanged(state: ManageState): void;
  /** 관리 창이 열려 있는지. 거짓이면 상태를 계산하지 않는다(가져오기 훑기를 아낀다). 없으면 늘 열림으로 본다 */
  isOpen?(): boolean;
  /** 키를 저장하거나 지웠다(시작 창 다시 시도 등) */
  onKeysChanged(kind: KeyKind): void;
  onWarning(text: string): void;
}

export interface ManageHost {
  manageState(): Promise<ManageState>;
  setManageSection(section: ManageSection): Promise<void>;
  saveKey(kind: KeyKind, value: string): Promise<KeyStatus>;
  deleteKey(kind: KeyKind): Promise<KeyStatus>;
  checkKey(kind: KeyKind): Promise<KeyStatus>;
  setGeneral(patch: Partial<GeneralSettings>): Promise<SettingsResult>;
  setPrice(model: string, price: ModelPrice | null): Promise<SettingsResult>;
  resetPrices(): Promise<SettingsResult>;
  syncCost(): Promise<CostSyncStatus>;
  listAppKeys(): Promise<AppKeyChoice[]>;
  setAppKeyId(id: string): Promise<void>;
  setShortcut(action: ShortcutAction, key: string | null): Promise<ShortcutResult>;
  /** 겹치는 동작의 단축키를 비우고 바꾼다. key가 null이면 거절 */
  forceShortcut(action: ShortcutAction, key: string | null): Promise<ShortcutResult>;
  resetShortcuts(): Promise<SettingsResult>;
  /** 지금 상태를 `onStateChanged`로 보낸다(동기화가 끝났을 때 등) */
  refreshState(): Promise<void>;
}

/** 쓰기 결과: 썼음 / 파일이 깨져 쓰지 않음 */
type WriteOutcome = "ok" | "configBroken";

/** 키를 바꾼 뒤 날짜·키 id 쓰기 결과. 깨짐이 아닌 쓰기 실패(잠금 등)는 configWrite */
type KeyConfigOutcome = WriteOutcome | "configWrite";

function samePrice(a: ModelPrice, b: ModelPrice): boolean {
  return a.input === b.input && a.output === b.output && a.cacheRead === b.cacheRead && a.cacheWrite === b.cacheWrite;
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

/** 빈 객체면 undefined(설정에서 키를 지운다) */
function orUndefined<T extends object>(value: T): T | undefined {
  return Object.keys(value).length > 0 ? value : undefined;
}

export function createManageHost(deps: ManageHostDeps): ManageHost {
  const { config } = deps;
  /** 마지막 연결 확인 결과. 키를 바꾸거나 지우면 지운다 */
  const checks = new Map<KeyKind, Pick<KeyStatus, "check" | "checkedAt">>();
  /** 키 종류별 세대. 키를 저장·삭제할 때 올려, 그 전에 시작한 연결 확인의 늦은 결과를 버린다 */
  const generations = new Map<KeyKind, number>();
  const generationOf = (kind: KeyKind): number => generations.get(kind) ?? 0;

  // 설정 쓰기는 앞의 것이 끝난 뒤 지금 값에 합쳐 쓴다(keys·prices·shortcuts는 객체째 바꾸므로).
  // 한계: 합치는 바탕은 쓰기 직전에 다시 읽은 값(`freshConfig`)이지만, 다시 읽기와 쓰기 사이에 다른 프로세스
  // (터미널 등)가 같은 키를 바꾸면 그 변경은 덮인다. `writeUserConfig`의 잠금은 patch 한 번만 감싸므로
  // 읽고-합치고-쓰기 전체를 잠그려면 config 계약(update 함수)을 바꿔야 한다.
  let chain: Promise<unknown> = Promise.resolve();
  function serial<T>(task: () => Promise<T>): Promise<T> {
    const run = chain.then(task);
    chain = run.catch(() => undefined);
    return run;
  }

  /** 쓰고 다시 읽는다. 파일이 깨졌으면 쓰지도 다시 읽지도 않는다. 그 밖의 실패는 던진다 */
  async function writeConfig(patch: Partial<UserConfig>): Promise<WriteOutcome> {
    try {
      await config.write(patch);
    } catch (error) {
      if (error instanceof ConfigBrokenError) return "configBroken";
      throw error;
    }
    await reload();
    return "ok";
  }

  /** 합치기 바탕으로 쓸 설정. 다시 읽기가 실패하면 들고 있던 값을 쓴다(경고는 쓰기 뒤 다시 읽기가 낸다) */
  async function freshConfig(): Promise<UserConfig> {
    try {
      await config.reload();
    } catch {
      // 들고 있던 값으로 합친다
    }
    return config.read();
  }

  async function reload(): Promise<void> {
    try {
      await config.reload();
    } catch (error) {
      deps.onWarning(`앱 설정을 다시 읽지 못했습니다: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** 상태 보내기 세대. 늦게 끝난 옛 호출이 더 나중에 시작한 호출의 상태를 덮지 않게 가장 최근 호출만 보낸다 */
  let stateGeneration = 0;

  async function refreshState(): Promise<void> {
    if (deps.isOpen?.() === false) return;
    const generation = ++stateGeneration;
    try {
      const state = await manageState();
      if (generation === stateGeneration) deps.onStateChanged(state);
    } catch (error) {
      deps.onWarning(`관리 창 상태를 읽지 못했습니다: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async function isRegistered(kind: KeyKind): Promise<boolean> {
    try {
      return (await deps.keychain.read(kind)) !== undefined;
    } catch {
      return false;
    }
  }

  async function keyStatus(kind: KeyKind): Promise<KeyStatus> {
    const changedOn = config.read().keys?.[kind]?.changedOn;
    const registered = await isRegistered(kind);
    return {
      registered,
      ...(changedOn === undefined ? {} : { changedOn }),
      // 키가 없으면 앞의 연결 결과는 뜻이 없다
      ...(registered ? checks.get(kind) : {}),
    };
  }

  function general(current: UserConfig): GeneralSettings {
    return {
      permissionMode: current.permissionMode ?? "default",
      showThinking: current.showThinking ?? true,
      theme: current.guiTheme ?? "system",
      uiLanguage: current.uiLanguage ?? "system",
      rulebookNames: current.rulebookNames ?? [...DEFAULT_RULEBOOK_NAMES],
      holidays: current.holidays ?? [],
    };
  }

  function priceRows(current: UserConfig): ManageState["prices"] {
    const overrides = current.prices ?? {};
    const added = Object.keys(overrides).filter((model) => !(model in DEFAULT_PRICE_TABLE));
    return [...Object.keys(DEFAULT_PRICE_TABLE), ...added].map((model) => {
      const defaultPrice = DEFAULT_PRICE_TABLE[model];
      const override = overrides[model];
      const price = override ?? defaultPrice;
      return {
        model,
        price: { ...price },
        isDefault: override === undefined,
        ...(defaultPrice === undefined ? {} : { defaultPrice: { ...defaultPrice } }),
      };
    });
  }

  async function importPending(): Promise<number> {
    try {
      return await deps.importPending();
    } catch (error) {
      deps.onWarning(`가져올 설정 수를 읽지 못했습니다: ${error instanceof Error ? error.message : String(error)}`);
      return 0;
    }
  }

  async function manageState(): Promise<ManageState> {
    const current = config.read();
    const [appState, api, admin, usage, pending] = await Promise.all([
      deps.appState.read(),
      keyStatus("api"),
      keyStatus("admin"),
      deps.usage.read(),
      importPending(),
    ]);
    const table = effectiveShortcuts(current.shortcuts);
    const apiKeyId = current.costSync?.apiKeyId;
    return {
      section: appState.manage?.section ?? DEFAULT_MANAGE_SECTION,
      keys: { api, admin, ...(apiKeyId === undefined ? {} : { apiKeyId }) },
      general: general(current),
      prices: priceRows(current),
      startingCredit: {
        usd: usage.startingCreditUsd,
        ...(usage.startedOn === undefined ? {} : { startedOn: usage.startedOn }),
      },
      sync: deps.costSync.status(),
      shortcuts: SHORTCUT_ACTIONS.map((spec) => ({
        action: spec.action,
        key: table[spec.action],
        defaultKey: spec.defaultKey,
        fixed: spec.fixed,
      })),
      importPending: pending,
    };
  }

  /** 화면을 적기만 한다. 화면은 이미 고른 화면을 보이고 그 뒤의 상태로 화면을 바꾸지 않으므로 상태를 다시 보내지 않는다 */
  async function setManageSection(section: ManageSection): Promise<void> {
    await deps.appState.update((state) => ({ ...state, manage: { ...state.manage, section } }));
  }

  /**
   * 키를 저장하거나 지운 뒤의 정리. API 키면 옛 동기화가 낡은 키 id를 다시 쓰지 않도록
   * 동기화를 먼저 멈추고 키 id를 지운다. 키 id를 지우지 못했으면 동기화를 다시 시작하지 않는다
   */
  async function afterKeyChanged(kind: KeyKind): Promise<KeyConfigOutcome> {
    if (kind === "api") deps.costSync.stop();
    generations.set(kind, generationOf(kind) + 1);
    checks.delete(kind);
    const current = await freshConfig();
    const changed = { changedOn: deps.today(), changedAt: deps.now().toISOString() };
    const patch: Partial<UserConfig> = { keys: { ...current.keys, [kind]: changed } };
    if (kind === "api") {
      const restSync = { ...current.costSync };
      delete restSync.apiKeyId;
      patch.costSync = orUndefined(restSync);
    }
    let outcome: KeyConfigOutcome = "ok";
    try {
      await config.write(patch);
    } catch (error) {
      if (error instanceof ConfigBrokenError) {
        outcome = "configBroken";
      } else {
        outcome = "configWrite";
        deps.onWarning(`키 변경 날짜를 저장하지 못했습니다: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    deps.keys.invalidate(kind);
    if (outcome === "ok") await reload();
    if (kind === "admin" || outcome === "ok") deps.costSync.keysChanged();
    // 옛 키 id를 지우지 못해 동기화를 멈춘 채 두었다. 동기화 칸에 쓰기 실패로 드러낸다
    else deps.costSync.fail("write");
    deps.onKeysChanged(kind);
    return outcome;
  }

  /** 연결을 확인해 기억한다. 확인하는 사이 키가 바뀌었으면(세대가 다르면) 결과를 버린다 */
  async function runCheck(kind: KeyKind, key: string, generation: number): Promise<void> {
    let check: KeyCheckResult;
    try {
      check = await deps.checkKey(kind, key);
    } catch {
      check = "failed";
    }
    if (generation !== generationOf(kind)) return;
    checks.set(kind, { check, checkedAt: deps.now().toISOString() });
  }

  function saveKey(kind: KeyKind, value: string): Promise<KeyStatus> {
    return serial(async () => {
      const key = normalizeKeyInput(value);
      if (key === undefined) return { ...(await keyStatus(kind)), error: "invalid" };
      try {
        await deps.keychain.write(kind, key);
      } catch (error) {
        return { ...(await keyStatus(kind)), error: error instanceof InvalidKeyInputError ? "invalid" : "keychain" };
      }
      const outcome = await afterKeyChanged(kind);
      await runCheck(kind, key, generationOf(kind));
      const status = await keyStatus(kind);
      await refreshState();
      return outcome === "ok" ? status : { ...status, error: outcome };
    });
  }

  function deleteKey(kind: KeyKind): Promise<KeyStatus> {
    return serial(async () => {
      try {
        await deps.keychain.delete(kind);
      } catch {
        return { ...(await keyStatus(kind)), error: "keychain" };
      }
      const outcome = await afterKeyChanged(kind);
      const status = await keyStatus(kind);
      await refreshState();
      return outcome === "ok" ? status : { ...status, error: outcome };
    });
  }

  async function checkKey(kind: KeyKind): Promise<KeyStatus> {
    // 키를 읽기 전의 세대: 읽은 뒤 저장·삭제가 끼어들면 이 확인은 옛 키의 것이다
    const generation = generationOf(kind);
    let key: string | undefined;
    try {
      key = await deps.keychain.read(kind);
    } catch {
      key = undefined;
    }
    if (key !== undefined) await runCheck(kind, key, generation);
    const status = await keyStatus(kind);
    await refreshState();
    return status;
  }

  /** 화면 설정 patch → 설정 파일 patch. 틀린 값이면 undefined */
  function generalPatch(patch: Partial<GeneralSettings>): Partial<UserConfig> | undefined {
    const next: Partial<UserConfig> = {};
    if (patch.permissionMode !== undefined) next.permissionMode = patch.permissionMode;
    if (patch.showThinking !== undefined) next.showThinking = patch.showThinking;
    if (patch.theme !== undefined) next.guiTheme = patch.theme;
    if (patch.uiLanguage !== undefined) next.uiLanguage = patch.uiLanguage;
    if (patch.rulebookNames !== undefined) {
      const names = [...new Set(patch.rulebookNames)];
      if (names.length === 0 || !names.every(isRulebookFileName)) return undefined;
      // 기본값이면 키를 지워 기본값이 바뀌면 따라가게 한다
      next.rulebookNames = sameList(names, DEFAULT_RULEBOOK_NAMES) ? undefined : names;
    }
    if (patch.holidays !== undefined) {
      if (!patch.holidays.every(isDateKey)) return undefined;
      const dates = [...new Set(patch.holidays)].sort();
      next.holidays = dates.length > 0 ? dates : undefined;
    }
    return next;
  }

  function setGeneral(patch: Partial<GeneralSettings>): Promise<SettingsResult> {
    return serial(async () => {
      const next = generalPatch(patch);
      if (next === undefined) return { ok: false, reason: "invalid" };
      if (Object.keys(next).length === 0) return { ok: true };
      // 쓰기 전 값과 patch로 비교한다(쓰기 뒤 다시 읽기가 실패해도 알림이 가게)
      const before = general(await freshConfig());
      if ((await writeConfig(next)) === "configBroken") return { ok: false, reason: "configBroken" };
      const shown =
        (patch.showThinking !== undefined && patch.showThinking !== before.showThinking) ||
        (patch.theme !== undefined && patch.theme !== before.theme) ||
        (patch.uiLanguage !== undefined && patch.uiLanguage !== before.uiLanguage);
      if (shown) deps.onSettingsChanged();
      await refreshState();
      return { ok: true };
    });
  }

  function setPrice(model: string, price: ModelPrice | null): Promise<SettingsResult> {
    return serial(async () => {
      const prices = { ...(await freshConfig()).prices };
      const defaultPrice = DEFAULT_PRICE_TABLE[model];
      if (price === null || (defaultPrice !== undefined && samePrice(price, defaultPrice))) delete prices[model];
      else prices[model] = { ...price };
      if ((await writeConfig({ prices: orUndefined(prices) })) === "configBroken") return { ok: false, reason: "configBroken" };
      await refreshState();
      return { ok: true };
    });
  }

  function resetPrices(): Promise<SettingsResult> {
    return serial(async () => {
      if ((await writeConfig({ prices: undefined })) === "configBroken") return { ok: false, reason: "configBroken" };
      await refreshState();
      return { ok: true };
    });
  }

  async function syncCost(): Promise<CostSyncStatus> {
    const status = await deps.costSync.syncNow();
    await refreshState();
    return status;
  }

  function setAppKeyId(id: string): Promise<void> {
    return serial(async () => {
      const outcome = await writeConfig({ costSync: { ...(await freshConfig()).costSync, apiKeyId: id } });
      if (outcome === "configBroken") throw new Error("설정 파일이 깨져 앱 키 ID를 저장하지 않았습니다");
      // 키 id가 정해졌으니 동기화를 처음부터 다시 한다
      deps.costSync.keysChanged();
      await refreshState();
    });
  }

  /** 바탕(base)에 바꾼 단축키를 합쳐 쓴다. 기본값과 같으면 설정에서 지운다 */
  async function writeShortcuts(
    base: UserConfig["shortcuts"],
    changes: Partial<Record<ShortcutAction, string>>,
  ): Promise<ShortcutResult> {
    const shortcuts = { ...base };
    for (const spec of SHORTCUT_ACTIONS) {
      const key = changes[spec.action];
      if (key === undefined) continue;
      if (key === spec.defaultKey) delete shortcuts[spec.action];
      else shortcuts[spec.action] = key;
    }
    if ((await writeConfig({ shortcuts: orUndefined(shortcuts) })) === "configBroken") {
      return { ok: false, reason: "configBroken" };
    }
    deps.onSettingsChanged();
    await refreshState();
    return { ok: true };
  }

  /** 바꿀 수 있는 동작에 줄 수 있는 키(수정키 순서를 맞춤). null이면 기본 키 */
  function resolveShortcut(action: ShortcutAction, key: string | null): { key: string } | ShortcutResult {
    const spec = SHORTCUT_ACTIONS.find((item) => item.action === action);
    if (spec === undefined || spec.fixed) return { reject: "invalid" };
    return validateAccelerator(key ?? spec.defaultKey);
  }

  function setShortcut(action: ShortcutAction, key: string | null): Promise<ShortcutResult> {
    return serial(async () => {
      const resolved = resolveShortcut(action, key);
      if (!("key" in resolved)) return resolved;
      const { shortcuts } = await freshConfig();
      const conflict = findConflict(effectiveShortcuts(shortcuts), action, resolved.key);
      if (conflict !== undefined) return { conflict };
      return writeShortcuts(shortcuts, { [action]: resolved.key });
    });
  }

  function forceShortcut(action: ShortcutAction, key: string | null): Promise<ShortcutResult> {
    return serial(async () => {
      if (key === null) return { reject: "invalid" };
      const resolved = resolveShortcut(action, key);
      if (!("key" in resolved)) return resolved;
      const { shortcuts } = await freshConfig();
      const conflict = findConflict(effectiveShortcuts(shortcuts), action, resolved.key);
      // 상대 동작은 단축키 없음(빈 글)으로 둔다(spec D18)
      const changes = conflict === undefined ? { [action]: resolved.key } : { [conflict]: "", [action]: resolved.key };
      return writeShortcuts(shortcuts, changes);
    });
  }

  function resetShortcuts(): Promise<SettingsResult> {
    return serial(async () => {
      if ((await writeConfig({ shortcuts: undefined })) === "configBroken") return { ok: false, reason: "configBroken" };
      deps.onSettingsChanged();
      await refreshState();
      return { ok: true };
    });
  }

  return {
    manageState,
    setManageSection,
    saveKey,
    deleteKey,
    checkKey,
    setGeneral,
    setPrice,
    resetPrices,
    syncCost,
    listAppKeys: () => deps.costSync.listAppKeys(),
    setAppKeyId,
    setShortcut,
    forceShortcut,
    resetShortcuts,
    refreshState,
  };
}
