/**
 * 가져오기 항목 상태 (spec 2 4절 "항목 상태"): `sources.json`의 기록과 소스·앱의 지금 지문으로 정한다.
 * 앱 지문은 가져올 때 쓴 모양 그대로 다시 내므로, 가져온 직후에는 소스 지문과 같아 `same`이 된다.
 */
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { SelectablePermissionMode } from "../../permissionModes.js";
import { isRecord } from "../guards.js";
import { isMissingFile } from "../store/jsonFile.js";
import type { HarnessStore } from "../store/store.js";
import {
  HOOK_EVENT_NAMES,
  parseRuleLists,
  type HookEventName,
  type HookMatcherGroup,
  type HooksFile,
  type McpFile,
  type PermissionsFile,
  type RuleLists,
  type SourceRecord,
  type SourcesFile,
} from "../store/types.js";
import { fingerprintDir, fingerprintJson } from "./fingerprint.js";
import type { DetectResult, ImportSource, SourceItem } from "./types.js";

export type ItemStatus = "new" | "sourceChanged" | "appChanged" | "bothChanged" | "sourceGone" | "same";

export interface ScannedItemStatus {
  item: SourceItem;
  status: ItemStatus;
  /** 다시 묻지 않기: 기록한 소스 지문이 지금과 같은 동안만 참 */
  ignored: boolean;
  /** 이 항목의 기록(있으면) */
  record?: SourceRecord;
}

export interface SourceScan {
  source: ImportSource;
  detect: DetectResult;
  items: ScannedItemStatus[];
  /** 기록은 있는데 소스 목록에 없는 항목(소스에서 사라짐) */
  gone: SourceRecord[];
  /** 어댑터가 던졌으면 그 이유. 이때 items·gone은 비어 있다(사라짐으로 보지 않는다) */
  error?: string;
}

/**
 * 앱 설정의 기본 권한 모드 읽기·쓰기. 하네스는 `src/userConfig.ts`(persona를 import함)를 import하지 않으므로
 * 조립하는 쪽이 넣어 준다.
 */
export interface AppSettingsAccess {
  readPermissionMode(): Promise<SelectablePermissionMode | undefined>;
  writePermissionMode(mode: SelectablePermissionMode): Promise<void>;
}

export interface ScanSourcesParams {
  sources: ImportSource[];
  store: HarnessStore;
  appSettings: AppSettingsAccess;
}

/** 가져온 적 없는 기록(다시 묻지 않기만 고른 항목)의 지문 */
export const NEVER_IMPORTED = "";
/** 사라진 항목을 "그대로 두기"로 고른 기록의 `ignored` 지문. 실제 소스 지문은 비지 않으므로 겹치지 않는다 */
export const KEPT_AFTER_GONE = "";

export function recordKey(sourceId: string, itemId: string): string {
  return `${sourceId}:${itemId}`;
}

/** 플러그인 하위 항목(스킬·MCP·훅) 기록. 소스 목록의 항목이 아니라 플러그인 기록을 따라간다 */
export function isPluginSubRecord(record: SourceRecord): boolean {
  return record.kind !== "plugin" && record.name.startsWith("plugin:");
}

/** 소스 항목 하나의 기록: 같은 출처·종류·이름(R57·R62: name은 소스 안에서 유일하고 안정됨) */
export function findRecord(
  file: SourcesFile,
  sourceId: string,
  kind: SourceItem["kind"],
  name: string,
): { key: string; record: SourceRecord } | undefined {
  for (const [key, record] of Object.entries(file.items)) {
    if (record.source === sourceId && record.kind === kind && record.name === name && !isPluginSubRecord(record)) {
      return { key, record };
    }
  }
  return undefined;
}

/** 훅 이름의 겹침 꼬리(`#<지문 6자>`, 내용까지 같으면 뒤에 `#n`)를 뗀 기본 이름 */
function hookBaseName(name: string): string {
  return name.replace(/#[0-9a-f]{6}(#\d+)?$/, "");
}

export interface RecordMatch {
  key: string;
  record: SourceRecord;
}

/**
 * 소스 항목들과 기록을 일대일로 맞춘다(R71). status와 apply가 함께 쓰는 유일한 맞추기다. 단계마다 항목 순서대로,
 * 이미 맞춘 기록은 다시 고르지 않는다:
 * ① 이름과 소스 지문이 모두 같은 기록
 * ② 훅만: 겹침 꼬리를 뗀 이름이 같고 소스 지문이 같은 기록(겹치던 그룹이 생기거나 빠져 소스 쪽 이름이 바뀐 경우, R68)
 * ③ 이름만 같은 기록(내용이 바뀐 경우)
 * 맞춘 기록의 이름은 바꾸지 않는다(끄기·앱 그룹 `name`이 그대로 맞게). 돌려주는 맵의 키는 항목 id
 */
export function matchRecords(file: SourcesFile, sourceId: string, items: readonly SourceItem[]): Map<string, RecordMatch> {
  const candidates = Object.entries(file.items).filter(
    ([, record]) => record.source === sourceId && !isPluginSubRecord(record),
  );
  const taken = new Set<string>();
  const result = new Map<string, RecordMatch>();
  const pass = (accepts: (item: SourceItem, record: SourceRecord) => boolean) => {
    for (const item of items) {
      if (item.kind === "session" || result.has(item.id)) continue;
      const found = candidates.find(([key, record]) => !taken.has(key) && record.kind === item.kind && accepts(item, record));
      if (!found) continue;
      const [key, record] = found;
      taken.add(key);
      result.set(item.id, { key, record });
    }
  };
  pass((item, record) => record.name === item.name && record.importedFingerprint === item.fingerprint);
  pass(
    (item, record) =>
      item.kind === "hook" &&
      hookBaseName(record.name) === hookBaseName(item.name) &&
      record.importedFingerprint === item.fingerprint,
  );
  pass((item, record) => record.name === item.name);
  return result;
}

/** 항목 하나의 기록: 지금 소스 목록 전체(`items`)와 함께 맞춰 일대일을 지킨다. 목록에 그 항목이 없으면 더해서 맞춘다 */
export function matchRecordOf(
  file: SourcesFile,
  sourceId: string,
  item: SourceItem,
  items: readonly SourceItem[],
): RecordMatch | undefined {
  const all = items.some((candidate) => candidate.id === item.id)
    ? items.map((candidate) => (candidate.id === item.id ? item : candidate))
    : [...items, item];
  return matchRecords(file, sourceId, all).get(item.id);
}

/** 소스별 마지막으로 가져온 룰북 원문(합치기 기준) */
export function rulebookImportPath(store: HarnessStore, sourceId: string): string {
  return join(store.paths.importsDir, `${sourceId}.md`);
}

/** 소스별 마지막으로 가져온 권한 규칙. 권한 파일은 여러 출처를 합친 것이라 가져온 몫을 따로 둔다 */
export function permissionImportPath(store: HarnessStore, sourceId: string): string {
  return join(store.paths.importsDir, `${sourceId}.permissions.json`);
}

export interface PermissionSnapshot {
  /** 소스가 준 규칙(앱 지문 기준) */
  lists: RuleLists;
  /** 이 소스의 가져오기가 실제로 새로 더한 규칙(R69). 정리할 때는 이것만 지운다 */
  added: RuleLists;
  defaultMode?: SelectablePermissionMode;
}

export async function readPermissionSnapshot(store: HarnessStore, sourceId: string): Promise<PermissionSnapshot | undefined> {
  let text: string;
  try {
    text = await readFile(permissionImportPath(store, sourceId), "utf8");
  } catch (error) {
    if (isMissingFile(error)) return undefined;
    throw error;
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(value) || !isRecord(value.lists)) return undefined;
  const lists = parseRuleLists(value.lists, "가져온 권한 규칙", []);
  const added = isRecord(value.added) ? parseRuleLists(value.added, "가져온 권한 규칙", []) : { allow: [], ask: [], deny: [] };
  const mode = value.defaultMode;
  const snapshot: PermissionSnapshot = { lists, added };
  if (mode === "default" || mode === "acceptEdits" || mode === "plan" || mode === "auto" || mode === "bypass") {
    snapshot.defaultMode = mode;
  }
  return snapshot;
}

/** 다른 소스들의 권한 파일에 있는 규칙(준 것·더한 것). 이 규칙은 정리할 때 지우지 않는다(R69) */
export async function otherSourcesRules(store: HarnessStore, sourceId: string): Promise<RuleLists> {
  const rules: RuleLists = { allow: [], ask: [], deny: [] };
  let names: string[];
  try {
    names = await readdir(store.paths.importsDir);
  } catch {
    return rules;
  }
  const suffix = ".permissions.json";
  for (const name of names) {
    if (!name.endsWith(suffix)) continue;
    const other = name.slice(0, -suffix.length);
    if (other === sourceId) continue;
    const snapshot = await readPermissionSnapshot(store, other);
    if (!snapshot) continue;
    for (const key of ["allow", "ask", "deny"] as const) rules[key].push(...snapshot.lists[key], ...snapshot.added[key]);
  }
  return rules;
}

/** 가져온 권한 규칙 중 앱에 남은 것과 앱 모드로 낸 지문. 그대로면 가져올 때의 소스 지문과 같다 */
export function permissionAppFingerprint(
  snapshot: PermissionSnapshot,
  app: RuleLists,
  mode: SelectablePermissionMode | undefined,
): string {
  const kept: RuleLists = {
    allow: snapshot.lists.allow.filter((rule) => app.allow.includes(rule)),
    ask: snapshot.lists.ask.filter((rule) => app.ask.includes(rule)),
    deny: snapshot.lists.deny.filter((rule) => app.deny.includes(rule)),
  };
  const defaultMode = snapshot.defaultMode === undefined ? null : (mode ?? null);
  return fingerprintJson({ lists: kept, defaultMode });
}

/** 훅 항목 이름(`<이벤트>/<matcher>/<명령 앞 40자>`, 겹치면 `#n`) → 이벤트 */
export function hookEventOf(name: string): HookEventName | undefined {
  const event = name.slice(0, name.indexOf("/"));
  return HOOK_EVENT_NAMES.find((candidate) => candidate === event);
}

/**
 * 기록 이름으로 앱 `hooks.json`에서 가져온 그룹을 찾는다. `name`이 그 이름인 그룹만 본다(R72):
 * `name` 없는 그룹은 사용자가 직접 쓴 것이라 가져오기 기록이 가리키지 않는다
 */
export function locateHookGroup(file: HooksFile, name: string): { event: HookEventName; index: number } | undefined {
  const event = hookEventOf(name);
  if (!event) return undefined;
  const index = (file.hooks[event] ?? []).findIndex((group) => group.name === name);
  return index < 0 ? undefined : { event, index };
}

/** 지문을 낼 그룹 모양: 기록 이름(`name`)은 소스 쪽에 없으므로 뺀다 */
export function withoutName(group: HookMatcherGroup): HookMatcherGroup {
  const { name: _name, ...rest } = group;
  return rest;
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/** 한 번 훑는 동안 앱 파일을 한 번씩만 읽는다 */
export function createAppReader(store: HarnessStore, appSettings: AppSettingsAccess) {
  let mcp: Promise<McpFile> | undefined;
  let hooks: Promise<HooksFile> | undefined;
  let permissions: Promise<PermissionsFile> | undefined;
  let mode: Promise<SelectablePermissionMode | undefined> | undefined;

  /** 기록이 가리키는 앱 항목의 지금 지문. 앱에 없으면 빈 글 */
  async function appFingerprint(record: SourceRecord): Promise<string> {
    switch (record.kind) {
      case "skill": {
        const dir = join(store.paths.skillsDir, record.name);
        return (await isDirectory(dir)) ? fingerprintDir(dir) : "";
      }
      case "mcp": {
        const server = (await (mcp ??= store.readMcp())).mcpServers[record.name];
        return server ? fingerprintJson(server) : "";
      }
      case "hook": {
        const file = await (hooks ??= store.readHooks());
        const found = locateHookGroup(file, record.name);
        const group = found ? file.hooks[found.event]?.[found.index] : undefined;
        return found && group ? fingerprintJson({ event: found.event, group: withoutName(group) }) : "";
      }
      case "permission": {
        const snapshot = await readPermissionSnapshot(store, record.source);
        if (!snapshot) return "";
        const app = await (permissions ??= store.readPermissions());
        return permissionAppFingerprint(snapshot, app, await (mode ??= appSettings.readPermissionMode()));
      }
      case "plugin":
        return (await isDirectory(join(store.paths.vendorDir, record.appFingerprint))) ? record.appFingerprint : "";
      case "rulebook":
        // 룰북은 여러 소스를 합친 파일이라 앱 지문으로 판정하지 않는다
        return record.appFingerprint;
    }
  }

  return { appFingerprint };
}

type AppReader = ReturnType<typeof createAppReader>;

async function statusOf(item: SourceItem, record: SourceRecord | undefined, reader: AppReader): Promise<ItemStatus> {
  if (!record || record.importedFingerprint === NEVER_IMPORTED) return "new";
  const sourceChanged = item.fingerprint !== record.importedFingerprint;
  // 룰북은 소스 원문(+참조 파일)과 마지막으로 가져온 것만 비교한다
  if (record.kind === "rulebook") return sourceChanged ? "sourceChanged" : "same";
  const appChanged = (await reader.appFingerprint(record)) !== record.importedFingerprint;
  if (sourceChanged && appChanged) return "bothChanged";
  if (sourceChanged) return "sourceChanged";
  if (appChanged) return "appChanged";
  return "same";
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function scanOne(source: ImportSource, file: SourcesFile, reader: AppReader): Promise<SourceScan> {
  let detect: DetectResult = { installed: false };
  let listed: SourceItem[];
  try {
    detect = await source.detect();
    listed = await source.listItems();
  } catch (error) {
    // 그 소스만 읽지 못함. 항목을 사라짐으로 보면 앱 항목을 지우라고 묻게 된다
    return { source, detect, items: [], gone: [], error: errorText(error) };
  }

  const items: ScannedItemStatus[] = [];
  const candidates = listed.filter((item) => item.kind !== "session");
  const found = matchRecords(file, source.id, candidates);
  const matched = new Set([...found.values()].map((match) => match.key));
  for (const item of candidates) {
    const record = found.get(item.id)?.record;
    const status = await statusOf(item, record, reader);
    const ignored = record?.ignored !== undefined && record.ignored.fingerprint === item.fingerprint;
    items.push(record ? { item, status, ignored, record } : { item, status, ignored });
  }

  const gone = Object.entries(file.items)
    .filter(
      ([key, record]) =>
        record.source === source.id &&
        !matched.has(key) &&
        !isPluginSubRecord(record) &&
        record.importedFingerprint !== NEVER_IMPORTED,
    )
    .map(([, record]) => record);
  return { source, detect, items, gone };
}

/** 소스마다 항목 상태를 정한다. 어댑터 예외는 그 소스만 `error`로 둔다 */
export async function scanSources({ sources, store, appSettings }: ScanSourcesParams): Promise<SourceScan[]> {
  const file = await store.readSources();
  const reader = createAppReader(store, appSettings);
  const scans: SourceScan[] = [];
  for (const source of sources) {
    try {
      scans.push(await scanOne(source, file, reader));
    } catch (error) {
      scans.push({ source, detect: { installed: false }, items: [], gone: [], error: errorText(error) });
    }
  }
  return scans;
}

const PENDING: readonly ItemStatus[] = ["new", "sourceChanged", "bothChanged"];

/** 물어볼 소스 항목: 가져올 수 있고 다시 묻지 않기가 아닌 new·sourceChanged·bothChanged */
export function isPendingItem(entry: ScannedItemStatus): boolean {
  return entry.item.importable && !entry.ignored && PENDING.includes(entry.status);
}

/** 물어볼 사라진 항목: "그대로 두기"를 고르지 않은 것 */
export function isPendingGone(record: SourceRecord): boolean {
  return record.ignored?.fingerprint !== KEPT_AFTER_GONE;
}

/** 물어볼 것: 가져올 수 있는 new·sourceChanged·bothChanged와 사라짐 중 다시 묻지 않기가 아닌 것 */
export function pendingCount(scans: SourceScan[]): number {
  let count = 0;
  for (const scan of scans) {
    count += scan.items.filter(isPendingItem).length;
    count += scan.gone.filter(isPendingGone).length;
  }
  return count;
}
