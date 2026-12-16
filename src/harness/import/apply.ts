/**
 * 가져오기 적용 (spec 2 4절): 사용자가 고른 대로 하네스 저장소에 쓰고 `sources.json` 기록을 갱신한다.
 * 앱 쪽에 쓰는 모양은 구성 해석(`src/harness/config/resolve.ts`)이 읽는 모양 그대로다.
 */
import { randomBytes } from "node:crypto";
import { copyFile, mkdir, readdir, readFile, realpath, rename, rm, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, normalize, relative, sep } from "node:path";
import { importTarget, isInsideDir, mapImportSpecs } from "../config/rulebook.js";
import { hookGroupNames, hookItemNames, pluginItemRecordName } from "../config/resolve.js";
import { discoverSkills } from "../config/skills.js";
import type { McpServerSpec } from "../runner.js";
import { isMissingFile, writeFileAtomic } from "../store/jsonFile.js";
import type { HarnessStore } from "../store/store.js";
import {
  HOOK_EVENT_NAMES,
  type HookCommandSpec,
  type HookMatcherGroup,
  type HooksFile,
  type ItemKind,
  type RuleLists,
  type SourceRecord,
  type SourcesFile,
} from "../store/types.js";
import { fingerprintDir, fingerprintJson } from "./fingerprint.js";
import {
  findRecord,
  isPluginSubRecord,
  KEPT_AFTER_GONE,
  locateHookGroup,
  matchRecordOf,
  NEVER_IMPORTED,
  otherSourcesRules,
  withoutName,
  permissionImportPath,
  readPermissionSnapshot,
  recordKey,
  rulebookImportPath,
  type AppSettingsAccess,
  type RecordMatch,
} from "./status.js";
import type { ImportPayload, ImportSource, SourceItem } from "./types.js";

export type ApplyChoice = "import" | "skip" | "ignore" | "keepMine" | "takeSource" | "removeApp" | "keepApp";

/** `skipped`는 룰북 합치기를 사용자가 그만둬 아무것도 쓰지 않은 경우 */
export type ApplyResult = { ok: true; skipped?: true } | { ok: false; reason: string };

/**
 * 비어 있지 않은 앱 룰북에 새 소스 룰북을 합친 결과를 돌려준다(질문 창: `mergeRulebook` → 선택 → `applyMergeChoices`).
 * undefined면 그만둔 것이라 아무것도 쓰지 않는다. 글의 `@경로`는 이미 `rules/<소스>/`로 바꾼 것이다.
 */
export type RulebookMerger = (input: { current: string; incoming: string; previous: string | undefined }) => Promise<
  string | undefined
>;

export interface ApplyItemParams {
  store: HarnessStore;
  source: ImportSource;
  /** 소스 항목, 또는 사라진 항목의 기록(`removeApp`·`keepApp`) */
  item: SourceItem | SourceRecord;
  choice: ApplyChoice;
  /** 룰북을 합칠 때만 쓴다 */
  merge?: RulebookMerger;
  /** 룰북 `@~/경로`의 홈 */
  homeDir: string;
  appSettings: AppSettingsAccess;
  /**
   * 지금 소스 목록(scan 결과). 기록을 일대일로 맞출 때 쓴다(R71). 없으면 `source.listItems()`를 읽고,
   * 그것도 실패하면 이 항목만으로 맞춘다
   */
  items?: SourceItem[];
}

class ApplyError extends Error {}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 경로 구분자가 없고 `.`·`..`가 아닌 이름(폴더 이름으로 쓴다) */
function assertPlainName(value: string, label: string): void {
  if (value === "" || value === "." || value === ".." || /[\\/]/.test(value)) {
    throw new ApplyError(`${label} 이름 "${value}"은 폴더 이름으로 쓸 수 없습니다`);
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

function tempPath(store: HarnessStore): string {
  return join(store.paths.root, `.tmp-import-${randomBytes(4).toString("hex")}`);
}

// ---------- 폴더 복사 ----------

/**
 * 링크를 따라가며 폴더를 복사한다. 지문(`fingerprintDir`)과 같은 규칙이라(깨진 링크 건너뜀, 순환 폴더는 한 번)
 * 복사본의 지문이 원본과 같다. 파일 권한(실행 비트)은 `copyFile`이 유지한다.
 */
async function copyTree(from: string, to: string, seen = new Set<string>()): Promise<void> {
  const real = await realpath(from);
  if (seen.has(real)) return;
  seen.add(real);
  await mkdir(to, { recursive: true });
  for (const name of await readdir(from)) {
    const path = join(from, name);
    let info;
    try {
      info = await stat(path);
    } catch {
      continue; // 깨진 링크
    }
    if (info.isDirectory()) await copyTree(path, join(to, name), seen);
    else if (info.isFile()) await copyFile(path, join(to, name));
  }
}

/**
 * 임시 폴더에 다 만든 뒤 target 자리로 옮긴다. 옛 폴더는 옆 이름으로 비켜 두었다가 새 폴더가 자리 잡은 뒤 지운다.
 * 중간에 실패하면 임시 폴더를 지우고 옛 폴더를 되돌린 뒤 던진다
 */
async function replaceDir(store: HarnessStore, target: string, build: (dir: string) => Promise<void>): Promise<void> {
  const temp = tempPath(store);
  const aside = `${temp}-old`;
  let moved = false;
  try {
    await build(temp);
    await mkdir(dirname(target), { recursive: true });
    if (await exists(target)) {
      await rename(target, aside);
      moved = true;
    }
    await rename(temp, target);
  } catch (error) {
    await rm(temp, { recursive: true, force: true }).catch(() => undefined);
    if (moved) await rename(aside, target).catch(() => undefined);
    throw error;
  }
  if (moved) await rm(aside, { recursive: true, force: true }).catch(() => undefined);
}

// ---------- 기록 ----------

interface RecordFields {
  sourcePath: string;
  importedFingerprint: string;
  appFingerprint: string;
}

/** 이 항목의 기록을 새로 쓴다(끄기 표시는 그대로, 다시 묻지 않기는 푼다). `extra`는 같은 잠금 안에서 더 바꾼다 */
async function saveRecord(
  context: WriteContext,
  fields: RecordFields,
  extra?: (file: SourcesFile) => void,
): Promise<void> {
  const { store, source, item } = context;
  await store.updateSources((file) => {
    const found = context.matchIn(file);
    // 훅 꼬리가 바뀐 같은 항목이면 기록 이름을 그대로 둔다(R68)
    const record: SourceRecord = { kind: item.kind, name: found?.record.name ?? item.name, source: source.id, ...fields };
    if (found?.record.disabled !== undefined) record.disabled = found.record.disabled;
    file.items[found?.key ?? recordKey(source.id, item.id)] = record;
    extra?.(file);
    return file;
  });
}

/** 같은 종류·이름을 다른 소스에서 가져와 앱 쪽 자리가 겹치는지 */
function otherOwner(file: SourcesFile, sourceId: string, kind: ItemKind, name: string): SourceRecord | undefined {
  return Object.values(file.items).find(
    (record) =>
      record.source !== sourceId &&
      record.kind === kind &&
      record.name === name &&
      record.importedFingerprint !== NEVER_IMPORTED &&
      !isPluginSubRecord(record),
  );
}

function isImported(record: SourceRecord | undefined): record is SourceRecord {
  return record !== undefined && record.importedFingerprint !== NEVER_IMPORTED;
}

// ---------- 종류별 쓰기 ----------

interface WriteContext {
  store: HarnessStore;
  source: ImportSource;
  item: SourceItem & { kind: ItemKind };
  /** 이 항목의 지금 기록 */
  existing: SourceRecord | undefined;
  sources: SourcesFile;
  /** 소스 설정 폴더(기록의 sourcePath) */
  configDir: string | undefined;
  homeDir: string;
  merge: RulebookMerger | undefined;
  appSettings: AppSettingsAccess;
  /** 이 항목의 기록을 맞춘다(지금 소스 목록 전체와 일대일, `matchRecordOf`) */
  matchIn: (file: SourcesFile) => RecordMatch | undefined;
}

function assertNoOtherOwner(context: WriteContext, label: string): void {
  const owner = otherOwner(context.sources, context.source.id, context.item.kind, context.item.name);
  if (owner) throw new ApplyError(`같은 이름의 ${label}을 이미 "${owner.source}"에서 가져왔습니다`);
}

async function writeSkill(context: WriteContext, payload: Extract<ImportPayload, { kind: "skill" }>): Promise<ApplyResult> {
  const { store } = context;
  assertPlainName(payload.name, "스킬");
  assertNoOtherOwner(context, "스킬");
  const target = join(store.paths.skillsDir, payload.name);
  const sourceFingerprint = await fingerprintDir(payload.dir);
  const adopt = !isImported(context.existing) && (await exists(target));
  if (adopt) {
    // 기록 없이 앱에 있는 스킬은 내용이 같을 때만 기록으로 받는다(직접 만든 스킬을 덮어쓰지 않는다)
    if ((await fingerprintDir(target)) !== sourceFingerprint) {
      throw new ApplyError(`앱에 같은 이름의 스킬 "${payload.name}"이 이미 있습니다`);
    }
  } else {
    await replaceDir(store, target, (dir) => copyTree(payload.dir, dir));
  }
  await saveRecord(context, {
    sourcePath: payload.dir,
    importedFingerprint: sourceFingerprint,
    appFingerprint: await fingerprintDir(target),
  });
  return { ok: true };
}

async function writeMcp(context: WriteContext, payload: Extract<ImportPayload, { kind: "mcp" }>): Promise<ApplyResult> {
  assertNoOtherOwner(context, "MCP 서버");
  const fingerprint = fingerprintJson(payload.server);
  const imported = isImported(context.existing);
  await context.store.updateMcp((file) => {
    const current = file.mcpServers[payload.name];
    if (!imported && current && fingerprintJson(current) !== fingerprint) {
      throw new ApplyError(`앱에 같은 이름의 MCP 서버 "${payload.name}"이 이미 있습니다`);
    }
    file.mcpServers[payload.name] = payload.server;
    return file;
  });
  await saveRecord(context, {
    sourcePath: context.configDir ?? "",
    importedFingerprint: fingerprint,
    appFingerprint: fingerprint,
  });
  return { ok: true };
}

async function writeHook(context: WriteContext, payload: Extract<ImportPayload, { kind: "hook" }>): Promise<ApplyResult> {
  const { event } = payload;
  const group = withoutName(payload.group);
  const fingerprint = fingerprintJson({ event, group });
  // 앱 그룹에 기록 이름을 남겨 위치와 무관하게 가리킨다(R68)
  const existing = context.existing;
  const recordName = existing?.name ?? context.item.name;
  const named: HookMatcherGroup = { ...group, name: recordName };
  await context.store.updateHooks((file) => {
    const groups = [...(file.hooks[event] ?? [])];
    // 바꾸는 것은 가져온 기록이 가리키는 그룹, 또는 그 기록 이름을 name으로 가진 그룹뿐이다.
    // name 없는 사용자 그룹은 기본 이름이 같아도 건드리지 않는다
    const at = isImported(existing) ? locateHookGroup(file, existing.name) : undefined;
    const sameName = groups.findIndex((candidate) => candidate.name === recordName);
    if (at && at.event === event) groups[at.index] = named;
    else if (sameName >= 0) groups[sameName] = named;
    else groups.push(named);
    file.hooks[event] = groups;
    return file;
  });
  await saveRecord(context, {
    sourcePath: context.configDir ?? "",
    importedFingerprint: fingerprint,
    appFingerprint: fingerprint,
  });
  return { ok: true };
}

const RULE_KEYS = ["allow", "ask", "deny"] as const;

function emptyRules(): RuleLists {
  return { allow: [], ask: [], deny: [] };
}

/**
 * 지난번에 이 소스가 더했는데 이번 소스에 없는 규칙은 빼고(다른 소스 파일에 있으면 둠), 새 규칙은 중복 없이 더한다.
 * 이미 앱에 있던 규칙은 이 소스가 더한 것으로 치지 않는다(R69). 돌려주는 `added`가 다음 정리의 기준이다
 */
function mergeRules(
  app: RuleLists,
  previousAdded: RuleLists,
  incoming: RuleLists,
  others: RuleLists,
): { lists: RuleLists; added: RuleLists; handedOver: RuleLists } {
  const lists = emptyRules();
  const added = emptyRules();
  const handedOver = emptyRules();
  for (const key of RULE_KEYS) {
    // 이 소스가 더했지만 이제 주지 않는 규칙 중 다른 소스가 주는 것은 지우지 않고 그 소스에 넘긴다
    handedOver[key] = previousAdded[key].filter((rule) => !incoming[key].includes(rule) && others[key].includes(rule));
    const dropped = previousAdded[key].filter((rule) => !incoming[key].includes(rule) && !others[key].includes(rule));
    const kept = app[key].filter((rule) => !dropped.includes(rule));
    const stillAdded = previousAdded[key].filter((rule) => incoming[key].includes(rule) && kept.includes(rule));
    const fresh: string[] = [];
    for (const rule of incoming[key]) {
      if (kept.includes(rule)) continue;
      kept.push(rule);
      fresh.push(rule);
    }
    lists[key] = kept;
    added[key] = [...stillAdded, ...fresh];
  }
  return { lists, added, handedOver };
}

/** 넘길 규칙을 그 규칙을 주는 다른 소스의 권한 파일 `added`에 더한다(그 소스를 지울 때 함께 지워지게) */
async function handOverRules(store: HarnessStore, sourceId: string, rules: RuleLists): Promise<void> {
  if (RULE_KEYS.every((key) => rules[key].length === 0)) return;
  const suffix = ".permissions.json";
  const names = await readdir(store.paths.importsDir).catch(() => []);
  const pending = { allow: [...rules.allow], ask: [...rules.ask], deny: [...rules.deny] };
  for (const name of names) {
    if (!name.endsWith(suffix) || name === `${sourceId}${suffix}`) continue;
    const other = name.slice(0, -suffix.length);
    const snapshot = await readPermissionSnapshot(store, other);
    if (!snapshot) continue;
    let changed = false;
    for (const key of RULE_KEYS) {
      const mine = pending[key].filter((rule) => snapshot.lists[key].includes(rule));
      if (mine.length === 0) continue;
      snapshot.added[key] = [...snapshot.added[key], ...mine.filter((rule) => !snapshot.added[key].includes(rule))];
      pending[key] = pending[key].filter((rule) => !mine.includes(rule));
      changed = true;
    }
    if (changed) await writeFileAtomic(permissionImportPath(store, other), `${JSON.stringify(snapshot, null, 2)}\n`);
  }
}

/** 이 소스가 더한 규칙 중 다른 소스 파일에 없는 것만 지운다(R69) */
function removeRules(app: RuleLists, added: RuleLists, others: RuleLists): RuleLists {
  const lists = emptyRules();
  for (const key of RULE_KEYS) {
    lists[key] = app[key].filter((rule) => !added[key].includes(rule) || others[key].includes(rule));
  }
  return lists;
}

async function writePermission(
  context: WriteContext,
  payload: Extract<ImportPayload, { kind: "permission" }>,
): Promise<ApplyResult> {
  const { store, source } = context;
  const previous = await readPermissionSnapshot(store, source.id);
  const others = await otherSourcesRules(store, source.id);
  let added = emptyRules();
  let handedOver = emptyRules();
  await store.updatePermissions((file) => {
    const merged = mergeRules(file, previous?.added ?? emptyRules(), payload.lists, others);
    added = merged.added;
    handedOver = merged.handedOver;
    return { ...file, ...merged.lists };
  });
  await handOverRules(store, source.id, handedOver);
  const snapshot = payload.defaultMode
    ? { lists: payload.lists, added, defaultMode: payload.defaultMode }
    : { lists: payload.lists, added };
  await writeFileAtomic(permissionImportPath(store, source.id), `${JSON.stringify(snapshot, null, 2)}\n`);
  if (payload.defaultMode) await context.appSettings.writePermissionMode(payload.defaultMode);
  const fingerprint = fingerprintJson({ lists: payload.lists, defaultMode: payload.defaultMode ?? null });
  await saveRecord(context, {
    sourcePath: context.configDir ?? "",
    importedFingerprint: fingerprint,
    appFingerprint: fingerprint,
  });
  return { ok: true };
}

// ---------- 플러그인 ----------

const PLUGIN_ROOT_VAR = "${CLAUDE_PLUGIN_ROOT}";
const PLUGIN_DATA_VAR = "${CLAUDE_PLUGIN_DATA}";

export interface PluginVars {
  /** 복사본 경로(`vendor/<이름>@<버전>`) */
  root: string;
  /** 데이터 폴더(`plugin-data/<이름>`) */
  data: string;
}

/** 셸을 거치지 않는 값(MCP 설정, 훅 args): 글자 그대로 바꾼다 */
function substitutePlain(value: string, vars: PluginVars): string {
  return value.split(PLUGIN_ROOT_VAR).join(vars.root).split(PLUGIN_DATA_VAR).join(vars.data);
}

/**
 * 셸 명령의 `${CLAUDE_PLUGIN_ROOT}`·`${CLAUDE_PLUGIN_DATA}`를 경로로 바꾼다(Review Focus 1).
 * 따옴표 밖이면 경로를 작은따옴표로 감싸 공백이 든 경로도 한 낱말이 되게 하고,
 * 큰따옴표 안이면 `\ " $ \``를 이스케이프하고, 작은따옴표 안이면 `'`만 `'\''`로 바꿔 넣는다.
 */
export function quotePluginVarsInCommand(command: string, vars: PluginVars): string {
  const replacements: [string, string][] = [
    [PLUGIN_ROOT_VAR, vars.root],
    [PLUGIN_DATA_VAR, vars.data],
  ];
  let quote: "'" | '"' | undefined;
  let result = "";
  let index = 0;
  while (index < command.length) {
    const found = replacements.find(([name]) => command.startsWith(name, index));
    if (found) {
      const [name, path] = found;
      if (quote === undefined) result += `'${path.split("'").join("'\\''")}'`;
      else if (quote === "'") result += path.split("'").join("'\\''");
      else result += path.replace(/[\\"$`]/g, (char) => `\\${char}`);
      index += name.length;
      continue;
    }
    const char = command[index] ?? "";
    if (char === "\\" && quote !== "'") {
      // 이스케이프한 글자는 따옴표 상태를 바꾸지 않는다
      result += command.slice(index, index + 2);
      index += 2;
      continue;
    }
    if (quote === undefined && (char === "'" || char === '"')) quote = char;
    else if (quote === char) quote = undefined;
    result += char;
    index += 1;
  }
  return result;
}

/**
 * 변수를 바꾸고, 그룹마다 바꾸기 전 명령으로 지은 이름(`hookItemNames`)을 `name`으로 남긴다.
 * 복사본 경로가 이름에 들어가지 않아 새 버전에서도 이름이 같다(끄기가 이어진다)
 */
function substituteHooks(file: HooksFile, vars: PluginVars): HooksFile {
  const hooks: HooksFile["hooks"] = {};
  for (const event of HOOK_EVENT_NAMES) {
    const groups = file.hooks[event]?.map(withoutName);
    if (!groups) continue;
    const names = hookItemNames(event, groups);
    hooks[event] = groups.map((group, index) => {
      const next: HookMatcherGroup = {
        hooks: group.hooks.map((hook): HookCommandSpec => {
          const command: HookCommandSpec = { ...hook, command: quotePluginVarsInCommand(hook.command, vars) };
          if (hook.args) command.args = hook.args.map((arg) => substitutePlain(arg, vars));
          return command;
        }),
      };
      if (group.matcher !== undefined) next.matcher = group.matcher;
      next.name = names[index] ?? "";
      return next;
    });
  }
  return { hooks };
}

function substituteRecord(values: Record<string, string>, vars: PluginVars): Record<string, string> {
  return Object.fromEntries(Object.entries(values).map(([key, value]) => [key, substitutePlain(value, vars)]));
}

function substituteMcp(servers: Record<string, McpServerSpec>, vars: PluginVars): Record<string, McpServerSpec> {
  const result: Record<string, McpServerSpec> = {};
  for (const [name, server] of Object.entries(servers)) {
    if (server.type === "sse" || server.type === "http") {
      result[name] = server.headers
        ? { type: server.type, url: substitutePlain(server.url, vars), headers: substituteRecord(server.headers, vars) }
        : { type: server.type, url: substitutePlain(server.url, vars) };
      continue;
    }
    const next: McpServerSpec = { ...server, command: substitutePlain(server.command, vars) };
    if (server.args) next.args = server.args.map((arg) => substitutePlain(arg, vars));
    if (server.env) next.env = substituteRecord(server.env, vars);
    result[name] = next;
  }
  return result;
}

type PluginPayload = Extract<ImportPayload, { kind: "plugin" }>;

/** 플러그인 하위 항목 기록. 이름은 `pluginItemRecordName`(MCP는 바꾸기 전 서버 이름, 훅은 바꾼 뒤 그룹의 `hookItemName`) */
async function pluginSubRecords(
  source: ImportSource,
  item: SourceItem,
  payload: PluginPayload,
  root: string,
  hooks: HooksFile,
  mcpServers: Record<string, McpServerSpec>,
): Promise<Record<string, SourceRecord>> {
  const records: Record<string, SourceRecord> = {};
  const add = (suffix: string, kind: ItemKind, name: string, fingerprint: string) => {
    records[`${recordKey(source.id, item.id)}|${suffix}`] = {
      kind,
      name: pluginItemRecordName(payload.name, name),
      source: source.id,
      sourcePath: payload.dir,
      importedFingerprint: fingerprint,
      appFingerprint: fingerprint,
    };
  };
  for (const skill of await discoverSkills([{ dir: join(root, "skills"), origin: `plugin:${payload.name}` }])) {
    add(`skill:${skill.name}`, "skill", skill.name, await fingerprintDir(skill.dir));
  }
  // 지문은 소스 모양(변수를 바꾸기 전) 기준이다(R71). 이름은 복사본 그룹의 name(바꾸기 전 명령으로 지은 것)
  const original = payload.hooks ?? { hooks: {} };
  for (const event of HOOK_EVENT_NAMES) {
    const groups = hooks.hooks[event] ?? [];
    const names = hookGroupNames(event, groups);
    const sourceGroups = original.hooks[event] ?? [];
    groups.forEach((_group, index) => {
      const sourceGroup = sourceGroups[index];
      const fingerprint = sourceGroup ? fingerprintJson({ event, group: withoutName(sourceGroup) }) : "";
      add(`hook:${event}:${index}`, "hook", names[index] ?? "", fingerprint);
    });
  }
  for (const name of Object.keys(mcpServers)) {
    const sourceServer = payload.mcpServers?.[name];
    add(`mcp:${name}`, "mcp", name, sourceServer ? fingerprintJson(sourceServer) : "");
  }
  return records;
}

function isSubRecordOf(record: SourceRecord, sourceId: string, plugin: string): boolean {
  return record.source === sourceId && isPluginSubRecord(record) && record.name.startsWith(pluginItemRecordName(plugin, ""));
}

/** 같은 플러그인의 옛 복사본 중 어떤 플러그인 기록도 가리키지 않는 것을 지운다 */
async function removeStaleCopies(store: HarnessStore, plugin: string): Promise<void> {
  const referenced = new Set(
    Object.values((await store.readSources()).items)
      .filter((record) => record.kind === "plugin")
      .map((record) => record.appFingerprint),
  );
  let names: string[];
  try {
    names = await readdir(store.paths.vendorDir);
  } catch {
    return;
  }
  for (const name of names) {
    if (name.startsWith(`${plugin}@`) && !referenced.has(name)) {
      await rm(join(store.paths.vendorDir, name), { recursive: true, force: true });
    }
  }
}

async function writePlugin(context: WriteContext, payload: PluginPayload): Promise<ApplyResult> {
  const { store, source, item } = context;
  assertPlainName(payload.name, "플러그인");
  assertNoOtherOwner(context, "플러그인");
  const folder = `${payload.name}@${payload.version}`;
  assertPlainName(folder, "플러그인 복사본");
  const root = join(store.paths.vendorDir, folder);
  const vars: PluginVars = { root, data: join(store.paths.pluginDataDir, payload.name) };
  const hooks = substituteHooks(payload.hooks ?? { hooks: {} }, vars);
  const mcpServers = substituteMcp(payload.mcpServers ?? {}, vars);

  // 복사본의 훅·MCP 파일을 바꾼 값으로 쓴다. 구성 해석은 이 파일을 먼저 읽고 변수를 바꾸지 않는다
  await replaceDir(store, root, async (dir) => {
    await copyTree(payload.dir, dir);
    await writeFileAtomic(join(dir, "hooks", "hooks.json"), `${JSON.stringify(hooks, null, 2)}\n`);
    await writeFileAtomic(join(dir, ".mcp.json"), `${JSON.stringify({ mcpServers }, null, 2)}\n`);
  });
  await mkdir(vars.data, { recursive: true });

  const subRecords = await pluginSubRecords(source, item, payload, root, hooks, mcpServers);
  await saveRecord(context, { sourcePath: payload.dir, importedFingerprint: folder, appFingerprint: folder }, (file) => {
    // 하위 항목은 새로 쓰되, 이름이 같은 항목의 끄기 표시는 이어 간다
    const disabled = new Set<string>();
    for (const [key, record] of Object.entries(file.items)) {
      if (!isSubRecordOf(record, source.id, payload.name)) continue;
      if (record.disabled === true) disabled.add(`${record.kind}\n${record.name}`);
      delete file.items[key];
    }
    for (const [key, record] of Object.entries(subRecords)) {
      file.items[key] = disabled.has(`${record.kind}\n${record.name}`) ? { ...record, disabled: true } : record;
    }
  });
  await removeStaleCopies(store, payload.name);
  return { ok: true };
}

// ---------- 룰북 ----------

/** 룰북 참조 파일의 `relPath`(설정 폴더 기준 상대 · `~/…` · 절대) → 원본 절대 경로 */
function sourceFileOf(relPath: string, configDir: string, homeDir: string): string {
  if (relPath.startsWith("~/")) return join(homeDir, relPath.slice(2));
  if (isAbsolute(relPath)) return relPath;
  return join(configDir, relPath);
}

/** `relPath` → `rules/<소스>/` 아래 상대 경로. 홈 안은 `home/…`, 그 밖 절대 경로는 `root/…` */
function rulesRelPathOf(relPath: string): string | undefined {
  let rel: string;
  if (relPath.startsWith("~/")) rel = join("home", relPath.slice(2));
  else if (isAbsolute(relPath)) rel = join("root", relPath.replace(/^[\\/]+/, ""));
  else rel = relPath;
  const normalized = normalize(rel);
  return normalized.startsWith("..") || isAbsolute(normalized) ? undefined : normalized;
}

function toSpec(path: string): string {
  return path.split(sep).join("/");
}

/** dir 아래에서 keep에 없는 파일을 지우고, 비게 된 하위 폴더도 지운다 */
async function pruneFiles(dir: string, keep: Set<string>): Promise<void> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return;
  }
  for (const name of names) {
    const path = join(dir, name);
    const info = await stat(path).catch(() => undefined);
    if (info?.isDirectory()) {
      await pruneFiles(path, keep);
      if ((await readdir(path)).length === 0) await rm(path, { recursive: true, force: true });
    } else if (!keep.has(path)) {
      await rm(path, { force: true });
    }
  }
}

async function readOptional(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (isMissingFile(error)) return undefined;
    throw error;
  }
}

async function writeRulebook(context: WriteContext, payload: Extract<ImportPayload, { kind: "rulebook" }>): Promise<ApplyResult> {
  const { store, source, homeDir } = context;
  const configDir = context.configDir;
  if (configDir === undefined) throw new ApplyError(`${source.label}의 설정 폴더를 알 수 없습니다`);
  const rulesDir = join(store.paths.rulesDir, source.id);

  // 참조 파일은 rules/<소스>/로 복사하고, 글의 `@경로`를 새 자리로 바꾼다(룰북 relPath는 원문 `@`와 다를 수 있어 절대 경로로 맞춘다)
  const targets = new Map<string, string>();
  for (const file of payload.files) {
    const rel = rulesRelPathOf(file.relPath);
    if (rel === undefined) continue;
    const target = join(rulesDir, rel);
    if (isInsideDir(target, rulesDir)) targets.set(sourceFileOf(file.relPath, configDir, homeDir), target);
  }
  const rewrite = (text: string, sourceBase: string, newBase: string) =>
    mapImportSpecs(text, (spec) => {
      const target = targets.get(importTarget(spec, sourceBase, homeDir));
      return target === undefined ? undefined : toSpec(relative(newBase, target));
    });

  const incoming = rewrite(payload.text, configDir, store.paths.root);
  const previousRaw = await readOptional(rulebookImportPath(store, source.id));
  const previous = previousRaw === undefined ? undefined : rewrite(previousRaw, configDir, store.paths.root);
  const current = await store.readRulebook();
  let next: string | undefined;
  if (current.trim() === "") {
    next = incoming;
  } else {
    if (!context.merge) throw new ApplyError("룰북을 합칠 방법이 없습니다");
    next = await context.merge({ current, incoming, previous });
  }
  if (next === undefined) return { ok: true, skipped: true };

  for (const file of payload.files) {
    const original = sourceFileOf(file.relPath, configDir, homeDir);
    const target = targets.get(original);
    if (target === undefined) continue;
    await writeFileAtomic(target, rewrite(file.text, dirname(original), dirname(target)));
  }
  // 새 목록에 없는 옛 참조 파일은 지운다
  await pruneFiles(rulesDir, new Set(targets.values()));
  if (next !== current) await store.writeRulebook(next);
  await writeFileAtomic(rulebookImportPath(store, source.id), payload.text);
  const fingerprint = fingerprintJson({ text: payload.text, files: payload.files });
  await saveRecord(context, {
    sourcePath: configDir,
    importedFingerprint: fingerprint,
    appFingerprint: fingerprint,
  });
  return { ok: true };
}

// ---------- 앱 쪽 항목 지우기 ----------

async function removeAppItem(store: HarnessStore, record: SourceRecord): Promise<void> {
  switch (record.kind) {
    case "skill":
      assertPlainName(record.name, "스킬");
      await rm(join(store.paths.skillsDir, record.name), { recursive: true, force: true });
      return;
    case "mcp":
      await store.updateMcp((file) => {
        delete file.mcpServers[record.name];
        return file;
      });
      return;
    case "hook":
      await store.updateHooks((file) => {
        const at = locateHookGroup(file, record.name);
        if (!at) return file;
        const groups = (file.hooks[at.event] ?? []).filter((_, index) => index !== at.index);
        if (groups.length > 0) file.hooks[at.event] = groups;
        else delete file.hooks[at.event];
        return file;
      });
      return;
    case "permission": {
      const snapshot = await readPermissionSnapshot(store, record.source);
      const others = await otherSourcesRules(store, record.source);
      if (snapshot) {
        await store.updatePermissions((file) => ({ ...file, ...removeRules(file, snapshot.added, others) }));
        // 다른 소스도 주는 규칙은 남겼으니 그 소스에 넘긴다(그 소스가 빼면 지워지게, mergeRules와 같음)
        const handedOver = emptyRules();
        for (const key of RULE_KEYS) handedOver[key] = snapshot.added[key].filter((rule) => others[key].includes(rule));
        await handOverRules(store, record.source, handedOver);
      }
      await rm(permissionImportPath(store, record.source), { force: true });
      return;
    }
    case "plugin":
      assertPlainName(record.appFingerprint, "플러그인 복사본");
      await rm(join(store.paths.vendorDir, record.appFingerprint), { recursive: true, force: true });
      return;
    case "rulebook":
      // 여러 소스를 합친 AGENTS.md에서 이 소스 몫만 떼어 낼 수 없어 룰북은 두고 합치기 기준만 지운다
      await rm(rulebookImportPath(store, record.source), { force: true });
      return;
  }
}

async function applyGone(params: ApplyItemParams, record: SourceRecord): Promise<ApplyResult> {
  const { store } = params;
  const sameRecord = (file: SourcesFile) => findRecord(file, record.source, record.kind, record.name);
  if (params.choice === "keepApp") {
    await store.updateSources((file) => {
      const found = sameRecord(file);
      if (found) file.items[found.key] = { ...found.record, ignored: { fingerprint: KEPT_AFTER_GONE } };
      return file;
    });
    return { ok: true };
  }
  if (params.choice !== "removeApp") {
    return { ok: false, reason: "소스에서 사라진 항목은 지우기나 그대로 두기만 고를 수 있습니다" };
  }
  await removeAppItem(store, record);
  await store.updateSources((file) => {
    const found = sameRecord(file);
    if (found) delete file.items[found.key];
    if (record.kind === "plugin") {
      const plugin = record.appFingerprint.slice(0, record.appFingerprint.lastIndexOf("@"));
      for (const [key, candidate] of Object.entries(file.items)) {
        if (isSubRecordOf(candidate, record.source, plugin || record.name)) delete file.items[key];
      }
    }
    return file;
  });
  return { ok: true };
}

// ---------- 소스 항목 ----------

function hasItemKind(item: SourceItem): item is SourceItem & { kind: ItemKind } {
  return item.kind !== "session";
}

async function applySourceItem(params: ApplyItemParams, item: SourceItem): Promise<ApplyResult> {
  const { store, source, choice } = params;
  if (!hasItemKind(item)) return { ok: false, reason: "세션은 세션 가져오기로 들여옵니다" };
  const listed = params.items ?? (await source.listItems().catch((): SourceItem[] => []));
  const matchIn = (file: SourcesFile) => matchRecordOf(file, source.id, item, listed);
  const sources = await store.readSources();
  const existing = matchIn(sources)?.record;

  switch (choice) {
    case "skip":
      return { ok: true };
    case "ignore":
      await store.updateSources((file) => {
        const found = matchIn(file);
        const base: SourceRecord = found?.record ?? {
          kind: item.kind,
          name: item.name,
          source: source.id,
          sourcePath: "",
          importedFingerprint: NEVER_IMPORTED,
          appFingerprint: NEVER_IMPORTED,
        };
        file.items[found?.key ?? recordKey(source.id, item.id)] = { ...base, ignored: { fingerprint: item.fingerprint } };
        return file;
      });
      return { ok: true };
    case "keepMine":
      if (!isImported(existing)) return { ok: false, reason: "가져온 적 없는 항목이라 유지할 앱 쪽 항목이 없습니다" };
      // 앱은 두고 소스 지문만 받는다. 이후 상태는 "앱에서 고침"(표시만)이다
      await store.updateSources((file) => {
        const found = matchIn(file);
        if (found) {
          const { ignored: _ignored, ...rest } = found.record;
          file.items[found.key] = { ...rest, importedFingerprint: item.fingerprint };
        }
        return file;
      });
      return { ok: true };
    case "removeApp":
    case "keepApp":
      return { ok: false, reason: "지우기·그대로 두기는 소스에서 사라진 항목에만 고를 수 있습니다" };
    case "import":
    case "takeSource":
      break;
  }

  if (!item.importable) return { ok: false, reason: item.reason ?? "가져올 수 없는 항목입니다" };
  const payload = await source.readItem(item.id);
  if (payload.kind !== item.kind) return { ok: false, reason: `항목 종류가 맞지 않습니다: ${payload.kind}` };
  const context: WriteContext = {
    store,
    source,
    item,
    existing,
    sources,
    configDir: (await source.detect()).configDir,
    homeDir: params.homeDir,
    merge: params.merge,
    appSettings: params.appSettings,
    matchIn,
  };
  switch (payload.kind) {
    case "skill":
      return writeSkill(context, payload);
    case "mcp":
      return writeMcp(context, payload);
    case "hook":
      return writeHook(context, payload);
    case "permission":
      return writePermission(context, payload);
    case "plugin":
      return writePlugin(context, payload);
    case "rulebook":
      return writeRulebook(context, payload);
  }
}

/** 항목 하나를 고른 대로 적용한다. 실패는 던지지 않고 이유를 돌려준다(항목마다 따로 저장, spec 2 8절) */
export async function applyItem(params: ApplyItemParams): Promise<ApplyResult> {
  try {
    if ("importable" in params.item) return await applySourceItem(params, params.item);
    return await applyGone(params, params.item);
  } catch (error) {
    return { ok: false, reason: errorText(error) };
  }
}
