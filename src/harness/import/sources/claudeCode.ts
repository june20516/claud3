/**
 * Claude Code(`~/.claude`, `~/.claude.json`) 가져오기 어댑터 (spec 2 4절 "Claude Code 어댑터 세부").
 * 소스 파일은 읽기만 한다. 변환(복사본 경로 바꾸기, 룰북 합치기)은 적용 엔진의 몫이다.
 */
import { readdir, readFile, stat } from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";
import type { SelectablePermissionMode } from "../../../permissionModes.js";
import { hookItemName } from "../../config/resolve.js";
import { findImportSpecs, importTarget, isInsideDir, MAX_IMPORT_DEPTH, readTextOrWarn } from "../../config/rulebook.js";
import { discoverSkills } from "../../config/skills.js";
import { isRecord } from "../../guards.js";
import { firstEntrypoint } from "../../record/migrate.js";
import { projectKey } from "../../record/types.js";
import type { McpServerSpec } from "../../runner.js";
import {
  HOOK_EVENT_NAMES,
  parseRuleLists,
  validateHooksFile,
  validateMcpFile,
  type HookEventName,
  type HookMatcherGroup,
  type HooksFile,
  type RuleLists,
} from "../../store/types.js";
import { fingerprintDir, fingerprintJson } from "../fingerprint.js";
import type { DetectResult, ImportPayload, ImportSource, SourceItem } from "../types.js";

export interface ClaudeCodeSource extends ImportSource {
  listSessions(cwd: string): Promise<SourceItem[]>;
}

export const UNSUPPORTED_HOOK_REASON = "지원하지 않는 훅 종류";
const UNSUPPORTED_EVENT_REASON = "지원하지 않는 훅 이벤트";
const MALFORMED_HOOK_REASON = "모양이 맞지 않는 훅";
const MALFORMED_MCP_REASON = "모양이 맞지 않는 MCP 서버";
const PLUGIN_NOT_FOUND_REASON = "설치 폴더를 찾지 못함";

const CLI_ENTRYPOINT = "cli";
const SESSION_ID_PREFIX = "session:";

/** 목록의 항목 하나와, 그 항목의 payload를 읽는 방법 */
interface ScannedItem {
  item: SourceItem;
  read?: () => Promise<ImportPayload>;
}

// ---------- 파일 읽기 도우미 ----------

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/** JSON 객체 파일. 없거나 깨졌거나 객체가 아니면 undefined */
async function readJsonRecord(path: string): Promise<Record<string, unknown> | undefined> {
  const text = await readTextOrWarn(path);
  if (text === undefined) return undefined;
  try {
    const value: unknown = JSON.parse(text);
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

function notImportable(id: string, kind: SourceItem["kind"], name: string, raw: unknown, reason: string): ScannedItem {
  return { item: { id, kind, name, fingerprint: fingerprintJson(raw ?? null), importable: false, reason } };
}

// ---------- 훅 ----------

type GroupCheck = { group: HookMatcherGroup } | { reason: string };

/** 이름을 짓기 위한 훅 한 줄 설명: 명령, 없으면 prompt·url 등 그 종류의 대표 값 */
function describeHook(raw: unknown): string {
  if (!isRecord(raw)) return "";
  for (const key of ["command", "prompt", "url", "tool", "server"]) {
    const value = raw[key];
    if (typeof value === "string") return value;
  }
  return typeof raw.type === "string" ? raw.type : "";
}

/** Claude Code 훅 그룹 → 하네스 그룹. command 밖 종류와 powershell은 가져올 수 없다 */
function convertHookGroup(event: HookEventName, raw: unknown): GroupCheck {
  if (!isRecord(raw) || !Array.isArray(raw.hooks)) return { reason: MALFORMED_HOOK_REASON };
  const supported = raw.hooks.every((hook) => isRecord(hook) && hook.type === "command" && hook.shell !== "powershell");
  if (!supported) return { reason: UNSUPPORTED_HOOK_REASON };
  const validated = validateHooksFile({ hooks: { [event]: [{ matcher: raw.matcher, hooks: raw.hooks }] } });
  const group = validated?.value.hooks[event]?.[0];
  if (!group || validated.warnings.length > 0) return { reason: MALFORMED_HOOK_REASON };
  return { group };
}

/** 훅 항목 이름(spec 2절 규칙, `hookItemName`). 모르는 이벤트도 같은 모양으로 짓는다 */
function hookName(event: string, raw: unknown): string {
  const matcher = isRecord(raw) && typeof raw.matcher === "string" ? raw.matcher : undefined;
  const first = isRecord(raw) && Array.isArray(raw.hooks) ? raw.hooks[0] : undefined;
  const display: HookMatcherGroup = { hooks: [{ type: "command", command: describeHook(first) }] };
  if (matcher !== undefined) display.matcher = matcher;
  const known = HOOK_EVENT_NAMES.find((candidate) => candidate === event);
  if (known) return hookItemName(known, display);
  // 이벤트 자리만 바꾼다(이름 규칙은 hookItemName 하나에 둔다)
  const placeholder: HookEventName = "Stop";
  return event + hookItemName(placeholder, display).slice(placeholder.length);
}

function scanHooks(settings: Record<string, unknown>): ScannedItem[] {
  if (!isRecord(settings.hooks)) return [];
  const scanned: ScannedItem[] = [];
  const usedIds = new Set<string>();
  for (const [event, groups] of Object.entries(settings.hooks)) {
    if (!Array.isArray(groups)) continue;
    for (const raw of groups) {
      const name = hookName(event, raw);
      // 이름이 같은 그룹은 나온 순서대로 `#2`, `#3`을 붙인다
      let id = `hook:${name}`;
      for (let count = 2; usedIds.has(id); count += 1) id = `hook:${name}#${count}`;
      usedIds.add(id);
      const known = HOOK_EVENT_NAMES.find((candidate) => candidate === event);
      if (!known) {
        scanned.push(notImportable(id, "hook", name, raw, UNSUPPORTED_EVENT_REASON));
        continue;
      }
      const check = convertHookGroup(known, raw);
      if ("reason" in check) {
        scanned.push(notImportable(id, "hook", name, raw, check.reason));
        continue;
      }
      const payload: ImportPayload = { kind: "hook", event: known, group: check.group };
      scanned.push({
        item: { id, kind: "hook", name, fingerprint: fingerprintJson({ event: known, group: check.group }), importable: true },
        read: async () => payload,
      });
    }
  }
  return scanned;
}

/** 플러그인 훅 파일 → 가져올 수 있는 그룹만 남긴 HooksFile. 남는 것이 없으면 undefined */
function convertHooksFile(raw: unknown): HooksFile | undefined {
  if (!isRecord(raw) || !isRecord(raw.hooks)) return undefined;
  const hooks: HooksFile["hooks"] = {};
  for (const [event, groups] of Object.entries(raw.hooks)) {
    const known = HOOK_EVENT_NAMES.find((candidate) => candidate === event);
    if (!known || !Array.isArray(groups)) continue;
    const converted: HookMatcherGroup[] = [];
    for (const group of groups) {
      const check = convertHookGroup(known, group);
      if ("group" in check) converted.push(check.group);
    }
    if (converted.length > 0) hooks[known] = converted;
  }
  return Object.keys(hooks).length > 0 ? { hooks } : undefined;
}

// ---------- MCP ----------

/** 서버 하나를 하네스 모양으로. 맞지 않으면 undefined */
function convertMcpServer(raw: unknown): McpServerSpec | undefined {
  return validateMcpFile({ mcpServers: { server: raw } })?.value.mcpServers.server;
}

/** 서버 묶음 → 하네스 모양인 것만. 남는 것이 없으면 undefined */
function convertMcpServers(raw: unknown): Record<string, McpServerSpec> | undefined {
  if (!isRecord(raw)) return undefined;
  const servers: Record<string, McpServerSpec> = {};
  for (const [name, spec] of Object.entries(raw)) {
    const converted = convertMcpServer(spec);
    if (converted) servers[name] = converted;
  }
  return Object.keys(servers).length > 0 ? servers : undefined;
}

function scanMcp(claudeJson: Record<string, unknown> | undefined): ScannedItem[] {
  if (!claudeJson || !isRecord(claudeJson.mcpServers)) return [];
  const scanned: ScannedItem[] = [];
  for (const name of Object.keys(claudeJson.mcpServers).sort()) {
    const raw = claudeJson.mcpServers[name];
    const id = `mcp:${name}`;
    const server = convertMcpServer(raw);
    if (!server) {
      scanned.push(notImportable(id, "mcp", name, raw, MALFORMED_MCP_REASON));
      continue;
    }
    const payload: ImportPayload = { kind: "mcp", name, server };
    scanned.push({
      item: { id, kind: "mcp", name, fingerprint: fingerprintJson(server), importable: true },
      read: async () => payload,
    });
  }
  return scanned;
}

// ---------- 권한 ----------

/** Claude Code 사용자 설정의 `/경로`는 `~/.claude/` 기준이다(`//경로`는 절대 경로라 그대로) */
const SETTINGS_RELATIVE_PATH_RULE = /^(Read|Edit)\(\/(?!\/)(.*)\)$/s;

function rewriteSettingsPath(rule: string): string {
  const match = SETTINGS_RELATIVE_PATH_RULE.exec(rule);
  return match ? `${match[1]}(~/.claude/${match[2]})` : rule;
}

/** Claude Code `defaultMode` → 앱 모드. 앱에 없는 모드는 undefined */
function convertDefaultMode(value: unknown): SelectablePermissionMode | undefined {
  switch (value) {
    case "default":
    case "acceptEdits":
    case "plan":
    case "auto":
      return value;
    case "bypassPermissions":
      return "bypass";
    default:
      return undefined;
  }
}

function scanPermissions(settings: Record<string, unknown>): ScannedItem[] {
  if (!isRecord(settings.permissions)) return [];
  const raw = parseRuleLists(settings.permissions, "settings.json permissions", []);
  const lists: RuleLists = {
    allow: raw.allow.map(rewriteSettingsPath),
    ask: raw.ask.map(rewriteSettingsPath),
    deny: raw.deny.map(rewriteSettingsPath),
  };
  const defaultMode = convertDefaultMode(settings.permissions.defaultMode);
  const payload: ImportPayload = defaultMode ? { kind: "permission", lists, defaultMode } : { kind: "permission", lists };
  return [
    {
      item: {
        id: "permission",
        kind: "permission",
        name: "permissions",
        fingerprint: fingerprintJson({ lists, defaultMode: defaultMode ?? null }),
        importable: true,
      },
      read: async () => payload,
    },
  ];
}

// ---------- 플러그인 ----------

type PluginPayload = Extract<ImportPayload, { kind: "plugin" }>;

interface PluginLocation {
  dir: string;
  version: string;
}

/** `installed_plugins.json`의 항목(v1은 객체, v2는 배열이고 user 범위를 먼저 쓴다) */
function installedEntry(raw: unknown): Record<string, unknown> | undefined {
  if (isRecord(raw)) return raw;
  if (!Array.isArray(raw)) return undefined;
  const entries = raw.filter(isRecord);
  return entries.find((entry) => entry.scope === "user") ?? entries[0];
}

/** `plugins/cache/<마켓>/<이름>/<버전>/` 중 수정 시각이 가장 최근인 것 */
async function latestCachedVersion(claudeDir: string, market: string, name: string): Promise<PluginLocation | undefined> {
  const base = join(claudeDir, "plugins", "cache", market, name);
  let names: string[];
  try {
    names = await readdir(base);
  } catch {
    return undefined;
  }
  let latest: { location: PluginLocation; mtimeMs: number } | undefined;
  for (const version of names) {
    const dir = join(base, version);
    try {
      const info = await stat(dir);
      if (!info.isDirectory()) continue;
      if (!latest || info.mtimeMs > latest.mtimeMs) latest = { location: { dir, version }, mtimeMs: info.mtimeMs };
    } catch {
      continue;
    }
  }
  return latest?.location;
}

async function findPlugin(
  claudeDir: string,
  installed: Record<string, unknown> | undefined,
  key: string,
  name: string,
  market: string | undefined,
): Promise<PluginLocation | undefined> {
  const entry = installedEntry(installed?.[key]);
  if (entry && typeof entry.installPath === "string" && (await isDirectory(entry.installPath))) {
    const manifest = await readJsonRecord(join(entry.installPath, ".claude-plugin", "plugin.json"));
    const version =
      typeof entry.version === "string"
        ? entry.version
        : typeof manifest?.version === "string"
          ? manifest.version
          : basename(entry.installPath);
    return { dir: entry.installPath, version };
  }
  return market === undefined ? undefined : latestCachedVersion(claudeDir, market, name);
}

/** 플러그인 설정 값: 객체면 그대로, 문자열이면 플러그인 폴더 기준 JSON 파일 */
async function inlineOrFile(dir: string, value: unknown): Promise<unknown> {
  if (typeof value === "string") return readJsonRecord(join(dir, value));
  return value;
}

async function readPluginPayload(name: string, location: PluginLocation): Promise<ImportPayload> {
  const { dir, version } = location;
  const manifest = await readJsonRecord(join(dir, ".claude-plugin", "plugin.json"));

  const hooksFile = (await readJsonRecord(join(dir, "hooks", "hooks.json"))) ?? (await inlineOrFile(dir, manifest?.hooks));
  const hooks = convertHooksFile(hooksFile);

  // `.mcp.json`·plugin.json 모두 `{ mcpServers: {…} }`이거나 서버 묶음 그대로일 수 있다
  const mcpRaw = (await readJsonRecord(join(dir, ".mcp.json"))) ?? (await inlineOrFile(dir, manifest?.mcpServers));
  const mcpServers = convertMcpServers(isRecord(mcpRaw) && isRecord(mcpRaw.mcpServers) ? mcpRaw.mcpServers : mcpRaw);

  const skills = await discoverSkills([{ dir: join(dir, "skills"), origin: `plugin:${name}` }]);

  const payload: PluginPayload = { kind: "plugin", name, version, dir, skillDirs: skills.map((skill) => skill.dir) };
  if (hooks) payload.hooks = hooks;
  if (mcpServers) payload.mcpServers = mcpServers;
  return payload;
}

async function scanPlugins(claudeDir: string, settings: Record<string, unknown>): Promise<ScannedItem[]> {
  if (!isRecord(settings.enabledPlugins)) return [];
  const installed = await readJsonRecord(join(claudeDir, "plugins", "installed_plugins.json"));
  const installedPlugins = isRecord(installed?.plugins) ? installed.plugins : undefined;
  const scanned: ScannedItem[] = [];
  for (const [key, enabled] of Object.entries(settings.enabledPlugins)) {
    if (enabled !== true) continue;
    const at = key.lastIndexOf("@");
    const name = at > 0 ? key.slice(0, at) : key;
    const market = at > 0 ? key.slice(at + 1) : undefined;
    const id = `plugin:${key}`;
    const location = await findPlugin(claudeDir, installedPlugins, key, name, market);
    if (!location) {
      scanned.push(notImportable(id, "plugin", name, key, PLUGIN_NOT_FOUND_REASON));
      continue;
    }
    scanned.push({
      item: { id, kind: "plugin", name, fingerprint: `${name}@${location.version}`, importable: true },
      read: () => readPluginPayload(name, location),
    });
  }
  return scanned;
}

// ---------- 룰북·스킬 ----------

type RulebookFile = { relPath: string; text: string };

/** 룰북 파일 경로 표기: `~/.claude` 안이면 그 기준 상대 경로, 홈 안이면 `~/…`, 그 밖은 절대 경로 */
function rulebookRelPath(file: string, claudeDir: string, homeDir: string): string {
  if (isInsideDir(file, claudeDir)) return relative(claudeDir, file).split("\\").join("/");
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
  context: { claudeDir: string; homeDir: string; seen: Set<string>; files: RulebookFile[] },
): Promise<void> {
  if (depth >= MAX_IMPORT_DEPTH) return;
  for (const spec of findImportSpecs(text)) {
    const file = importTarget(spec, baseDir, context.homeDir);
    if (context.seen.has(file)) continue;
    const content = await readTextOrWarn(file);
    if (content === undefined) continue;
    context.seen.add(file);
    context.files.push({ relPath: rulebookRelPath(file, context.claudeDir, context.homeDir), text: content });
    await collectRulebookFiles(content, dirname(file), depth + 1, context);
  }
}

async function scanRulebook(claudeDir: string, homeDir: string): Promise<ScannedItem[]> {
  const rulebookPath = join(claudeDir, "CLAUDE.md");
  const text = await readTextOrWarn(rulebookPath);
  if (text === undefined) return [];
  const files: RulebookFile[] = [];
  await collectRulebookFiles(text, claudeDir, 0, { claudeDir, homeDir, seen: new Set([rulebookPath]), files });
  const payload: ImportPayload = { kind: "rulebook", text, files };
  return [
    {
      // 지문은 룰북과 참조 파일 전부(R55): 참조 파일만 바뀌어도 바뀜으로 잡는다
      item: { id: "rulebook", kind: "rulebook", name: "CLAUDE.md", fingerprint: fingerprintJson({ text, files }), importable: true },
      read: async () => payload,
    },
  ];
}

async function scanSkills(claudeDir: string): Promise<ScannedItem[]> {
  const skills = await discoverSkills([{ dir: join(claudeDir, "skills"), origin: "claude-code" }]);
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

// ---------- 세션 ----------

async function scanSessions(claudeDir: string, key: string): Promise<ScannedItem[]> {
  const dir = join(claudeDir, "projects", key);
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  const found: { scanned: ScannedItem; mtimeMs: number }[] = [];
  for (const fileName of names.filter((candidate) => candidate.endsWith(".jsonl"))) {
    const file = join(dir, fileName);
    let info;
    try {
      info = await stat(file);
    } catch {
      continue;
    }
    if (!info.isFile() || (await firstEntrypoint(file)) !== CLI_ENTRYPOINT) continue;
    const sessionId = fileName.slice(0, -".jsonl".length);
    const payload: ImportPayload = { kind: "session", sessionId, file };
    found.push({
      scanned: {
        item: {
          id: `${SESSION_ID_PREFIX}${key}/${sessionId}`,
          kind: "session",
          name: sessionId,
          fingerprint: fingerprintJson({ size: info.size, mtimeMs: info.mtimeMs }),
          importable: true,
        },
        read: async () => payload,
      },
      mtimeMs: info.mtimeMs,
    });
  }
  // 최신순
  return found.sort((a, b) => b.mtimeMs - a.mtimeMs).map((entry) => entry.scanned);
}

// ---------- 어댑터 ----------

export function createClaudeCodeSource(options: { homeDir: string }): ClaudeCodeSource {
  const homeDir = options.homeDir;
  const claudeDir = join(homeDir, ".claude");

  async function scanAll(): Promise<ScannedItem[]> {
    if (!(await isDirectory(claudeDir))) return [];
    const settings = (await readJsonRecord(join(claudeDir, "settings.json"))) ?? {};
    const claudeJson = await readJsonRecord(join(homeDir, ".claude.json"));
    return [
      ...(await scanRulebook(claudeDir, homeDir)),
      ...(await scanSkills(claudeDir)),
      ...scanMcp(claudeJson),
      ...scanHooks(settings),
      ...scanPermissions(settings),
      ...(await scanPlugins(claudeDir, settings)),
    ];
  }

  async function scanFor(itemId: string): Promise<ScannedItem[]> {
    if (!itemId.startsWith(SESSION_ID_PREFIX)) return scanAll();
    const key = itemId.slice(SESSION_ID_PREFIX.length).split("/")[0] ?? "";
    return scanSessions(claudeDir, key);
  }

  return {
    id: "claude-code",
    label: "Claude Code",

    async detect(): Promise<DetectResult> {
      return (await isDirectory(claudeDir)) ? { installed: true, configDir: claudeDir } : { installed: false };
    },

    async listItems(): Promise<SourceItem[]> {
      return (await scanAll()).map((scanned) => scanned.item);
    },

    async readItem(itemId: string): Promise<ImportPayload> {
      const scanned = (await scanFor(itemId)).find((candidate) => candidate.item.id === itemId);
      if (!scanned) throw new Error(`Claude Code에 "${itemId}" 항목이 없습니다`);
      if (!scanned.read) throw new Error(`"${itemId}" 항목은 가져올 수 없습니다: ${scanned.item.reason ?? ""}`);
      return scanned.read();
    },

    async listSessions(cwd: string): Promise<SourceItem[]> {
      return (await scanSessions(claudeDir, projectKey(cwd))).map((scanned) => scanned.item);
    },
  };
}
