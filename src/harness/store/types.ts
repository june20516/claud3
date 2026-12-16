import { isRecord } from "../guards.js";
import type { HookPoint } from "../hooks.js";
import type { McpServerSpec } from "../runner.js";
import type { Validated } from "./jsonFile.js";

/** 사용자 훅 이벤트 이름은 하네스 훅 지점과 같은 집합이다 */
export type HookEventName = HookPoint;

/** 키가 `HookPoint`와 같아야 컴파일된다. 지점이 늘면 여기서 빠진 것을 잡는다 */
const HOOK_EVENT_NAME_FLAGS: Record<HookEventName, true> = {
  UserPromptSubmit: true,
  PreToolUse: true,
  PostToolUse: true,
  PostToolUseFailure: true,
  Stop: true,
  SubagentStop: true,
  PreCompact: true,
  SessionStart: true,
  SessionEnd: true,
  Notification: true,
  PermissionRequest: true,
  StopFailure: true,
};
export const HOOK_EVENT_NAMES: readonly HookEventName[] = Object.keys(HOOK_EVENT_NAME_FLAGS) as HookEventName[];

export type ItemKind = "rulebook" | "skill" | "mcp" | "hook" | "permission" | "plugin";
const ITEM_KINDS: readonly ItemKind[] = ["rulebook", "skill", "mcp", "hook", "permission", "plugin"];

export interface McpFile {
  mcpServers: Record<string, McpServerSpec>;
}

export interface HookCommandSpec {
  type: "command";
  command: string;
  args?: string[];
  timeout?: number;
  onFailure?: "continue" | "block";
  async?: boolean;
}

export interface HookMatcherGroup {
  matcher?: string;
  /**
   * 가져온 그룹의 기록 이름(R68). 있으면 구성 해석·가져오기가 위치와 무관하게 이 이름으로 그룹을 가리킨다.
   * 없으면(직접 쓴 그룹) `hookGroupNames` 규칙으로 짓는다
   */
  name?: string;
  hooks: HookCommandSpec[];
}

export interface HooksFile {
  hooks: Partial<Record<HookEventName, HookMatcherGroup[]>>;
}

export interface RuleLists {
  allow: string[];
  ask: string[];
  deny: string[];
}

export type PermissionsFile = RuleLists & { newProjects: "ask" | "apply" };

export interface SourceRecord {
  kind: ItemKind;
  name: string;
  source: string;
  sourcePath: string;
  importedFingerprint: string;
  appFingerprint: string;
  disabled?: boolean;
  ignored?: { fingerprint: string };
}

export interface SourcesFile {
  /** 키는 `<source>:<item id>` */
  items: Record<string, SourceRecord>;
}

export interface ProjectSettings {
  trusted: boolean | null;
  applyGlobal: boolean | null;
  permissions: RuleLists;
}

export const EMPTY_MCP: McpFile = { mcpServers: {} };
export const EMPTY_HOOKS: HooksFile = { hooks: {} };
export const EMPTY_PERMISSIONS: PermissionsFile = { allow: [], ask: [], deny: [], newProjects: "ask" };
export const EMPTY_SOURCES: SourcesFile = { items: {} };
export const EMPTY_PROJECT: ProjectSettings = {
  trusted: null,
  applyGlobal: null,
  permissions: { allow: [], ask: [], deny: [] },
};

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function stringList(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every(isString) ? [...value] : undefined;
}

function stringMap(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) return undefined;
  const result: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (!isString(item)) return undefined;
    result[key] = item;
  }
  return result;
}

function parseMcpServer(value: unknown): McpServerSpec | undefined {
  if (!isRecord(value)) return undefined;
  if (value.type === "sse" || value.type === "http") {
    if (!isString(value.url)) return undefined;
    const headers = value.headers === undefined ? undefined : stringMap(value.headers);
    if (value.headers !== undefined && !headers) return undefined;
    return headers ? { type: value.type, url: value.url, headers } : { type: value.type, url: value.url };
  }
  if (value.type !== undefined && value.type !== "stdio") return undefined;
  if (!isString(value.command)) return undefined;
  const spec: McpServerSpec = { command: value.command };
  if (value.type === "stdio") spec.type = "stdio";
  if (value.args !== undefined) {
    const args = stringList(value.args);
    if (!args) return undefined;
    spec.args = args;
  }
  if (value.env !== undefined) {
    const env = stringMap(value.env);
    if (!env) return undefined;
    spec.env = env;
  }
  return spec;
}

export function validateMcpFile(value: unknown): Validated<McpFile> | undefined {
  if (!isRecord(value) || !isRecord(value.mcpServers)) return undefined;
  const mcpServers: Record<string, McpServerSpec> = {};
  const warnings: string[] = [];
  for (const [name, raw] of Object.entries(value.mcpServers)) {
    const spec = parseMcpServer(raw);
    if (spec) mcpServers[name] = spec;
    else warnings.push(`mcp.json의 "${name}" 서버는 모양이 맞지 않아 뺍니다`);
  }
  return { value: { mcpServers }, warnings };
}

function parseHookCommand(value: unknown): HookCommandSpec | undefined {
  if (!isRecord(value) || value.type !== "command" || !isString(value.command)) return undefined;
  const spec: HookCommandSpec = { type: "command", command: value.command };
  if (value.args !== undefined) {
    const args = stringList(value.args);
    if (!args) return undefined;
    spec.args = args;
  }
  if (value.timeout !== undefined) {
    if (typeof value.timeout !== "number" || !Number.isFinite(value.timeout) || value.timeout <= 0) return undefined;
    spec.timeout = value.timeout;
  }
  if (value.onFailure !== undefined) {
    if (value.onFailure !== "continue" && value.onFailure !== "block") return undefined;
    spec.onFailure = value.onFailure;
  }
  if (value.async !== undefined) {
    if (typeof value.async !== "boolean") return undefined;
    spec.async = value.async;
  }
  return spec;
}

export function validateHooksFile(value: unknown): Validated<HooksFile> | undefined {
  if (!isRecord(value) || !isRecord(value.hooks)) return undefined;
  const hooks: HooksFile["hooks"] = {};
  const warnings: string[] = [];
  for (const [event, rawGroups] of Object.entries(value.hooks)) {
    const name = HOOK_EVENT_NAMES.find((candidate) => candidate === event);
    if (!name) {
      warnings.push(`hooks.json의 모르는 이벤트 "${event}"를 뺍니다`);
      continue;
    }
    if (!Array.isArray(rawGroups)) {
      warnings.push(`hooks.json의 "${event}"는 배열이 아니라 뺍니다`);
      continue;
    }
    const groups: HookMatcherGroup[] = [];
    for (const rawGroup of rawGroups) {
      if (
        !isRecord(rawGroup) ||
        !Array.isArray(rawGroup.hooks) ||
        (rawGroup.matcher !== undefined && !isString(rawGroup.matcher)) ||
        (rawGroup.name !== undefined && !isString(rawGroup.name))
      ) {
        warnings.push(`hooks.json의 "${event}" 그룹 하나는 모양이 맞지 않아 뺍니다`);
        continue;
      }
      const commands: HookCommandSpec[] = [];
      for (const rawCommand of rawGroup.hooks) {
        const command = parseHookCommand(rawCommand);
        if (command) commands.push(command);
        else warnings.push(`hooks.json의 "${event}" 훅 하나는 지원하지 않는 모양이라 뺍니다`);
      }
      if (commands.length === 0) continue;
      const group: HookMatcherGroup = { hooks: commands };
      if (isString(rawGroup.matcher)) group.matcher = rawGroup.matcher;
      if (isString(rawGroup.name)) group.name = rawGroup.name;
      groups.push(group);
    }
    if (groups.length > 0) hooks[name] = groups;
  }
  return { value: { hooks }, warnings };
}

export function parseRuleLists(value: Record<string, unknown>, label: string, warnings: string[]): RuleLists {
  const lists: RuleLists = { allow: [], ask: [], deny: [] };
  for (const key of ["allow", "ask", "deny"] as const) {
    const raw = value[key];
    if (raw === undefined) continue;
    const list = stringList(raw);
    if (list) lists[key] = list;
    else warnings.push(`${label}의 "${key}"는 글 목록이 아니라 비어 있는 것으로 봅니다`);
  }
  return lists;
}

export function validatePermissionsFile(value: unknown): Validated<PermissionsFile> | undefined {
  if (!isRecord(value)) return undefined;
  const warnings: string[] = [];
  const lists = parseRuleLists(value, "permissions.json", warnings);
  let newProjects: PermissionsFile["newProjects"] = "ask";
  if (value.newProjects === "apply" || value.newProjects === "ask") {
    newProjects = value.newProjects;
  } else if (value.newProjects !== undefined) {
    warnings.push(`permissions.json의 "newProjects"는 ask나 apply여야 해서 ask로 봅니다`);
  }
  return { value: { ...lists, newProjects }, warnings };
}

function parseSourceRecord(value: unknown): SourceRecord | undefined {
  if (!isRecord(value)) return undefined;
  const kind = ITEM_KINDS.find((candidate) => candidate === value.kind);
  if (
    !kind ||
    !isString(value.name) ||
    !isString(value.source) ||
    !isString(value.sourcePath) ||
    !isString(value.importedFingerprint) ||
    !isString(value.appFingerprint)
  ) {
    return undefined;
  }
  const record: SourceRecord = {
    kind,
    name: value.name,
    source: value.source,
    sourcePath: value.sourcePath,
    importedFingerprint: value.importedFingerprint,
    appFingerprint: value.appFingerprint,
  };
  if (typeof value.disabled === "boolean") record.disabled = value.disabled;
  if (isRecord(value.ignored) && isString(value.ignored.fingerprint)) {
    record.ignored = { fingerprint: value.ignored.fingerprint };
  }
  return record;
}

export function validateSourcesFile(value: unknown): Validated<SourcesFile> | undefined {
  if (!isRecord(value) || !isRecord(value.items)) return undefined;
  const items: Record<string, SourceRecord> = {};
  const warnings: string[] = [];
  for (const [key, raw] of Object.entries(value.items)) {
    const record = parseSourceRecord(raw);
    if (record) items[key] = record;
    else warnings.push(`sources.json의 "${key}" 항목은 모양이 맞지 않아 뺍니다`);
  }
  return { value: { items }, warnings };
}

function triState(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

export function validateProjectSettings(value: unknown): Validated<ProjectSettings> | undefined {
  if (!isRecord(value)) return undefined;
  const warnings: string[] = [];
  const permissions = isRecord(value.permissions)
    ? parseRuleLists(value.permissions, "프로젝트 설정의 permissions", warnings)
    : { allow: [], ask: [], deny: [] };
  return {
    value: { trusted: triState(value.trusted), applyGlobal: triState(value.applyGlobal), permissions },
    warnings,
  };
}
