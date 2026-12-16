/** 가져오기 엔진 테스트용 가짜 소스·앱 설정과 항목 만들기 도우미 */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { AppSettingsAccess } from "../src/harness/import/status.js";
import { hookItemName } from "../src/harness/config/resolve.js";
import { fingerprintDir, fingerprintJson } from "../src/harness/import/fingerprint.js";
import type { ImportPayload, ImportSource, SourceItem } from "../src/harness/import/types.js";
import type { SelectablePermissionMode } from "../src/permissionModes.js";
import type { HookEventName, HookMatcherGroup, RuleLists } from "../src/harness/store/types.js";
import type { McpServerSpec } from "../src/harness/runner.js";

export interface FakeEntry {
  item: SourceItem;
  payload?: ImportPayload;
}

export interface FakeSource extends ImportSource {
  entries: FakeEntry[];
  /** 값이 있으면 listItems가 이 글로 던진다 */
  failWith?: string;
}

export function fakeSource(id: string, configDir: string, entries: FakeEntry[] = []): FakeSource {
  const source: FakeSource = {
    id,
    label: `가짜 ${id}`,
    entries,
    async detect() {
      return { installed: true, configDir };
    },
    async listItems() {
      if (source.failWith !== undefined) throw new Error(source.failWith);
      return source.entries.map((entry) => entry.item);
    },
    async readItem(itemId) {
      const entry = source.entries.find((candidate) => candidate.item.id === itemId);
      if (!entry) throw new Error(`없는 항목: ${itemId}`);
      if (!entry.payload) throw new Error(`가져올 수 없는 항목: ${itemId}`);
      return entry.payload;
    },
  };
  return source;
}

/** 소스 항목 하나를 이름으로 바꿔 넣거나 더한다 */
export function putEntry(source: FakeSource, entry: FakeEntry): void {
  const index = source.entries.findIndex((candidate) => candidate.item.name === entry.item.name);
  if (index >= 0) source.entries[index] = entry;
  else source.entries.push(entry);
}

export function memorySettings(mode?: SelectablePermissionMode): AppSettingsAccess & { mode?: SelectablePermissionMode } {
  const settings: AppSettingsAccess & { mode?: SelectablePermissionMode } = {
    async readPermissionMode() {
      return settings.mode;
    },
    async writePermissionMode(next) {
      settings.mode = next;
    },
  };
  if (mode !== undefined) settings.mode = mode;
  return settings;
}

export async function put(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
}

export async function skillEntry(dir: string, name: string): Promise<FakeEntry> {
  return {
    item: { id: `skill:${name}`, kind: "skill", name, fingerprint: await fingerprintDir(dir), importable: true },
    payload: { kind: "skill", name, dir },
  };
}

export function mcpEntry(name: string, server: McpServerSpec): FakeEntry {
  return {
    item: { id: `mcp:${name}`, kind: "mcp", name, fingerprint: fingerprintJson(server), importable: true },
    payload: { kind: "mcp", name, server },
  };
}

export function hookEntry(event: HookEventName, group: HookMatcherGroup): FakeEntry {
  const name = hookItemName(event, group);
  return {
    item: { id: `hook:${name}`, kind: "hook", name, fingerprint: fingerprintJson({ event, group }), importable: true },
    payload: { kind: "hook", event, group },
  };
}

export function permissionEntry(lists: RuleLists, defaultMode?: SelectablePermissionMode): FakeEntry {
  return {
    item: {
      id: "permission",
      kind: "permission",
      name: "permissions",
      fingerprint: fingerprintJson({ lists, defaultMode: defaultMode ?? null }),
      importable: true,
    },
    payload: defaultMode ? { kind: "permission", lists, defaultMode } : { kind: "permission", lists },
  };
}

export function rulebookEntry(text: string, files: { relPath: string; text: string }[] = []): FakeEntry {
  return {
    item: { id: "rulebook", kind: "rulebook", name: "CLAUDE.md", fingerprint: fingerprintJson({ text, files }), importable: true },
    payload: { kind: "rulebook", text, files },
  };
}

export function pluginEntry(payload: Extract<ImportPayload, { kind: "plugin" }>): FakeEntry {
  return {
    item: {
      id: `plugin:${payload.name}@market`,
      kind: "plugin",
      name: payload.name,
      fingerprint: `${payload.name}@${payload.version}`,
      importable: true,
    },
    payload,
  };
}

export function unsupportedEntry(name: string): FakeEntry {
  return {
    item: { id: `hook:${name}`, kind: "hook", name, fingerprint: fingerprintJson(name), importable: false, reason: "지원하지 않는 훅 종류" },
  };
}
