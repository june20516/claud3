/**
 * 하네스 구성 해석 (spec 2 3절): 저장소·플러그인 복사본·프로젝트 설정을 읽어 룰북·스킬·MCP·훅·권한 규칙을 합친다.
 * 연결할 때마다 다시 읽는다(캐시하지 않는다).
 */
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import type { HookPoint } from "../hooks.js";
import { isRecord } from "../guards.js";
import { fingerprintJson } from "../import/fingerprint.js";
import { collectRules, type CollectedRules } from "../permissionRules/match.js";
import type { McpServerSpec } from "../runner.js";
import { readJsonFile, type Validated } from "../store/jsonFile.js";
import type { HarnessStore } from "../store/store.js";
import {
  HOOK_EVENT_NAMES,
  parseRuleLists,
  validateHooksFile,
  validateMcpFile,
  type HookMatcherGroup,
  type HooksFile,
  type McpFile,
  type RuleLists,
  type SourceRecord,
} from "../store/types.js";
import { buildHookEnv, type ResolvedHookGroup, type UserHookSet } from "../userHooks/handlers.js";
import { DEFAULT_RULEBOOK_NAMES, findProjectRoot, readRulebookChain } from "./rulebook.js";
import { discoverSkills, type SkillDir, type SkillInfo } from "./skills.js";

/** 구성 해석이 보는 앱 설정 부분. 하네스는 `src/userConfig.ts`(persona를 import함)를 import하지 않는다 */
export interface HarnessUserConfig {
  rulebookNames?: string[];
}

export interface ResolveHarnessConfigParams {
  store: HarnessStore;
  cwd: string;
  homeDir: string;
  userConfig: HarnessUserConfig;
  onWarning: (message: string) => void;
}

export interface ResolvedHarnessConfig {
  projectRoot: string;
  rulebook: { text: string; files: string[] };
  skills: SkillInfo[];
  mcpServers: Record<string, McpServerSpec>;
  hooks: UserHookSet;
  /** `repository`는 신뢰한 프로젝트의 `.claude/settings.json`·`settings.local.json` 규칙(읽는 순서, 신뢰하지 않으면 빈 목록). `lists`에도 들어 있다 */
  rules: { lists: RuleLists[]; repository: RuleLists[]; collected: CollectedRules };
  trusted: boolean;
  applyGlobal: boolean;
  /** "항상 허용" 규칙을 저장할 곳. applyGlobal이면 전역 */
  scope: "global" | "project";
}

type Warn = (message: string) => void;

/** 복사본이 있는 켜진 플러그인 */
export interface VendoredPlugin {
  name: string;
  root: string;
  dataDir: string;
}

/**
 * `sources.json`에서 끈 항목(종류별 `disabledKey(출처, 이름)`).
 * 훅은 앱 기록을 둘로 나눈다(R75): 사용자 기록(`source: "app"`)은 `app`, 가져오기 소스 기록은 `import`.
 * 스킬·MCP는 둘 다 `app`이다
 */
interface DisabledItems {
  skill: Set<string>;
  mcp: Set<string>;
  hook: Set<string>;
}

/** 사용자가 직접 만든 항목의 기록 출처(spec 2절) */
export const USER_RECORD_SOURCE = "app";

/** 가져온 훅 그룹(`name` 있음)의 끄기 출처 */
const IMPORTED_HOOK_ORIGIN = "import";

/** 겹치는 훅 이름에 붙이는 내용 지문 길이 */
const HOOK_NAME_HASH_LENGTH = 6;

/** 플러그인 하위 항목 기록 이름에 붙이는 머리 */
const PLUGIN_ITEM_PREFIX = "plugin:";

/**
 * 플러그인 하위 항목(스킬·MCP 서버·훅)의 `sources.json` 기록 이름: `plugin:<플러그인>:<항목 이름>`.
 * 항목 이름은 스킬 이름, 바꾸기 전 서버 이름, `hookItemName`이다. 이 모양이 아닌 기록은 앱 항목이다.
 */
export function pluginItemRecordName(plugin: string, itemName: string): string {
  return `${PLUGIN_ITEM_PREFIX}${plugin}:${itemName}`;
}

function disabledKey(origin: string, name: string): string {
  return `${origin}\n${name}`;
}

/** 기록 이름 → (출처, 이름). 출처는 `app` 또는 `plugin:<플러그인>`(스킬 출처 표기와 같음) */
export function recordOrigin(recordName: string): { origin: string; name: string } {
  if (recordName.startsWith(PLUGIN_ITEM_PREFIX)) {
    const rest = recordName.slice(PLUGIN_ITEM_PREFIX.length);
    const colon = rest.indexOf(":");
    if (colon > 0) return { origin: `plugin:${rest.slice(0, colon)}`, name: rest.slice(colon + 1) };
  }
  return { origin: "app", name: recordName };
}

/**
 * 훅 항목 이름(spec 2절): `<이벤트>/<matcher>/<첫 명령 앞 40자>`.
 * 이벤트는 글로 받는다: 가져오기 목록이 앱이 모르는 이벤트의 항목도 같은 규칙으로 짓는다
 */
export function hookItemName(event: string, group: HookMatcherGroup): string {
  const command = group.hooks[0]?.command ?? "";
  return `${event}/${group.matcher ?? ""}/${[...command].slice(0, 40).join("")}`;
}

/**
 * 이벤트 하나의 그룹들(소스 쪽)의 항목 이름(R68). 기본 이름(`hookItemName`)이 겹치지 않으면 그대로,
 * 겹치면 모두 `<기본 이름>#<그룹 내용 지문 앞 6자>`라 위치와 무관하다. 내용까지 같으면 나중 것에 `#2`, `#3`을 더한다.
 * `contents`는 지문을 낼 원문(어댑터는 바꾸기 전 원문 그룹). 없으면 그룹 자체
 */
export function hookItemNames(event: string, groups: readonly HookMatcherGroup[], contents: readonly unknown[] = groups): string[] {
  const bases = groups.map((group) => hookItemName(event, group));
  const counts = new Map<string, number>();
  for (const base of bases) counts.set(base, (counts.get(base) ?? 0) + 1);
  const used = new Map<string, number>();
  return bases.map((base, index) => {
    const name = (counts.get(base) ?? 0) > 1 ? `${base}#${fingerprintJson(contents[index] ?? null).slice(0, HOOK_NAME_HASH_LENGTH)}` : base;
    const seen = (used.get(name) ?? 0) + 1;
    used.set(name, seen);
    return seen === 1 ? name : `${name}#${seen}`;
  });
}

/**
 * 앱 쪽(`hooks.json`·플러그인 복사본) 그룹들의 이름(R72). 가져온 그룹(`name` 있음)은 그 값이고,
 * 직접 쓴 그룹(`name` 없음)은 그들끼리만 `hookItemNames`로 짓는다. 두 이름 공간은 끄기 출처로 나누므로(R75)
 * 지은 이름이 `name`과 겹쳐도 피하지 않는다. 구성 해석의 끄기가 쓴다
 */
export function hookGroupNames(event: string, groups: readonly HookMatcherGroup[]): string[] {
  const generated = hookItemNames(event, groups.filter((group) => group.name === undefined));
  let next = 0;
  return groups.map((group) => group.name ?? generated[next++] ?? "");
}

/** 플러그인 MCP 서버 이름(spec 5절). `.`·공백은 `_`로 */
export function pluginMcpServerName(plugin: string, server: string): string {
  return `plugin_${plugin}_${server}`.replace(/[.\s]/g, "_");
}

/** 플러그인 기록의 지문은 `<이름>@<버전>`이고 복사본 폴더 이름과 같다(spec 4절) */
function pluginNameOf(record: SourceRecord): string {
  const fingerprint = record.appFingerprint;
  const at = fingerprint.lastIndexOf("@");
  return at > 0 ? fingerprint.slice(0, at) : record.name;
}

function disabledItems(records: SourceRecord[]): DisabledItems {
  const items: DisabledItems = { skill: new Set(), mcp: new Set(), hook: new Set() };
  for (const record of records) {
    if (record.disabled !== true) continue;
    if (record.kind !== "skill" && record.kind !== "mcp" && record.kind !== "hook") continue;
    const { origin, name } = recordOrigin(record.name);
    const imported = record.kind === "hook" && origin === "app" && record.source !== USER_RECORD_SOURCE;
    items[record.kind].add(disabledKey(imported ? IMPORTED_HOOK_ORIGIN : origin, name));
  }
  return items;
}

/** 끄기를 맞추는 스킬의 (출처, 이름) */
export type SkillRef = Pick<SkillInfo, "origin" | "name">;

/** 기록으로 스킬이 꺼져 있는지 보는 함수. 구성 해석과 관리 창 스킬 화면이 함께 쓴다 */
export function skillDisabledBy(records: SourceRecord[]): (skill: SkillRef) => boolean {
  const disabled = disabledItems(records);
  return (skill) => disabled.skill.has(disabledKey(skill.origin, skill.name));
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/** 켜진 플러그인 중 복사본이 있는 것(기록 순서). 관리 창 스킬 화면도 쓴다 */
export async function vendoredPlugins(
  store: Pick<HarnessStore, "paths">,
  records: SourceRecord[],
  onWarning: Warn,
): Promise<VendoredPlugin[]> {
  const plugins: VendoredPlugin[] = [];
  for (const record of records) {
    if (record.kind !== "plugin" || record.disabled === true) continue;
    const name = pluginNameOf(record);
    const folder = record.appFingerprint;
    // 지문이 폴더 이름이므로 vendor/ 밖을 가리키는 값은 쓰지 않는다
    if (folder === "" || folder === "." || folder === ".." || /[\\/]/.test(folder)) {
      onWarning(`플러그인 "${record.name}"의 기록이 복사본 폴더를 가리키지 않아 넣지 않습니다: ${folder}`);
      continue;
    }
    const root = join(store.paths.vendorDir, folder);
    if (!(await isDirectory(root))) {
      onWarning(`플러그인 "${name}"의 복사본(${root})이 없어 넣지 않습니다`);
      continue;
    }
    plugins.push({ name, root, dataDir: join(store.paths.pluginDataDir, name) });
  }
  return plugins;
}

/** 경고 앞에 파일 경로를 붙인다 */
function report(path: string, warnings: string[], onWarning: Warn): void {
  for (const message of warnings) onWarning(`${path}: ${message}`);
}

/** JSON 파일을 읽어 검증한다. 없으면 undefined */
async function readJson<T>(
  path: string,
  validate: (value: unknown) => Validated<T> | undefined,
  onWarning: Warn,
): Promise<T | undefined> {
  const result = await readJsonFile<T | undefined>(path, validate, undefined);
  report(path, result.warnings, onWarning);
  return result.value;
}

/** 이미 읽은 값을 검증한다. 모양이 틀리면 경고하고 undefined */
function validateValue<T>(
  value: unknown,
  validate: (value: unknown) => Validated<T> | undefined,
  label: string,
  onWarning: Warn,
): T | undefined {
  const result = validate(value);
  if (result === undefined) {
    onWarning(`${label}: 모양이 맞지 않아 뺍니다`);
    return undefined;
  }
  report(label, result.warnings, onWarning);
  return result.value;
}

function anyRecord(value: unknown): Validated<Record<string, unknown>> | undefined {
  return isRecord(value) ? { value, warnings: [] } : undefined;
}

/** `.mcp.json`은 `{ mcpServers: {...} }`이거나 서버 맵 자체다 */
function validateLooseMcp(value: unknown): Validated<McpFile> | undefined {
  if (isRecord(value) && !isRecord(value.mcpServers)) return validateMcpFile({ mcpServers: value });
  return validateMcpFile(value);
}

/**
 * 플러그인의 훅·MCP. 전용 파일(`hooks/hooks.json`·`.mcp.json`)이 있으면 그것,
 * 없으면 `plugin.json`의 필드(내용이거나 플러그인 폴더 기준 파일 경로)를 읽는다.
 */
async function readPluginPart<T>(
  plugin: VendoredPlugin,
  manifest: Record<string, unknown>,
  part: { file: string; key: "hooks" | "mcpServers"; validate: (value: unknown) => Validated<T> | undefined },
  onWarning: Warn,
): Promise<T | undefined> {
  const own = await readJson(join(plugin.root, part.file), part.validate, onWarning);
  if (own !== undefined) return own;
  const field = manifest[part.key];
  if (field === undefined) return undefined;
  if (typeof field === "string") return readJson(join(plugin.root, field), part.validate, onWarning);
  return validateValue({ [part.key]: field }, part.validate, join(plugin.root, ".claude-plugin", "plugin.json"), onWarning);
}

interface PluginContents {
  hooks: HooksFile;
  mcp: McpFile;
}

async function readPluginContents(plugin: VendoredPlugin, onWarning: Warn): Promise<PluginContents> {
  const manifest = (await readJson(join(plugin.root, ".claude-plugin", "plugin.json"), anyRecord, onWarning)) ?? {};
  const hooksPart = { file: join("hooks", "hooks.json"), key: "hooks" as const, validate: validateHooksFile };
  const mcpPart = { file: ".mcp.json", key: "mcpServers" as const, validate: validateLooseMcp };
  const hooks = await readPluginPart(plugin, manifest, hooksPart, onWarning);
  const mcp = await readPluginPart(plugin, manifest, mcpPart, onWarning);
  return { hooks: hooks ?? { hooks: {} }, mcp: mcp ?? { mcpServers: {} } };
}

/** 프로젝트 `.claude/settings.json`·`settings.local.json`의 훅과 권한 규칙 */
interface ProjectClaudeSettings {
  hooks: HooksFile;
  permissions: RuleLists;
}

async function readProjectSettingsFile(path: string, onWarning: Warn): Promise<ProjectClaudeSettings> {
  const raw = (await readJson(path, anyRecord, onWarning)) ?? {};
  const hooks = raw.hooks === undefined ? undefined : validateValue({ hooks: raw.hooks }, validateHooksFile, path, onWarning);
  const warnings: string[] = [];
  const permissions = isRecord(raw.permissions)
    ? parseRuleLists(raw.permissions, "permissions", warnings)
    : { allow: [], ask: [], deny: [] };
  report(path, warnings, onWarning);
  return { hooks: hooks ?? { hooks: {} }, permissions };
}

/** MCP 서버를 차례로 더한다. 이름이 이미 있으면 앞 것이 이기고 경고한다 */
function addMcpServers(
  target: Record<string, McpServerSpec>,
  servers: Record<string, McpServerSpec>,
  origin: string,
  onWarning: Warn,
): void {
  for (const [name, spec] of Object.entries(servers)) {
    if (name in target) {
      onWarning(`MCP 서버 "${name}"가 겹쳐 ${origin} 쪽은 쓰지 않습니다`);
      continue;
    }
    target[name] = spec;
  }
}

function addHookGroups(
  target: Partial<Record<HookPoint, ResolvedHookGroup[]>>,
  file: HooksFile,
  extra: Omit<ResolvedHookGroup, "matcher" | "hooks">,
  isDisabled: (itemName: string, group: HookMatcherGroup) => boolean,
): void {
  for (const event of HOOK_EVENT_NAMES) {
    const groups = file.hooks[event] ?? [];
    const names = hookGroupNames(event, groups);
    for (const [index, group] of groups.entries()) {
      if (isDisabled(names[index] ?? "", group)) continue;
      const resolved: ResolvedHookGroup = { ...extra, hooks: group.hooks };
      if (group.matcher !== undefined) resolved.matcher = group.matcher;
      (target[event] ??= []).push(resolved);
    }
  }
}

/** 신뢰한 프로젝트에서 읽는 스킬 폴더(프로젝트 루트 기준, 읽는 순서) */
const PROJECT_SKILL_DIRS = [join(".agents", "skills"), join(".claude", "skills")];

/**
 * 대화가 스킬을 읽는 폴더(읽는 순서): 앱 → 플러그인 복사본 → 신뢰한 프로젝트. 신뢰하지 않거나 프로젝트가 없으면
 * `trustedRoot`를 넘기지 않는다. 구성 해석과 관리 창 스킬 화면이 함께 쓴다
 */
export function skillDirsOf(appSkillsDir: string, plugins: VendoredPlugin[], trustedRoot?: string): SkillDir[] {
  const projectDirs = trustedRoot === undefined ? [] : PROJECT_SKILL_DIRS.map((dir) => join(trustedRoot, dir));
  return [
    { dir: appSkillsDir, origin: "app" },
    ...plugins.map((plugin) => ({ dir: join(plugin.root, "skills"), origin: `plugin:${plugin.name}` })),
    ...projectDirs.map((dir) => ({ dir, origin: "project" })),
  ];
}

/** 신뢰한 프로젝트에서 읽는 MCP 파일 */
const PROJECT_MCP_FILE = ".mcp.json";
/** 신뢰한 프로젝트에서 훅·권한 규칙을 읽는 설정 파일(읽는 순서) */
const PROJECT_SETTINGS_FILES = [join(".claude", "settings.json"), join(".claude", "settings.local.json")];

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/** 숨김 파일이 아닌 항목이 있는 폴더인지 */
async function hasEntries(dir: string): Promise<boolean> {
  try {
    return (await readdir(dir)).some((name) => !name.startsWith("."));
  } catch {
    return false;
  }
}

/**
 * 신뢰하면 구성 해석이 이 프로젝트에서 읽을 파일·폴더(절대 경로): 스킬 폴더 → `.mcp.json` → `.claude/settings*.json`.
 * 있는 것만 돌려준다(빈 스킬 폴더는 뺀다). 룰북은 신뢰와 상관없이 읽으므로 넣지 않는다
 */
export async function projectSettingFiles(projectRoot: string): Promise<string[]> {
  const files: string[] = [];
  for (const dir of PROJECT_SKILL_DIRS) {
    if (await hasEntries(join(projectRoot, dir))) files.push(join(projectRoot, dir));
  }
  for (const file of [PROJECT_MCP_FILE, ...PROJECT_SETTINGS_FILES]) {
    if (await isFile(join(projectRoot, file))) files.push(join(projectRoot, file));
  }
  return files;
}

/** 읽은 것이 없는 구성. 구성을 읽지 못했을 때 이것으로 연결한다(질문 전 기본값과 같이 전역 규칙 적용·신뢰하지 않음) */
export function emptyHarnessConfig(projectRoot: string): ResolvedHarnessConfig {
  return {
    projectRoot,
    rulebook: { text: "", files: [] },
    skills: [],
    mcpServers: {},
    hooks: { groups: {}, env: (group) => buildHookEnv(projectRoot, group) },
    rules: { lists: [], repository: [], collected: collectRules([]) },
    trusted: false,
    applyGlobal: true,
    scope: "global",
  };
}

export async function resolveHarnessConfig(params: ResolveHarnessConfigParams): Promise<ResolvedHarnessConfig> {
  const { store, cwd, homeDir, onWarning } = params;
  const projectRoot = await findProjectRoot(cwd);
  const project = await store.readProject(projectRoot);
  // 질문 전(null)에는 신뢰하지 않고 전역 규칙은 적용한다(spec 5절 TTY가 아닐 때와 같음)
  const trusted = project.trusted ?? false;
  const applyGlobal = project.applyGlobal ?? true;

  const records = Object.values((await store.readSources()).items);
  const disabled = disabledItems(records);
  const plugins = await vendoredPlugins(store, records, onWarning);
  const pluginContents = await Promise.all(plugins.map((plugin) => readPluginContents(plugin, onWarning)));

  // 룰북은 신뢰와 상관없이 읽는다
  const rulebook = await readRulebookChain({
    globalRulebook: store.paths.rulebook,
    projectRoot,
    cwd,
    names: params.userConfig.rulebookNames ?? DEFAULT_RULEBOOK_NAMES,
    homeDir,
    onWarning,
  });

  // 스킬: 앱 → 플러그인 → (신뢰) 프로젝트
  const skills = await discoverSkills(skillDirsOf(store.paths.skillsDir, plugins, trusted ? projectRoot : undefined), {
    onWarning,
    isDisabled: skillDisabledBy(records),
  });

  // 프로젝트 쪽 설정 파일은 신뢰한 프로젝트에서만 읽는다
  const projectSettings: ProjectClaudeSettings[] = [];
  if (trusted) {
    for (const file of PROJECT_SETTINGS_FILES) {
      projectSettings.push(await readProjectSettingsFile(join(projectRoot, file), onWarning));
    }
  }

  // MCP: 앱 → 플러그인 → (신뢰) 프로젝트 `.mcp.json`
  const mcpServers: Record<string, McpServerSpec> = {};
  /** 끈 서버를 뺀다. 이름은 바꾸기 전 서버 이름으로 맞춘다 */
  const enabledOnly = (servers: Record<string, McpServerSpec>, origin: string) =>
    Object.entries(servers).filter(([name]) => !disabled.mcp.has(disabledKey(origin, name)));
  addMcpServers(mcpServers, Object.fromEntries(enabledOnly((await store.readMcp()).mcpServers, "app")), "app", onWarning);
  plugins.forEach((plugin, index) => {
    const origin = `plugin:${plugin.name}`;
    const servers = enabledOnly(pluginContents[index]?.mcp.mcpServers ?? {}, origin);
    const renamed = Object.fromEntries(servers.map(([server, spec]) => [pluginMcpServerName(plugin.name, server), spec]));
    addMcpServers(mcpServers, renamed, origin, onWarning);
  });
  if (trusted) {
    const projectMcp = await readJson(join(projectRoot, PROJECT_MCP_FILE), validateLooseMcp, onWarning);
    addMcpServers(mcpServers, projectMcp?.mcpServers ?? {}, "project", onWarning);
  }

  // 훅: 앱 → 플러그인 → (신뢰) 프로젝트 settings.json → settings.local.json
  const groups: UserHookSet["groups"] = {};
  // 이름은 그룹의 name, 없으면 출처마다·이벤트마다 `hookGroupNames`로 짓는다(R68)
  const hookDisabled = (origin: string) => (itemName: string) => disabled.hook.has(disabledKey(origin, itemName));
  // 앱 훅은 가져온 그룹(name 있음)이면 가져오기 기록, 직접 쓴 그룹이면 사용자 기록의 끄기만 본다(R75)
  const appHookDisabled = (itemName: string, group: HookMatcherGroup) =>
    hookDisabled(group.name === undefined ? "app" : IMPORTED_HOOK_ORIGIN)(itemName);
  addHookGroups(groups, await store.readHooks(), { origin: "app" }, appHookDisabled);
  plugins.forEach((plugin, index) => {
    const hooks = pluginContents[index]?.hooks ?? { hooks: {} };
    const extra = { origin: "plugin" as const, pluginRoot: plugin.root, pluginData: plugin.dataDir };
    addHookGroups(groups, hooks, extra, hookDisabled(`plugin:${plugin.name}`));
  });
  for (const settings of projectSettings) {
    addHookGroups(groups, settings.hooks, { origin: "project" }, () => false);
  }

  // 권한 규칙: (applyGlobal) 전역 → 이 프로젝트 → (신뢰) 프로젝트 settings.json → settings.local.json
  const lists: RuleLists[] = [];
  if (applyGlobal) {
    const { allow, ask, deny } = await store.readPermissions();
    lists.push({ allow, ask, deny });
  }
  lists.push(project.permissions);
  const repository = projectSettings.map((settings) => settings.permissions);
  lists.push(...repository);

  return {
    projectRoot,
    rulebook,
    skills,
    mcpServers,
    hooks: { groups, env: (group) => buildHookEnv(projectRoot, group) },
    rules: { lists, repository, collected: collectRules(lists) },
    trusted,
    applyGlobal,
    scope: applyGlobal ? "global" : "project",
  };
}
