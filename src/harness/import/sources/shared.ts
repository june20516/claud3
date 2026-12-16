/** 가져오기 어댑터가 함께 쓰는 도우미: 파일 읽기 규칙, 룰북·스킬 항목 만들기, 항목 목록 기반 어댑터 조립 */
import { readFile, stat } from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";
import {
  findImportSpecs,
  importTarget,
  isInsideDir,
  MAX_IMPORT_DEPTH,
  readOptionalText,
  readTextOrWarn,
} from "../../config/rulebook.js";
import { discoverSkills } from "../../config/skills.js";
import { isRecord } from "../../guards.js";
import { fingerprintDir, fingerprintJson, fingerprintText } from "../fingerprint.js";
import type { DetectResult, ImportPayload, ImportSource, SourceItem } from "../types.js";

export const NOT_YET_IMPORTABLE_REASON = "아직 가져올 수 없음";

export interface OtherSourceOptions {
  homeDir: string;
  /** 설정 폴더를 환경 변수로 바꾸는 소스가 읽는다(`process.env`를 직접 읽지 않는다) */
  env: Record<string, string | undefined>;
  /** 항목을 만들되 일부를 버린 경우의 경고(`@` 참조 파일 읽기 오류). `listItems` 때만 낸다 */
  onWarning?: (message: string) => void;
}

/** 목록의 항목 하나와, 그 항목의 payload를 읽는 방법 */
export interface ScannedItem {
  item: SourceItem;
  read?: () => Promise<ImportPayload>;
}

export async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

export function errorReason(error: unknown): string {
  if (error instanceof Error && "code" in error && typeof error.code === "string") return error.code;
  return error instanceof Error ? error.message : String(error);
}

/** 환경 변수 값. 비어 있으면 없는 것으로 본다 */
export function envValue(env: OtherSourceOptions["env"], name: string): string | undefined {
  const value = env[name];
  return value === undefined || value === "" ? undefined : value;
}

/**
 * 설정 JSON 파일. 없으면 undefined, 그 밖(읽기 오류·깨진 JSON·객체 아님)은 이유를 담아 던진다.
 * 빈 값으로 보면 그 항목들이 "소스에서 사라짐"이 되기 때문이다(spec 2 8절: 그 소스만 "읽지 못함")
 */
export async function readSettingsFile(path: string): Promise<Record<string, unknown> | undefined> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw new Error(`${path}을 읽지 못했습니다: ${errorReason(error)}`);
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new Error(`${path}이 올바른 JSON이 아닙니다: ${errorReason(error)}`);
  }
  if (!isRecord(value)) throw new Error(`${path}이 JSON 객체가 아닙니다`);
  return value;
}

/** 주 파일·루트 룰북 글. 없으면(폴더 포함) undefined, 그 밖의 읽기 오류는 이유를 담아 던진다(R59) */
export async function readRootText(path: string): Promise<string | undefined> {
  try {
    return await readOptionalText(path);
  } catch (error) {
    throw new Error(`${path}을 읽지 못했습니다: ${errorReason(error)}`);
  }
}

// ---------- 룰북 ----------

export type RulebookFile = { relPath: string; text: string };

/** 룰북 파일 경로 표기: 설정 폴더 안이면 그 기준 상대 경로, 홈 안이면 `~/…`, 그 밖은 절대 경로 */
export function rulebookRelPath(file: string, configDir: string, homeDir: string): string {
  if (isInsideDir(file, configDir)) return relative(configDir, file).split("\\").join("/");
  if (isInsideDir(file, homeDir)) return `~/${relative(homeDir, file).split("\\").join("/")}`;
  return file;
}

/**
 * 룰북이 `@경로`로 부르는 파일을 구성 해석과 같은 규칙으로 모은다(spec 2 4절, R55):
 * 깊이 `MAX_IMPORT_DEPTH`까지 재귀, 코드 안은 빼고, 없는 파일은 건너뛴다. 이미 본 파일(순환)은 다시 넣지 않는다.
 */
async function collectRulebookFiles(
  text: string,
  baseDir: string,
  depth: number,
  context: { configDir: string; homeDir: string; seen: Set<string>; files: RulebookFile[]; warnings: string[] },
): Promise<void> {
  if (depth >= MAX_IMPORT_DEPTH) return;
  for (const spec of findImportSpecs(text)) {
    const file = importTarget(spec, baseDir, context.homeDir);
    if (context.seen.has(file)) continue;
    // 참조 파일의 읽기 오류는 경고하고 그 파일만 건너뛴다(R59)
    const content = await readTextOrWarn(file, (message) => context.warnings.push(message));
    if (content === undefined) continue;
    context.seen.add(file);
    context.files.push({ relPath: rulebookRelPath(file, context.configDir, context.homeDir), text: content });
    await collectRulebookFiles(content, dirname(file), depth + 1, context);
  }
}

/** 룰북 항목. 지문은 룰북과 참조 파일 전부(R55): 참조 파일만 바뀌어도 바뀜으로 잡는다 */
export function rulebookItem(name: string, text: string, files: RulebookFile[]): ScannedItem {
  const payload: ImportPayload = { kind: "rulebook", text, files };
  return {
    item: { id: "rulebook", kind: "rulebook", name, fingerprint: fingerprintJson({ text, files }), importable: true },
    read: async () => payload,
  };
}

export interface RulebookScanOptions {
  configDir: string;
  homeDir: string;
  /** 앞에서부터 처음 있는 파일을 룰북으로 쓴다 */
  names: readonly string[];
  /** 룰북 글의 `@경로` 참조를 따라가는 CLI만 true */
  followImports: boolean;
  /** true면 이름 순서대로 있는 파일을 모두 이어 하나의 룰북으로 쓴다(둘 이상 있을 때 각 파일을 `files`에) */
  joinAll?: boolean;
  /** 항목 이름. 지금 어떤 파일이 있는지와 무관하게 정해야 한다(가져오기 기록이 name으로 맞춤). 없으면 `names`를 ` + `로 이음 */
  displayName?: string;
  warnings: string[];
}

export async function scanRulebook(options: RulebookScanOptions): Promise<ScannedItem[]> {
  const { configDir, homeDir, warnings } = options;
  const found: { name: string; path: string; text: string }[] = [];
  for (const name of options.names) {
    const path = join(configDir, name);
    const text = await readRootText(path);
    if (text === undefined) continue;
    found.push({ name, path, text });
    if (!options.joinAll) break;
  }
  const first = found[0];
  if (!first) return [];
  const joined = found.length > 1;
  const files: RulebookFile[] = joined ? found.map(({ name, text }) => ({ relPath: name, text })) : [];
  if (options.followImports) {
    const seen = new Set(found.map((file) => file.path));
    for (const file of found) {
      await collectRulebookFiles(file.text, configDir, 0, { configDir, homeDir, seen, files, warnings });
    }
  }
  const text = joined ? found.map((file) => file.text).join("\n\n") : first.text;
  return [rulebookItem(options.displayName ?? options.names.join(" + "), text, files)];
}

// ---------- 스킬 ----------

export async function scanSkills(skillsDir: string, origin: string): Promise<ScannedItem[]> {
  const skills = await discoverSkills([{ dir: skillsDir, origin }]);
  const scanned: ScannedItem[] = [];
  for (const skill of skills) {
    const payload: ImportPayload = { kind: "skill", name: skill.name, dir: skill.dir };
    scanned.push({
      item: {
        id: `skill:${basename(skill.dir)}`,
        kind: "skill",
        name: skill.name,
        fingerprint: await fingerprintDir(skill.dir),
        importable: true,
      },
      read: async () => payload,
    });
  }
  return scanned;
}

// ---------- 가져올 수 없는 설정 파일 ----------

/** MCP·훅·권한이 들어 있는 설정 파일 하나를 "아직 가져올 수 없음" 항목으로. 지문은 `fingerprintSource`(글이면 글, 그 밖은 정렬한 JSON) */
export function unsupportedConfigItem(fileName: string, fingerprintSource: string | Record<string, unknown>): ScannedItem {
  const fingerprint =
    typeof fingerprintSource === "string" ? fingerprintText(fingerprintSource) : fingerprintJson(fingerprintSource);
  return {
    item: {
      id: `unsupported:${fileName}`,
      kind: "mcp",
      name: fileName,
      fingerprint,
      importable: false,
      reason: NOT_YET_IMPORTABLE_REASON,
    },
  };
}

/** 있는 설정 파일마다 글 전체로 지문을 낸 항목 하나(R61). 없는 파일은 건너뛴다 */
export async function scanUnsupportedFiles(configDir: string, fileNames: readonly string[]): Promise<ScannedItem[]> {
  const scanned: ScannedItem[] = [];
  for (const fileName of fileNames) {
    const text = await readRootText(join(configDir, fileName));
    if (text !== undefined) scanned.push(unsupportedConfigItem(fileName, text));
  }
  return scanned;
}

// ---------- 어댑터 조립 ----------

export interface ScannedSourceSpec {
  id: string;
  label: string;
  configDir: string;
  /** 설치돼 있을 때 `detect`에 덧붙일 안내 */
  note?: string;
  onWarning?: (message: string) => void;
  /** 설정 폴더가 있을 때만 부른다. 경고는 `warnings`에 모은다 */
  scan(warnings: string[]): Promise<ScannedItem[]>;
}

export function createScannedSource(spec: ScannedSourceSpec): ImportSource {
  async function scanAll(warnings: string[]): Promise<ScannedItem[]> {
    return (await isDirectory(spec.configDir)) ? spec.scan(warnings) : [];
  }
  return {
    id: spec.id,
    label: spec.label,

    async detect(): Promise<DetectResult> {
      if (!(await isDirectory(spec.configDir))) return { installed: false };
      return spec.note === undefined
        ? { installed: true, configDir: spec.configDir }
        : { installed: true, configDir: spec.configDir, note: spec.note };
    },

    async listItems(): Promise<SourceItem[]> {
      const warnings: string[] = [];
      const items = (await scanAll(warnings)).map((scanned) => scanned.item);
      for (const warning of warnings) spec.onWarning?.(warning);
      return items;
    },

    async readItem(itemId: string): Promise<ImportPayload> {
      const scanned = (await scanAll([])).find((candidate) => candidate.item.id === itemId);
      if (!scanned) throw new Error(`${spec.label}에 "${itemId}" 항목이 없습니다`);
      if (!scanned.read) throw new Error(`"${itemId}" 항목은 가져올 수 없습니다: ${scanned.item.reason ?? ""}`);
      return scanned.read();
    },
  };
}
