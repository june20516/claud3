/**
 * `/import`에서 둘 다 바뀐 항목의 diff 요약 (spec 2 4절 흐름 3, R81): 앱 쪽 값과 소스 쪽 값을 종류별로 나란히 보인다.
 * MCP·훅은 명령, 권한은 규칙 차이, 스킬·플러그인은 파일 차이, 룰북은 줄 수.
 */
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { locateHookGroup, readPermissionSnapshot, type AppSettingsAccess } from "./harness/import/status.js";
import type { ImportPayload } from "./harness/import/types.js";
import type { McpServerSpec } from "./harness/runner.js";
import type { HarnessStore } from "./harness/store/store.js";
import type { HookCommandSpec, HookMatcherGroup, RuleLists, SourceRecord } from "./harness/store/types.js";

/** 목록마다 보일 최대 개수 */
const LIST_LIMIT = 5;
/** 한 값(명령 등)의 최대 글자 수 */
const TEXT_LIMIT = 120;
const RULE_KEYS = ["allow", "ask", "deny"] as const;

function clip(text: string): string {
  return text.length > TEXT_LIMIT ? `${text.slice(0, TEXT_LIMIT)}…` : text;
}

function listText(values: string[]): string {
  const shown = values.slice(0, LIST_LIMIT).join(", ");
  return values.length > LIST_LIMIT ? `${shown} 외 ${values.length - LIST_LIMIT}개` : shown;
}

export function hookText(hook: HookCommandSpec): string {
  return [hook.command, ...(hook.args ?? [])].join(" ");
}

export function serverText(server: McpServerSpec): string {
  return "url" in server ? server.url : [server.command, ...(server.args ?? [])].join(" ");
}

/** `<이벤트> (<matcher>) → <명령>` 줄들 */
export function hookGroupLines(event: string, group: HookMatcherGroup): string[] {
  const matcher = group.matcher ? ` (${group.matcher})` : "";
  return group.hooks.map((hook) => clip(`${event}${matcher} → ${hookText(hook)}`));
}

function sideBySide(app: string[], source: string[]): string[] {
  const appLines = app.length > 0 ? app : ["(없음)"];
  return [...appLines.map((line) => `  앱: ${line}`), ...source.map((line) => `  소스: ${line}`)];
}

// ---------- 권한 ----------

function rulesMinus(from: RuleLists, minus: RuleLists): string[] {
  return RULE_KEYS.flatMap((key) => from[key].filter((rule) => !minus[key].includes(rule)).map((rule) => `${key} ${rule}`));
}

function keptRules(imported: RuleLists, app: RuleLists): RuleLists {
  return {
    allow: imported.allow.filter((rule) => app.allow.includes(rule)),
    ask: imported.ask.filter((rule) => app.ask.includes(rule)),
    deny: imported.deny.filter((rule) => app.deny.includes(rule)),
  };
}

async function permissionDiff(
  store: HarnessStore,
  appSettings: AppSettingsAccess,
  sourceId: string,
  payload: Extract<ImportPayload, { kind: "permission" }>,
): Promise<string[]> {
  const snapshot = await readPermissionSnapshot(store, sourceId);
  const imported: RuleLists = snapshot?.lists ?? { allow: [], ask: [], deny: [] };
  const app = await store.readPermissions();
  // 앱 쪽 값은 가져온 규칙 중 앱에 남은 것(앱 지문과 같은 기준)
  const kept = keptRules(imported, app);
  const lines: string[] = [];
  const onlySource = rulesMinus(payload.lists, kept);
  const onlyApp = rulesMinus(kept, payload.lists);
  const droppedInApp = rulesMinus(imported, kept);
  if (onlySource.length > 0) lines.push(`  소스에만: ${listText(onlySource)}`);
  if (onlyApp.length > 0) lines.push(`  앱에만: ${listText(onlyApp)}`);
  if (droppedInApp.length > 0) lines.push(`  앱에서 빠짐: ${listText(droppedInApp)}`);
  const appMode = await appSettings.readPermissionMode();
  if (appMode !== payload.defaultMode) {
    lines.push(`  기본 모드 — 앱: ${appMode ?? "(없음)"} · 소스: ${payload.defaultMode ?? "(없음)"}`);
  }
  return lines;
}

// ---------- 스킬·플러그인 폴더 ----------

/** 폴더 안 파일의 상대 경로들(링크는 따라간다, 순환 폴더는 한 번) */
async function listFiles(dir: string, prefix = "", seen = new Set<string>()): Promise<string[]> {
  if (seen.has(dir)) return [];
  seen.add(dir);
  const files: string[] = [];
  for (const name of (await readdir(dir)).sort()) {
    const path = join(dir, name);
    const relPath = prefix === "" ? name : `${prefix}/${name}`;
    let info;
    try {
      info = await stat(path);
    } catch {
      continue; // 깨진 링크
    }
    if (info.isDirectory()) files.push(...(await listFiles(path, relPath, seen)));
    else if (info.isFile()) files.push(relPath);
  }
  return files;
}

async function sameContent(a: string, b: string): Promise<boolean> {
  const [left, right] = await Promise.all([readFile(a), readFile(b)]);
  return left.equals(right);
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

/** 앱 폴더가 없을 때: MCP·훅처럼 앱 쪽을 `(없음)`으로 */
async function missingAppDir(sourceDir: string): Promise<string[]> {
  return sideBySide([], [`파일 ${(await listFiles(sourceDir)).length}개`]);
}

/** 경로 구분자가 없고 `.`·`..`가 아닌 이름(apply.ts `assertPlainName`과 같은 검사) */
function isPlainName(value: string): boolean {
  return value !== "" && value !== "." && value !== ".." && !/[\\/]/.test(value);
}

/** appDir이 undefined면 앱 쪽 폴더가 없는 것으로 본다 */
async function dirDiff(appDir: string | undefined, sourceDir: string): Promise<string[]> {
  if (appDir === undefined) return missingAppDir(sourceDir);
  let appFiles: string[];
  try {
    appFiles = await listFiles(appDir);
  } catch (error) {
    if (isMissing(error)) return missingAppDir(sourceDir);
    return ["  앱 쪽 폴더를 읽지 못했습니다"];
  }
  const sourceFiles = await listFiles(sourceDir);
  const changed: string[] = [];
  for (const file of appFiles.filter((candidate) => sourceFiles.includes(candidate))) {
    if (!(await sameContent(join(appDir, file), join(sourceDir, file)))) changed.push(file);
  }
  const onlyApp = appFiles.filter((file) => !sourceFiles.includes(file));
  const onlySource = sourceFiles.filter((file) => !appFiles.includes(file));
  const lines: string[] = [];
  if (changed.length > 0) lines.push(`  내용이 다른 파일: ${listText(changed)}`);
  if (onlyApp.length > 0) lines.push(`  앱에만: ${listText(onlyApp)}`);
  if (onlySource.length > 0) lines.push(`  소스에만: ${listText(onlySource)}`);
  lines.push(`  파일 수 — 앱: ${appFiles.length} · 소스: ${sourceFiles.length}`);
  return lines;
}

// ---------- 종류별 ----------

export interface BothChangedDiffParams {
  store: HarnessStore;
  appSettings: AppSettingsAccess;
  /** 이 항목의 기록(앱 쪽 항목을 찾는다) */
  record: SourceRecord;
  /** 소스의 지금 값 */
  payload: ImportPayload;
}

/** 앱 쪽과 소스 쪽을 나란히 보이는 줄들(들여쓰기 두 칸). 앱 쪽을 읽지 못하면 그 사실을 한 줄로 */
export async function bothChangedDiff({ store, appSettings, record, payload }: BothChangedDiffParams): Promise<string[]> {
  try {
    switch (payload.kind) {
      case "mcp": {
        const app = (await store.readMcp()).mcpServers[record.name];
        return sideBySide(app ? [clip(serverText(app))] : [], [clip(serverText(payload.server))]);
      }
      case "hook": {
        const file = await store.readHooks();
        const found = locateHookGroup(file, record.name);
        const group = found ? file.hooks[found.event]?.[found.index] : undefined;
        const app = found && group ? hookGroupLines(found.event, group) : [];
        return sideBySide(app, hookGroupLines(payload.event, payload.group));
      }
      case "permission":
        return await permissionDiff(store, appSettings, record.source, payload);
      case "skill":
        return await dirDiff(isPlainName(record.name) ? join(store.paths.skillsDir, record.name) : undefined, payload.dir);
      case "plugin":
        // 복사본 이름이 폴더 이름으로 쓸 수 없으면 vendor 밖을 읽지 않게 앱 쪽을 없는 것으로 본다
        return await dirDiff(
          isPlainName(record.appFingerprint) ? join(store.paths.vendorDir, record.appFingerprint) : undefined,
          payload.dir,
        );
      case "rulebook": {
        const lineCount = (text: string) => (text === "" ? 0 : text.replace(/\n$/, "").split("\n").length);
        return [`  줄 수 — 앱: ${lineCount(await store.readRulebook())} · 소스: ${lineCount(payload.text)}`];
      }
      case "session":
        return [];
    }
  } catch (error) {
    return [`  앱 쪽 값을 읽지 못했습니다: ${error instanceof Error ? error.message : String(error)}`];
  }
}
