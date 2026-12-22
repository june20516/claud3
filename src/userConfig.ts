import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { withFileLock } from "./harness/fileLock.js";
import { isRecord } from "./harness/guards.js";
import type { AppSettingsAccess } from "./harness/import/status.js";
import type { ModelPrice } from "./harness/pricing.js";
import { writeFileAtomic } from "./harness/store/jsonFile.js";
import { isDateKey } from "./persona/condition/dates.js";
import { parsePermissionMode, unknownPermissionModeMessage } from "./permissionModes.js";
import type { SelectablePermissionMode } from "./permissionModes.js";
import { configDir } from "./usageStore.js";

const CONFIG_FILE_NAME = "config.json";

/** GUI 화면 밝기. `system`은 운영체제 설정을 따른다. */
export type GuiTheme = "system" | "light" | "dark";

const GUI_THEMES: readonly GuiTheme[] = ["system", "light", "dark"];

export function isGuiTheme(value: unknown): value is GuiTheme {
  return GUI_THEMES.some((theme) => theme === value);
}

/** UI 언어. `system`은 운영체제 언어를 따른다. */
export type UiLanguage = "system" | "ko" | "en";

const UI_LANGUAGES: readonly UiLanguage[] = ["system", "ko", "en"];

export function isUiLanguage(value: unknown): value is UiLanguage {
  return UI_LANGUAGES.some((language) => language === value);
}

/** 가격표 한 칸의 상한 */
const PRICE_MAX = 1000;

/** 키를 마지막으로 바꾼 로컬 날짜(`YYYY-MM-DD`)와 시각(ISO). 키 값은 여기 두지 않는다. */
export interface KeyInfo {
  changedOn: string;
  /** 비용 동기화가 이 시각 앞을 옛 키의 시간으로 본다. 이 값이 없던 옛 파일에는 없다 */
  changedAt?: string;
}

/** claud3 전용 설정. Claude Code 설정(~/.claude)과 따로 둔다. */
export interface UserConfig {
  /** 시작 권한 모드. --permission-mode가 있으면 그쪽이 우선한다. */
  permissionMode?: SelectablePermissionMode;
  /** 개인 휴가 날짜(`YYYY-MM-DD`). 인격 컨디션이 휴일처럼 다룬다. */
  holidays?: string[];
  /** 디렉터리마다 읽을 룰북 파일 이름. 없으면 하네스 기본값(`AGENTS.md`, `CLAUDE.md`)을 쓴다. */
  rulebookNames?: string[];
  /** GUI에서 모델의 생각 요약을 혼잣말로 보일지. 읽는 쪽 기본값은 true(`config.showThinking ?? true`). */
  showThinking?: boolean;
  /** GUI 화면 밝기. 읽는 쪽 기본값은 `system`(`config.guiTheme ?? "system"`). */
  guiTheme?: GuiTheme;
  uiLanguage?: UiLanguage;
  /** 모델별로 고친 가격. 기본 가격표 위에 덮는다. */
  prices?: Record<string, ModelPrice>;
  /** 동작 id → 단축키. 빈 글은 단축키 없음. 모르는 id는 읽는 쪽이 거른다. */
  shortcuts?: Record<string, string>;
  keys?: { api?: KeyInfo; admin?: KeyInfo };
  /** 비용 확정 동기화에 쓸 API 키 id */
  costSync?: { apiKeyId?: string };
}

export interface UserConfigResult {
  config: UserConfig;
  /** 읽었지만 쓰지 못한 값에 대한 안내. 설정이 틀려도 실행은 계속한다. */
  warnings: string[];
  /** 파일이 JSON이 아니거나 객체가 아니어서 통째로 읽지 못했다(`config`는 빈 설정). 다시 읽는 쪽은 들고 있던 값을 둔다 */
  broken?: true;
}

function isErrorWithCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

/** `<설정 디렉터리>/config.json`을 읽는다. 파일이 없으면 빈 설정이다. */
export async function readUserConfig(dir: string = configDir()): Promise<UserConfigResult> {
  const filePath = join(dir, CONFIG_FILE_NAME);
  let raw: string;
  try {
    raw = await readFile(filePath, "utf8");
  } catch (error) {
    if (isErrorWithCode(error, "ENOENT")) {
      return { config: {}, warnings: [] };
    }
    throw error;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { config: {}, warnings: [`${filePath}: JSON 형식이 아닙니다`], broken: true };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { config: {}, warnings: [`${filePath}: JSON 객체가 아닙니다`], broken: true };
  }

  const record = parsed as Record<string, unknown>;
  const warnings: string[] = [];
  const config: UserConfig = {};

  const permissionMode = readPermissionMode(record.permissionMode, filePath, warnings);
  if (permissionMode !== undefined) {
    config.permissionMode = permissionMode;
  }
  const holidays = readHolidays(record.holidays, filePath, warnings);
  if (holidays !== undefined) {
    config.holidays = holidays;
  }
  const rulebookNames = readRulebookNames(record.rulebookNames, filePath, warnings);
  if (rulebookNames !== undefined) {
    config.rulebookNames = rulebookNames;
  }
  if (record.showThinking !== undefined) {
    if (typeof record.showThinking === "boolean") {
      config.showThinking = record.showThinking;
    } else {
      warnings.push(`${filePath}: showThinking 값을 무시했습니다: ${JSON.stringify(record.showThinking)}`);
    }
  }
  if (record.guiTheme !== undefined) {
    if (isGuiTheme(record.guiTheme)) {
      config.guiTheme = record.guiTheme;
    } else {
      warnings.push(`${filePath}: guiTheme 값을 무시했습니다: ${JSON.stringify(record.guiTheme)}`);
    }
  }
  if (record.uiLanguage !== undefined) {
    if (isUiLanguage(record.uiLanguage)) {
      config.uiLanguage = record.uiLanguage;
    } else {
      warnings.push(`${filePath}: uiLanguage 값을 무시했습니다: ${JSON.stringify(record.uiLanguage)}`);
    }
  }
  const prices = readEntries(record.prices, "prices", readPrice, filePath, warnings);
  if (prices !== undefined) {
    config.prices = prices;
  }
  const shortcuts = readEntries(record.shortcuts, "shortcuts", readText, filePath, warnings);
  if (shortcuts !== undefined) {
    config.shortcuts = shortcuts;
  }
  const keys = readKeys(record.keys, filePath, warnings);
  if (keys !== undefined) {
    config.keys = keys;
  }
  const costSync = readCostSync(record.costSync, filePath, warnings);
  if (costSync !== undefined) {
    config.costSync = costSync;
  }
  return { config, warnings };
}

function readPermissionMode(value: unknown, filePath: string, warnings: string[]): SelectablePermissionMode | undefined {
  if (value === undefined) {
    return undefined;
  }
  const mode = typeof value === "string" ? parsePermissionMode(value) : undefined;
  if (mode === undefined) {
    warnings.push(`${filePath}: ${unknownPermissionModeMessage(String(value))}`);
  }
  return mode;
}

/** 경고에 보일 값. 객체·배열은 `[object Object]` 대신 JSON으로 보인다. */
function displayValue(value: unknown): string {
  return typeof value === "object" && value !== null ? JSON.stringify(value) : String(value);
}

/** 날짜 형식이 아닌 값은 그 값만 경고하고 버린다. 중복은 한 번만, 남는 날짜가 없으면 undefined. */
function readHolidays(value: unknown, filePath: string, warnings: string[]): string[] | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    warnings.push(`${filePath}: holidays는 날짜 문자열 배열이어야 합니다`);
    return undefined;
  }
  const dates = new Set<string>();
  for (const item of value) {
    if (typeof item === "string" && isDateKey(item)) {
      dates.add(item);
    } else {
      warnings.push(`${filePath}: holidays의 날짜 형식이 아닙니다: ${displayValue(item)}`);
    }
  }
  return dates.size > 0 ? [...dates] : undefined;
}

/** 룰북 파일 이름: 경로 구분자가 없고 빈 글·`.`·`..`가 아닌 이름 */
export function isRulebookFileName(value: unknown): value is string {
  return typeof value === "string" && value !== "" && value !== "." && value !== ".." && !/[\\/]/.test(value);
}

/** 경로가 아닌 파일 이름만 받는다. 잘못된 값은 그 값만 경고하고 버린다. 배열이 아니면 undefined(기본값을 쓴다). */
function readRulebookNames(value: unknown, filePath: string, warnings: string[]): string[] | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    warnings.push(`${filePath}: rulebookNames는 파일 이름 문자열 배열이어야 합니다`);
    return undefined;
  }
  const names = new Set<string>();
  for (const item of value) {
    if (isRulebookFileName(item)) {
      names.add(item);
    } else {
      warnings.push(`${filePath}: rulebookNames의 파일 이름이 아닙니다: ${displayValue(item)}`);
    }
  }
  return [...names];
}

function readText(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function isPriceValue(value: unknown): value is number {
  return typeof value === "number" && value >= 0 && value <= PRICE_MAX;
}

/** 네 칸이 모두 맞아야 가격으로 읽는다 */
export function readPrice(value: unknown): ModelPrice | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const { input, output, cacheRead, cacheWrite } = value;
  if (!isPriceValue(input) || !isPriceValue(output) || !isPriceValue(cacheRead) || !isPriceValue(cacheWrite)) {
    return undefined;
  }
  return { input, output, cacheRead, cacheWrite };
}

/**
 * 이름별 값 객체를 읽는다. 읽지 못한 항목만 경고하고 버리며, 남는 항목이 없으면 undefined.
 * 경고에는 값을 싣지 않고 경로만 쓴다(keys처럼 키를 잘못 붙여 넣었을 수 있다).
 */
function readEntries<T>(
  value: unknown,
  key: string,
  read: (item: unknown) => T | undefined,
  filePath: string,
  warnings: string[],
): Record<string, T> | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!isRecord(value)) {
    warnings.push(`${filePath}: ${key} 값을 무시했습니다`);
    return undefined;
  }
  const entries: [string, T][] = [];
  for (const [name, item] of Object.entries(value)) {
    const parsed = read(item);
    if (parsed === undefined) {
      warnings.push(`${filePath}: ${key}.${name} 값을 무시했습니다`);
    } else {
      entries.push([name, parsed]);
    }
  }
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

// keys·costSync 경고에는 값을 싣지 않는다. API 키를 잘못 붙여 넣었을 수 있다.
function readKeys(value: unknown, filePath: string, warnings: string[]): UserConfig["keys"] {
  if (value === undefined) {
    return undefined;
  }
  if (!isRecord(value)) {
    warnings.push(`${filePath}: keys 값을 무시했습니다`);
    return undefined;
  }
  const keys: NonNullable<UserConfig["keys"]> = {};
  for (const kind of ["api", "admin"] as const) {
    const info = value[kind];
    if (info === undefined) {
      continue;
    }
    if (isRecord(info) && typeof info.changedOn === "string" && isDateKey(info.changedOn)) {
      const { changedAt } = info;
      const validAt = typeof changedAt === "string" && !Number.isNaN(Date.parse(changedAt));
      if (changedAt !== undefined && !validAt) warnings.push(`${filePath}: keys.${kind}.changedAt 값을 무시했습니다`);
      keys[kind] = validAt ? { changedOn: info.changedOn, changedAt } : { changedOn: info.changedOn };
    } else {
      warnings.push(`${filePath}: keys.${kind} 값을 무시했습니다`);
    }
  }
  return Object.keys(keys).length > 0 ? keys : undefined;
}

function readCostSync(value: unknown, filePath: string, warnings: string[]): UserConfig["costSync"] {
  if (value === undefined) {
    return undefined;
  }
  if (!isRecord(value)) {
    warnings.push(`${filePath}: costSync 값을 무시했습니다`);
    return undefined;
  }
  const { apiKeyId } = value;
  if (apiKeyId === undefined) {
    return undefined;
  }
  if (typeof apiKeyId !== "string" || apiKeyId === "") {
    warnings.push(`${filePath}: costSync.apiKeyId 값을 무시했습니다`);
    return undefined;
  }
  return { apiKeyId };
}

/** `config.json`이 깨졌거나 객체가 아니라 덮어쓰지 않았다 */
export class ConfigBrokenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigBrokenError";
  }
}

/**
 * `<설정 디렉터리>/config.json`의 키를 바꾼다. 다른 키는 그대로 두고, 값이 undefined인 키는 지운다.
 * 파일이 없으면 만들고, JSON이 깨졌거나 객체가 아니면 손으로 고칠 수 있게 덮어쓰지 않고 `ConfigBrokenError`를 던진다.
 */
export async function writeUserConfig(patch: Partial<UserConfig>, dir: string = configDir()): Promise<void> {
  const filePath = join(dir, CONFIG_FILE_NAME);
  await withFileLock(
    filePath,
    async () => {
      let current: Record<string, unknown> = {};
      try {
        const parsed: unknown = JSON.parse(await readFile(filePath, "utf8"));
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
          throw new ConfigBrokenError(`${filePath}이 JSON 객체가 아니라 저장하지 않았습니다`);
        }
        current = { ...(parsed as Record<string, unknown>) };
      } catch (error) {
        if (!isErrorWithCode(error, "ENOENT")) {
          throw error instanceof SyntaxError
            ? new ConfigBrokenError(`${filePath}이 깨져 있어 저장하지 않았습니다: ${error.message}`)
            : error;
        }
      }
      for (const [key, value] of Object.entries(patch)) {
        if (value === undefined) delete current[key];
        else current[key] = value;
      }
      await writeFileAtomic(filePath, `${JSON.stringify(current, null, 2)}\n`);
    },
    filePath,
  );
}

/** 가져오기가 쓰는 앱 설정의 기본 권한 모드 읽기·쓰기(하네스는 이 파일을 import하지 않아 조립하는 쪽이 넣는다) */
export function userConfigAppSettings(dir: string = configDir()): AppSettingsAccess {
  return {
    async readPermissionMode() {
      return (await readUserConfig(dir)).config.permissionMode;
    },
    async writePermissionMode(mode) {
      await writeUserConfig({ permissionMode: mode }, dir);
    },
  };
}

/** 시작 권한 모드: 실행 옵션 → 앱 설정 → default. Claude Code 설정은 읽지 않는다 */
export function resolvePermissionMode(
  cliMode: SelectablePermissionMode | undefined,
  config: UserConfig,
): SelectablePermissionMode {
  return cliMode ?? config.permissionMode ?? "default";
}
