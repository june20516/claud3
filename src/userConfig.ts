import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { withFileLock } from "./harness/fileLock.js";
import type { AppSettingsAccess } from "./harness/import/status.js";
import { writeFileAtomic } from "./harness/store/jsonFile.js";
import { isDateKey } from "./persona/condition/dates.js";
import { parsePermissionMode, unknownPermissionModeMessage } from "./permissionModes.js";
import type { SelectablePermissionMode } from "./permissionModes.js";
import { configDir } from "./usageStore.js";

const CONFIG_FILE_NAME = "config.json";

/** GUI 화면 밝기. `system`은 운영체제 설정을 따른다. */
export type GuiTheme = "system" | "light" | "dark";

const GUI_THEMES: readonly GuiTheme[] = ["system", "light", "dark"];

function isGuiTheme(value: unknown): value is GuiTheme {
  return GUI_THEMES.some((theme) => theme === value);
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
}

export interface UserConfigResult {
  config: UserConfig;
  /** 읽었지만 쓰지 못한 값에 대한 안내. 설정이 틀려도 실행은 계속한다. */
  warnings: string[];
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
    return { config: {}, warnings: [`${filePath}: JSON 형식이 아닙니다`] };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { config: {}, warnings: [`${filePath}: JSON 객체가 아닙니다`] };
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

/** 경로 구분자가 없고 `.`·`..`가 아닌 이름 */
function isPlainFileName(value: unknown): value is string {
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
    if (isPlainFileName(item)) {
      names.add(item);
    } else {
      warnings.push(`${filePath}: rulebookNames의 파일 이름이 아닙니다: ${displayValue(item)}`);
    }
  }
  return [...names];
}

/**
 * `<설정 디렉터리>/config.json`의 키를 바꾼다. 다른 키는 그대로 두고, 값이 undefined인 키는 지운다.
 * 파일이 없으면 만들고, JSON이 깨졌거나 객체가 아니면 손으로 고칠 수 있게 덮어쓰지 않고 던진다.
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
          throw new Error(`${filePath}이 JSON 객체가 아니라 저장하지 않았습니다`);
        }
        current = { ...(parsed as Record<string, unknown>) };
      } catch (error) {
        if (!isErrorWithCode(error, "ENOENT")) {
          throw error instanceof SyntaxError ? new Error(`${filePath}이 깨져 있어 저장하지 않았습니다: ${error.message}`) : error;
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
