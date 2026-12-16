/**
 * 앱이 SDK로 만든 예전 세션(`~/.claude/projects/<프로젝트>/<세션 id>.jsonl`, entrypoint `sdk-ts`)을
 * 하네스 기록으로 옮긴다 (spec 9절). SDK 파일은 읽기만 하고, 쓰는 곳은 `<configDir>/sessions` 아래뿐이다.
 * SDK 메시지 해석은 SDK 타입 없이 unknown을 좁혀서 한다 (하네스는 SDK를 import하지 않는다).
 */
import { createReadStream } from "node:fs";
import { readdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { type HeldLock, LockUnavailableError, withFileLock } from "../fileLock.js";
import { isRecord } from "../guards.js";
import type { OwnerCache, RecordStore, SessionRecord } from "./store.js";
import { TOOL_RESULT_MAX_CHARS, type RecordEntry, type RecordHeader } from "./types.js";

const SDK_ENTRYPOINT = "sdk-ts";
const RUNNER_ID = "claude-sdk";
const MARKS_FILE = ".migrated.json";
/** 옮기기 잠금: `<configDir>/sessions/.migrate.lock` */
const LOCK_BASE = ".migrate";
/** 서브에이전트 메시지에 agentId가 없을 때 붙이는 소속 */
const UNKNOWN_AGENT = "sidechain";
/** 서브에이전트를 부르는 도구. 하네스 실시간 기록처럼 tool_call·tool_result로 남기지 않는다. */
const AGENT_TOOL_NAMES: readonly string[] = ["Agent", "Task"];
/** 옛 getSessionMessages가 응답으로 보는 중단 알림 사용자 글의 앞부분 */
const INTERRUPT_PREFIXES: readonly string[] = ["[Request interrupted", "[Tool call did not complete", "[Tool call interrupted"];

/** 세션 하나를 옮기지 못했을 때 경고의 앞부분. 화면은 이것으로 실패 경고를 세어 한 줄로 줄인다. */
export const MIGRATE_FAILED_PREFIX = "이전 대화를 옮기지 못했어요";

export interface MigrateDeps {
  claudeProjectsDir: string;
  configDir: string;
  records: RecordStore;
  /** SDK 세션 id로 그 세션을 쓴 인격 이름을 찾는다. 없으면 undefined. */
  findPersona: (sessionId: string) => Promise<string | undefined>;
  onWarning: (message: string) => void;
  /** 옮기기 잠금을 기다리는 최대 시간(기본 3초). 테스트용. */
  lockWaitMs?: number;
}

/** 옮기기 본체가 쓰는 의존성(어느 SDK 파일을 볼지는 따로 정한다) */
type CoreDeps = Omit<MigrateDeps, "claudeProjectsDir">;

export interface MigrateResult {
  /** 새로 옮겼거나 새 줄을 이어 붙인 세션 수 */
  migrated: number;
  /** sdk-ts 세션 중 하네스가 주인인 것, 이미 옮겨 새 줄이 없는 것 */
  skipped: number;
  failed: number;
  /** 다른 쪽이 옮기기 잠금을 쥐고 있어 이번에는 아무것도 하지 않았다(화면이 알린다) */
  locked?: true;
}

/** 표시 파일에 세션마다 적는 값 */
interface Mark {
  /** 옮긴 SDK 파일의 마지막 uuid. 다음엔 그 다음 줄부터 이어 붙인다. */
  lastUuid: string;
  /** 옮기기가 기록에 마지막으로 쓴 항목 id. 기록의 마지막 항목이 이것과 다르면 하네스가 이어 쓴 것이다. */
  lastEntryId?: string;
  /** 하네스 기록의 cwd. 다시 읽지 않고 기록 파일이 있는지 볼 때 쓴다 */
  cwd?: string;
  /** 마지막으로 본 SDK 파일의 크기·수정 시각. 그대로면 다시 읽지 않는다 */
  sdkSize?: number;
  sdkMtimeMs?: number;
  /** 하네스가 이어 쓰기 시작한 기록. 더는 옮기지 않으므로 SDK 파일을 읽지 않는다 */
  harnessOwned?: true;
  /** `sdk-ts`가 아닌 세션(가져오기로 고른 CLI 세션)의 entrypoint. 시작 때 옮기기는 이 세션을 건드리지 않는다 */
  entrypoint?: string;
}

/** 표시 파일 `<configDir>/sessions/.migrated.json`의 모양 */
interface MarksFile {
  files: Record<string, Mark>;
  /** 하네스 기록 파일별 SDK 세션 id 캐시 (`RecordStore.findBySdkSessionId`) */
  owners?: OwnerCache;
}

type SdkLine = Record<string, unknown>;
type ContentEntry = Extract<RecordEntry, { id: string }>;

type Outcome =
  | { kind: "migrated"; mark: Mark }
  /** mark가 있으면 표시를 그 값으로 바꾼다(캐시 갱신) */
  | { kind: "skipped"; mark?: Mark }
  | { kind: "failed"; reason: string }
  /** 표시는 있는데 하네스 기록 파일이 없어졌다 */
  | { kind: "missing" };

class MigrateError extends Error {}

function stringField(value: Record<string, unknown>, key: string): string | undefined {
  const field = value[key];
  return typeof field === "string" ? field : undefined;
}

function sliceChars(text: string, max: number): string {
  return Array.from(text).slice(0, max).join("");
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function parseJson(line: string): SdkLine | undefined {
  try {
    const value: unknown = JSON.parse(line);
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

// ---------- SDK 파일 찾기·읽기 ----------

interface SdkFile {
  sessionId: string;
  path: string;
}

/** 프로젝트 폴더 바로 아래의 `.jsonl`만 (서브에이전트 기록 폴더는 보지 않는다) */
async function listSdkFiles(projectsDir: string): Promise<SdkFile[]> {
  let projects;
  try {
    projects = await readdir(projectsDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const files: SdkFile[] = [];
  for (const project of projects.filter((entry) => entry.isDirectory())) {
    const projectDir = join(projectsDir, project.name);
    let names;
    try {
      names = await readdir(projectDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const name of names) {
      if (name.isFile() && name.name.endsWith(".jsonl")) {
        files.push({ sessionId: name.name.slice(0, -".jsonl".length), path: join(projectDir, name.name) });
      }
    }
  }
  return files;
}

/** 처음으로 entrypoint가 적힌 줄의 값. CLI 세션 파일을 통째로 읽지 않도록 거기서 멈춘다. */
export async function firstEntrypoint(path: string): Promise<string | undefined> {
  const stream = createReadStream(path, { encoding: "utf8" });
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      const parsed = parseJson(line);
      const entrypoint = parsed === undefined ? undefined : stringField(parsed, "entrypoint");
      if (entrypoint !== undefined) {
        return entrypoint;
      }
    }
    return undefined;
  } catch {
    return undefined;
  } finally {
    lines.close();
    stream.destroy();
  }
}

/**
 * 파일의 줄을 읽는다. 중간의 깨진 줄은 null로 자리를 남기고(건너뛰되 경고하려고),
 * 마지막 줄이 깨졌으면 SDK가 쓰는 중으로 보고 버린다(다음 시작에 다시 본다).
 */
async function readSdkLines(path: string): Promise<(SdkLine | null)[]> {
  const raw = await readFile(path, "utf8");
  const lines = raw
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => parseJson(line) ?? null);
  if (lines.at(-1) === null) {
    lines.pop();
  }
  return lines;
}

function readable(lines: (SdkLine | null)[]): SdkLine[] {
  return lines.filter((line): line is SdkLine => line !== null);
}

// ---------- SDK 줄 → 기록 항목 ----------

interface ContentBlock {
  type: string;
  [key: string]: unknown;
}

function contentOf(line: SdkLine): unknown {
  return isRecord(line.message) ? line.message.content : undefined;
}

function blocksOf(content: unknown): ContentBlock[] {
  if (!Array.isArray(content)) {
    return [];
  }
  return content.filter((block): block is ContentBlock => isRecord(block) && typeof block.type === "string");
}

function textOfBlocks(blocks: ContentBlock[], separator: string): string {
  return blocks
    .flatMap((block) => (block.type === "text" && typeof block.text === "string" ? [block.text] : []))
    .join(separator);
}

/** 사용자 글: 문자열 그대로, 블록이면 text 블록을 줄바꿈으로 잇는다 (sessionHistory의 userText와 같은 방식) */
function userTextOf(content: unknown): string {
  return typeof content === "string" ? content : textOfBlocks(blocksOf(content), "\n");
}

/**
 * 사람이 아닌 출처의 입력인지: 메타(isMeta), 압축 요약(isCompactSummary), 화면 기록 전용(isVisibleInTranscriptOnly),
 * origin.kind가 human이 아닌 하네스 주입(subagent 보고 peer, 작업 알림 task-notification 등).
 */
function isInjected(value: Record<string, unknown>): boolean {
  if (value.isMeta === true || value.isCompactSummary === true || value.isVisibleInTranscriptOnly === true) {
    return true;
  }
  return isRecord(value.origin) && value.origin.kind !== "human";
}

/** 서브에이전트 메시지의 소속. SDK가 적은 agentId, 없으면 "sidechain". 본 대화면 undefined. */
function agentOf(line: SdkLine): string | undefined {
  if (line.isSidechain !== true) {
    return undefined;
  }
  return stringField(line, "agentId") ?? UNKNOWN_AGENT;
}

/** 줄의 `attachment`가 queued_command(바쁠 때 쌓인 입력)면 그 객체 */
function queuedCommandOf(line: SdkLine): Record<string, unknown> | undefined {
  const { attachment } = line;
  return line.type === "attachment" && isRecord(attachment) && attachment.type === "queued_command" ? attachment : undefined;
}

// ---------- queued_command 전달 판단 (옛 getSessionMessages와 같은 규칙) ----------

/** 전달 키: delivery_id가 있으면 그것, 없으면 source_uuid (빈 값은 없는 것) */
function deliveryKeyOf(command: Record<string, unknown>): string | undefined {
  const deliveryId = stringField(command, "delivery_id");
  if (deliveryId !== undefined && deliveryId !== "") return `delivery:${deliveryId}`;
  const sourceUuid = stringField(command, "source_uuid");
  return sourceUuid !== undefined && sourceUuid !== "" ? `uuid:${sourceUuid}` : undefined;
}

/** `queue-operation` remove(absorbed_mid_turn) 기록으로 키마다 턴 중에 흡수된 횟수를 센다 */
function absorbedCounts(lines: SdkLine[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const line of lines) {
    if (line.type !== "queue-operation" || line.operation !== "remove" || line.reason !== "absorbed_mid_turn") continue;
    const deliveryId = stringField(line, "deliveryId");
    const commandUuid = stringField(line, "commandUuid");
    const key =
      deliveryId !== undefined && deliveryId !== ""
        ? `delivery:${deliveryId}`
        : commandUuid === undefined
          ? undefined
          : `uuid:${commandUuid}`;
    if (key !== undefined) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

function isInterruptText(text: unknown): boolean {
  return typeof text === "string" && INTERRUPT_PREFIXES.some((prefix) => text.startsWith(prefix));
}

/** 응답으로 치는 줄: assistant, 도구 결과를 담은 사용자 줄, 중단 알림 */
function isReplyLine(line: SdkLine): boolean {
  if (line.type === "assistant") return true;
  if (line.type !== "user") return false;
  const content = contentOf(line);
  if (typeof content === "string") return isInterruptText(content);
  const blocks = blocksOf(content);
  const hasParent = typeof line.parentUuid === "string" && line.parentUuid !== "";
  if (hasParent && blocks.some((block) => block.type === "tool_result")) return true;
  return (
    blocks.length > 0 &&
    blocks.every((block) => isInterruptText(block.type === "text" ? block.text : block.is_error === true ? block.content : undefined))
  );
}

/** 사람의 새 입력으로 치는 줄 */
function isPromptLine(line: SdkLine): boolean {
  return line.type === "user" && line.isMeta !== true && line.isCompactSummary !== true;
}

/**
 * 모델에 전달된 queued_command 줄의 uuid. 옛 getSessionMessages처럼
 * 1) 같은 키의 absorbed_mid_turn 기록이 N번 있으면 그 키의 마지막 N개 사본만(source_uuid 키는 사본 내용이 서로 다르면 이 판단을 하지 않음),
 * 2) 아니면 뒤따르는 첫 응답·입력 줄이 응답이면 전달된 것, 사람 입력이면 아닌 것, 뒤에 아무 메시지도 없으면(끝에 남은 첨부) 전달된 것.
 */
function deliveredQueuedUuids(allLines: SdkLine[]): Set<string> {
  const lines = allLines.filter((line) => line.isSidechain !== true);
  const counts = absorbedCounts(lines);
  const decided = new Map<number, boolean>();
  const copies = new Map<string, { indexes: number[]; contents: Set<string> }>();
  lines.forEach((line, index) => {
    const command = queuedCommandOf(line);
    const key = command === undefined ? undefined : deliveryKeyOf(command);
    if (key === undefined) return;
    const group = copies.get(key) ?? { indexes: [], contents: new Set<string>() };
    group.indexes.push(index);
    group.contents.add(JSON.stringify(line.attachment));
    copies.set(key, group);
  });
  for (const [key, { indexes, contents }] of copies) {
    const mixed = key.startsWith("uuid:") && contents.size > 1;
    const count = mixed ? 0 : (counts.get(key) ?? 0);
    if (count === 0) continue;
    indexes.forEach((index, order) => decided.set(index, order >= indexes.length - count));
  }

  const delivered = new Set<string>();
  let next: "reply" | "prompt" | undefined;
  for (let index = lines.length - 1; index >= 0; index--) {
    const line = lines[index];
    if (line === undefined) continue;
    const uuid = stringField(line, "uuid");
    if (queuedCommandOf(line) !== undefined && uuid !== undefined) {
      const isDelivered = decided.get(index) ?? next !== "prompt";
      if (isDelivered) delivered.add(uuid);
    }
    if (isReplyLine(line)) next = "reply";
    else if (isPromptLine(line)) next = "prompt";
  }
  return delivered;
}

/** 파일 전체에서 서브에이전트를 부른 도구의 tool_use id */
function agentToolIdsOf(lines: SdkLine[]): Set<string> {
  const ids = new Set<string>();
  for (const line of lines) {
    if (line.type !== "assistant") continue;
    for (const block of blocksOf(contentOf(line))) {
      if (block.type === "tool_use" && typeof block.id === "string" && AGENT_TOOL_NAMES.includes(String(block.name))) {
        ids.add(block.id);
      }
    }
  }
  return ids;
}

function withAgent<T extends ContentEntry>(entry: T, agentId: string | undefined): T {
  return agentId === undefined ? entry : { ...entry, agentId };
}

interface EntryBase {
  id: string;
  at: string;
}

function assistantEntries(line: SdkLine, base: EntryBase, agentId: string | undefined): ContentEntry[] {
  const blocks = blocksOf(contentOf(line));
  const entries: ContentEntry[] = [];
  const text = textOfBlocks(blocks, "\n\n");
  if (text.trim() !== "") {
    entries.push(withAgent({ type: "assistant", ...base, text }, agentId));
  }
  for (const block of blocks) {
    const isTool = block.type === "tool_use" && typeof block.id === "string" && typeof block.name === "string";
    if (isTool && !AGENT_TOOL_NAMES.includes(String(block.name))) {
      const call = { type: "tool_call" as const, ...base, toolUseId: String(block.id), name: String(block.name), input: block.input ?? {} };
      entries.push(withAgent(call, agentId));
    }
  }
  return entries;
}

function userEntries(line: SdkLine, base: EntryBase, agentId: string | undefined, agentToolIds: Set<string>): ContentEntry[] {
  const content = contentOf(line);
  const entries: ContentEntry[] = [];
  for (const block of blocksOf(content)) {
    if (block.type !== "tool_result" || typeof block.tool_use_id !== "string" || agentToolIds.has(block.tool_use_id)) {
      continue;
    }
    const result = {
      type: "tool_result" as const,
      ...base,
      toolUseId: block.tool_use_id,
      isError: block.is_error === true,
      text: sliceChars(userTextOf(block.content), TOOL_RESULT_MAX_CHARS),
    };
    entries.push(withAgent(result, agentId));
  }
  // 서브에이전트가 받은 지시는 하네스 세션도 기록하지 않는다.
  const text = userTextOf(content);
  if (agentId === undefined && text.trim() !== "") {
    entries.push({ type: "user", ...base, text, source: isInjected(line) ? "injected" : "human" });
  }
  return entries;
}

function compactEntries(line: SdkLine, base: EntryBase): ContentEntry[] {
  const metadata = line.compactMetadata;
  if (line.subtype !== "compact_boundary" || !isRecord(metadata)) {
    return [];
  }
  const { trigger, preTokens, postTokens } = metadata;
  if ((trigger !== "manual" && trigger !== "auto") || typeof preTokens !== "number") {
    return [];
  }
  return [{ type: "compact", ...base, trigger, preTokens, ...(typeof postTokens === "number" ? { postTokens } : {}) }];
}

/** queued_command는 옛 getSessionMessages처럼 user 메시지로 본다. 메타·origin 규칙은 첨부 쪽 값으로. */
function queuedCommandEntries(command: Record<string, unknown>, base: EntryBase): ContentEntry[] {
  const { prompt } = command;
  if (typeof prompt !== "string" && !Array.isArray(prompt)) {
    return [];
  }
  const text = userTextOf(prompt);
  return text.trim() === "" ? [] : [{ type: "user", ...base, text, source: isInjected(command) ? "injected" : "human" }];
}

/**
 * SDK 줄 하나를 기록 항목들로 바꾼다. 생각·첨부·대기열 같은 줄은 항목이 없다.
 * 한 줄이 여러 항목이 되면 줄의 id는 마지막 항목에, 앞 항목에는 `<id>:<순번>`을 준다.
 * 기억 커서(SDK uuid)가 그 줄의 마지막 항목을 가리켜야 다음 구간이 같은 경계에서 시작하기 때문이다.
 * queued_command는 id가 source_uuid이고, 줄 uuid가 다르면 그 항목의 aliases에 둔다.
 */
function entriesOfSdkLine(line: SdkLine, at: string, context: LineContext): ContentEntry[] {
  const uuid = stringField(line, "uuid");
  if (uuid === undefined) {
    return [];
  }
  const queued = queuedCommandOf(line);
  // 옛 getSessionMessages처럼 빈 source_uuid는 없는 것으로 본다
  const sourceUuid = queued === undefined ? undefined : stringField(queued, "source_uuid");
  const lineId = sourceUuid === undefined || sourceUuid === "" ? uuid : sourceUuid;
  const base = { id: lineId, at };
  const agentId = agentOf(line);
  let entries: ContentEntry[];
  if (queued !== undefined) {
    // 전달되지 않은 입력은 대화에 없던 것이다(옛 getSessionMessages도 보이지 않음)
    entries = context.deliveredQueued.has(uuid) ? queuedCommandEntries(queued, base) : [];
  } else if (line.type === "assistant") {
    entries = assistantEntries(line, base, agentId);
  } else if (line.type === "user") {
    entries = userEntries(line, base, agentId, context.agentToolIds);
  } else if (line.type === "system") {
    entries = compactEntries(line, base);
  } else {
    entries = [];
  }
  const lastIndex = entries.length - 1;
  return entries.map((entry, index) => {
    if (index !== lastIndex) {
      return { ...entry, id: `${lineId}:${index}` };
    }
    return lineId === uuid ? entry : { ...entry, aliases: [uuid] };
  });
}

/** 항목이 없을 때 uuid를 aliases로 남길 줄: 본 대화의 user·assistant 메시지와 queued_command (옛 기억 커서가 될 수 있던 줄) */
function isAliasCandidate(line: SdkLine): boolean {
  if (queuedCommandOf(line) !== undefined) {
    return true;
  }
  return (line.type === "user" || line.type === "assistant") && agentOf(line) === undefined;
}

function addAliases(entry: ContentEntry, aliases: string[]): void {
  entry.aliases = [...(entry.aliases ?? []), ...aliases];
}

function idsOfEntry(entry: RecordEntry): string[] {
  return "id" in entry ? [entry.id, ...(entry.aliases ?? [])] : [];
}

/** 파일 전체를 보고 정하는 줄 해석 정보 */
interface LineContext {
  agentToolIds: Set<string>;
  /** 모델에 전달된 queued_command 줄의 uuid */
  deliveredQueued: Set<string>;
}

interface ConvertContext extends LineContext {
  /** 이미 쓴 항목 id·aliases. 같은 id가 다시 나오면(중복 queued_command 등) 새 항목을 만들지 않는다. */
  usedIds: Set<string>;
}

function lineContextOf(lines: SdkLine[]): LineContext {
  return { agentToolIds: agentToolIdsOf(lines), deliveredQueued: deliveredQueuedUuids(lines) };
}

/**
 * SDK 줄들을 항목으로 바꾼다. 항목이 생기지 않는 줄(생각만 있는 줄 등)의 uuid는 직전 항목의 aliases에,
 * 직전 항목이 없으면 다음 항목의 aliases에 붙인다.
 */
function convertLines(lines: SdkLine[], fallbackAt: string, context: ConvertContext): ContentEntry[] {
  const entries: ContentEntry[] = [];
  let pendingAliases: string[] = [];
  let at = fallbackAt;
  for (const line of lines) {
    at = stringField(line, "timestamp") ?? at;
    let produced = entriesOfSdkLine(line, at, context);
    if (produced.some((entry) => context.usedIds.has(entry.id))) {
      produced = [];
    }
    if (produced.length > 0) {
      const first = produced[0];
      if (first !== undefined && pendingAliases.length > 0) {
        addAliases(first, pendingAliases);
        pendingAliases = [];
      }
      for (const entry of produced) {
        entries.push(entry);
        idsOfEntry(entry).forEach((id) => context.usedIds.add(id));
      }
      continue;
    }
    const uuid = stringField(line, "uuid");
    if (uuid === undefined || context.usedIds.has(uuid) || !isAliasCandidate(line)) {
      continue;
    }
    context.usedIds.add(uuid);
    const previous = entries.at(-1);
    if (previous === undefined) {
      pendingAliases.push(uuid);
    } else {
      addAliases(previous, [uuid]);
    }
  }
  return entries;
}

/** listSessions의 제목처럼: 직접 지은 제목 → 자동 제목 → 자동 요약 순으로, 마지막 값의 첫 줄 */
function sdkTitleOf(lines: SdkLine[]): string | undefined {
  const lastOf = (type: string, key: string): string | undefined => {
    const line = lines.findLast((candidate) => candidate.type === type && typeof candidate[key] === "string");
    return line === undefined ? undefined : stringField(line, key);
  };
  const title = lastOf("custom-title", "customTitle") ?? lastOf("ai-title", "aiTitle") ?? lastOf("summary", "summary");
  const firstLine = title?.trim().split("\n")[0]?.trim();
  return firstLine === undefined || firstLine === "" ? undefined : firstLine;
}

/** 세션 파일의 제목(옮길 때 쓰는 규칙 그대로). 없거나 읽지 못하면 undefined. 세션 목록 표시용 */
export async function readSdkSessionTitle(path: string): Promise<string | undefined> {
  try {
    return sdkTitleOf(readable(await readSdkLines(path)));
  } catch {
    return undefined;
  }
}

function lastUuidOf(lines: SdkLine[]): string | undefined {
  return lines.map((line) => stringField(line, "uuid")).findLast((uuid) => uuid !== undefined);
}

function cwdOf(lines: SdkLine[]): string {
  const cwd = lines.map((line) => stringField(line, "cwd")).find((value) => value !== undefined);
  if (cwd === undefined) {
    throw new MigrateError("작업 디렉터리(cwd)가 적힌 줄이 없어요");
  }
  return cwd;
}

// ---------- 표시 파일 ----------

interface LoadedMarks {
  files: Map<string, Mark>;
  owners: OwnerCache | undefined;
  broken: boolean;
}

function optionalNumber(value: Record<string, unknown>, key: string): number | undefined {
  const field = value[key];
  return typeof field === "number" ? field : undefined;
}

function parseMark(value: unknown): Mark | undefined {
  if (!isRecord(value) || typeof value.lastUuid !== "string") {
    return undefined;
  }
  const mark: Mark = { lastUuid: value.lastUuid };
  const lastEntryId = stringField(value, "lastEntryId");
  const cwd = stringField(value, "cwd");
  const sdkSize = optionalNumber(value, "sdkSize");
  const sdkMtimeMs = optionalNumber(value, "sdkMtimeMs");
  if (lastEntryId !== undefined) mark.lastEntryId = lastEntryId;
  if (cwd !== undefined) mark.cwd = cwd;
  if (sdkSize !== undefined) mark.sdkSize = sdkSize;
  if (sdkMtimeMs !== undefined) mark.sdkMtimeMs = sdkMtimeMs;
  if (value.harnessOwned === true) mark.harnessOwned = true;
  const entrypoint = stringField(value, "entrypoint");
  if (entrypoint !== undefined) mark.entrypoint = entrypoint;
  return mark;
}

/** 모양이 맞는 항목만 남긴다. 모두 맞지 않아도 빈 캐시일 뿐이다(전체를 다시 읽는다) */
function parseOwners(value: unknown): OwnerCache | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const owners: OwnerCache = {};
  for (const [key, entry] of Object.entries(value)) {
    if (!isRecord(entry) || !Array.isArray(entry.sdkSessionIds)) continue;
    const size = optionalNumber(entry, "size");
    const mtimeMs = optionalNumber(entry, "mtimeMs");
    const ids = entry.sdkSessionIds.filter((id): id is string => typeof id === "string");
    if (size === undefined || mtimeMs === undefined) continue;
    owners[key] = { size, mtimeMs, sdkSessionIds: ids };
  }
  return owners;
}

async function readMarks(path: string, onWarning: (message: string) => void): Promise<LoadedMarks> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch {
    return { files: new Map(), owners: undefined, broken: false };
  }
  const value = parseJson(raw);
  if (value === undefined || !isRecord(value.files)) {
    onWarning(`옮기기 표시 파일을 읽지 못해 처음부터 확인해요: ${path}`);
    return { files: new Map(), owners: undefined, broken: true };
  }
  const files = new Map<string, Mark>();
  for (const [sessionId, entry] of Object.entries(value.files)) {
    const mark = parseMark(entry);
    if (mark !== undefined) {
      files.set(sessionId, mark);
    }
  }
  return { files, owners: parseOwners(value.owners), broken: false };
}

/** 임시 파일에 쓰고 rename해 반쯤 쓴 표시 파일이 남지 않게 한다 */
async function writeMarks(path: string, files: Map<string, Mark>, owners: OwnerCache | undefined): Promise<void> {
  const body: MarksFile = { files: Object.fromEntries(files), ...(owners === undefined ? {} : { owners }) };
  const temp = `${path}.${process.pid}.tmp`;
  await writeFile(temp, `${JSON.stringify(body, null, 2)}\n`, "utf8");
  await rename(temp, path);
}

// ---------- 옮기기 ----------

function lastEntryOf(entries: readonly RecordEntry[]): ContentEntry | undefined {
  return entries.findLast((entry): entry is ContentEntry => "id" in entry);
}

/**
 * 옮긴 기록을 하네스가 이어 쓰기 시작했는지(이어가기로 연 뒤 항목·runner_state를 씀).
 * 그러면 SDK 파일에 늘어난 줄은 하네스가 SDK로 이어 쓴 것이라 옮기지 않는다.
 */
function harnessOwns(record: SessionRecord, mark: Mark): boolean {
  if (record.entries.some((entry) => entry.type === "runner_state")) {
    return true;
  }
  const last = lastEntryOf(record.entries);
  if (mark.lastEntryId === undefined) {
    return last !== undefined;
  }
  return last === undefined || !idsOfEntry(last).includes(mark.lastEntryId);
}

function warnBrokenLines(deps: CoreDeps, file: SdkFile, lines: (SdkLine | null)[]): void {
  if (lines.includes(null)) {
    deps.onWarning(`이전 대화의 읽지 못한 줄을 건너뛰었어요 (${file.sessionId})`);
  }
}

/**
 * 기억 따라잡기 등 다른 읽기가 반쯤 쓴 기록을 보지 않도록 한 번에 쓴다.
 * 새 기록은 임시 파일에 다 쓴 뒤 rename하고, 이어 붙이기는 쓰기 한 번으로 붙인다. 실패하면 던진다.
 */
async function writeEntries(
  deps: CoreDeps,
  header: RecordHeader,
  entries: ContentEntry[],
  title: string | undefined,
  isNew: boolean,
): Promise<void> {
  const all: RecordEntry[] = title === undefined ? [...entries] : [...entries, { type: "title", title }];
  try {
    if (isNew) await deps.records.writeWhole(header, all);
    else await deps.records.appendWhole(header, all);
  } catch (error) {
    throw new MigrateError(`하네스 기록을 쓰지 못했어요: ${errorText(error)}`);
  }
}

interface FileStamp {
  sdkSize: number;
  sdkMtimeMs: number;
}

/** 읽기 전에 잰다. 읽는 동안 파일이 바뀌면 다음 시작에 값이 달라 다시 읽는다 */
async function stampOf(path: string): Promise<FileStamp> {
  const { size, mtimeMs } = await stat(path);
  return { sdkSize: size, sdkMtimeMs: mtimeMs };
}

function markOf(lastUuid: string, lastEntryId: string | undefined, cwd: string, stamp: FileStamp): Mark {
  return { lastUuid, ...(lastEntryId === undefined ? {} : { lastEntryId }), cwd, ...stamp };
}

/**
 * 표시 뒤로 SDK 파일을 다시 읽을 필요가 없는지: 하네스가 주인이 되었거나 크기·수정 시각이 그대로이고,
 * 하네스 기록 파일도 그대로 있다(없어졌으면 처음부터 다시 옮긴다).
 */
async function unchangedSinceMark(deps: CoreDeps, file: SdkFile, mark: Mark): Promise<boolean> {
  if (mark.cwd === undefined) {
    return false;
  }
  if (mark.harnessOwned !== true) {
    const stamp = await stampOf(file.path);
    if (stamp.sdkSize !== mark.sdkSize || stamp.sdkMtimeMs !== mark.sdkMtimeMs) {
      return false;
    }
  }
  return deps.records.has(file.sessionId, mark.cwd);
}

async function migrateNew(deps: CoreDeps, file: SdkFile): Promise<Outcome> {
  const stamp = await stampOf(file.path);
  const allLines = await readSdkLines(file.path);
  const lines = readable(allLines);
  const lastUuid = lastUuidOf(lines);
  if (lastUuid === undefined) {
    throw new MigrateError("uuid가 적힌 줄이 없어요");
  }
  warnBrokenLines(deps, file, allLines);
  const cwd = cwdOf(lines);
  const firstTimestamp = lines.map((line) => stringField(line, "timestamp")).find((value) => value !== undefined);
  const createdAt = firstTimestamp ?? new Date().toISOString();
  const persona = await deps.findPersona(file.sessionId);
  const header: RecordHeader = {
    type: "header",
    version: 1,
    sessionId: file.sessionId,
    cwd,
    createdAt,
    ...(persona === undefined ? {} : { persona }),
    runner: { id: RUNNER_ID, state: { sdkSessionId: file.sessionId } },
    migratedFrom: "claude-sdk",
  };
  const entries = convertLines(lines, createdAt, { usedIds: new Set(), ...lineContextOf(lines) });
  await writeEntries(deps, header, entries, sdkTitleOf(lines), true);
  return { kind: "migrated", mark: markOf(lastUuid, lastEntryOf(entries)?.id, cwd, stamp) };
}

/** 이미 옮긴 세션: 표시한 마지막 uuid 다음 줄부터 이어 붙인다 */
async function appendNew(deps: CoreDeps, file: SdkFile, mark: Mark): Promise<Outcome> {
  const stamp = await stampOf(file.path);
  const allLines = await readSdkLines(file.path);
  const lines = readable(allLines);
  const cwd = cwdOf(lines);
  const record = await deps.records.open(file.sessionId, cwd);
  if (record === undefined) {
    return { kind: "missing" };
  }
  if (harnessOwns(record, mark)) {
    return { kind: "skipped", mark: { ...mark, cwd, harnessOwned: true } };
  }
  const markedIndex = allLines.findIndex((line) => line?.uuid === mark.lastUuid);
  if (markedIndex < 0) {
    throw new MigrateError("마지막으로 옮긴 줄을 SDK 파일에서 찾지 못했어요 (파일이 다시 쓰였을 수 있어요)");
  }
  const newAllLines = allLines.slice(markedIndex + 1);
  const newLines = readable(newAllLines);
  const lastUuid = lastUuidOf(newLines);
  if (lastUuid === undefined) {
    return { kind: "skipped", mark: { ...mark, cwd, ...stamp } };
  }
  warnBrokenLines(deps, file, newAllLines);
  const fallbackAt = stringField(allLines[markedIndex] ?? {}, "timestamp") ?? record.header.createdAt;
  const usedIds = new Set(record.entries.flatMap(idsOfEntry));
  const entries = convertLines(newLines, fallbackAt, { usedIds, ...lineContextOf(lines) });
  await writeEntries(deps, record.header, entries, sdkTitleOf(lines), false);
  return { kind: "migrated", mark: markOf(lastUuid, lastEntryOf(entries)?.id ?? mark.lastEntryId, cwd, stamp) };
}

/** 옮길 대상이 아니면(entrypoint가 다른 세션) undefined */
async function migrateOne(
  deps: CoreDeps,
  file: SdkFile,
  mark: Mark | undefined,
  owned: Set<string>,
  entrypoint: string,
): Promise<Outcome | undefined> {
  if (mark !== undefined) {
    if (await unchangedSinceMark(deps, file, mark)) {
      return { kind: "skipped" };
    }
    const appended = await appendNew(deps, file, mark);
    // 기록 파일이 없어졌으면 표시를 무시하고 처음부터 옮긴다(성공하면 표시를 덮어쓴다)
    if (appended.kind !== "missing") {
      return appended;
    }
  }
  // 하네스가 직접 만든 세션의 SDK 기록도 sdk-ts다. 하네스 기록이 이미 주인이다.
  if (owned.has(file.sessionId)) {
    return { kind: "skipped" };
  }
  if ((await firstEntrypoint(file.path)) !== entrypoint) {
    return undefined;
  }
  return migrateNew(deps, file);
}

/** 옮길 파일과 방식. 시작 때 옮기기는 앱이 만든 SDK 세션 전부, 가져오기는 사용자가 고른 CLI 세션 */
interface MigratePlan {
  files: SdkFile[];
  entrypoint: string;
  /** 고른 세션이 그 entrypoint가 아니면 실패로 센다(시작 때 옮기기는 조용히 건너뜀) */
  selected: boolean;
}

/** 표시에 entrypoint를 남긴다(`sdk-ts`는 적지 않아 예전 표시와 같다) */
function withEntrypoint(mark: Mark, entrypoint: string): Mark {
  return entrypoint === SDK_ENTRYPOINT ? mark : { ...mark, entrypoint };
}

async function migrateAll(deps: CoreDeps, sessionsDir: string, lock: HeldLock, plan: MigratePlan): Promise<MigrateResult> {
  const marksPath = join(sessionsDir, MARKS_FILE);
  const marks = await readMarks(marksPath, deps.onWarning);
  const scan = await deps.records.findBySdkSessionId(marks.owners);
  const owned = scan.ids;
  // 하네스 기록 캐시가 바뀌었으면 끝에 표시 파일에 남긴다(다음 시작은 바뀐 기록만 읽는다)
  const ownersChanged = JSON.stringify(scan.cache) !== JSON.stringify(marks.owners ?? {});
  marks.owners = scan.cache;
  const result: MigrateResult = { migrated: 0, skipped: 0, failed: 0 };
  let marksWritten = false;
  let marksWarned = false;
  // 세션 하나를 옮길 때마다 바로 쓴다. 도중에 앱이 끝나도 옮긴 세션의 표시가 남아,
  // 다음 시작에서 이미 옮긴 기록을 하네스 소유로 잘못 보지 않는다.
  const saveMarks = async (): Promise<void> => {
    try {
      await writeMarks(marksPath, marks.files, marks.owners);
      marksWritten = true;
    } catch (error) {
      if (!marksWarned) deps.onWarning(`옮기기 표시 파일을 쓰지 못했어요: ${errorText(error)}`);
      marksWarned = true;
    }
  };

  for (const file of plan.files) {
    // 처음 실행은 오래 걸릴 수 있어 세션마다 잠금을 갱신한다(다른 앱이 낡은 잠금으로 보고 치우지 않게)
    await lock.refresh();
    const mark = marks.files.get(file.sessionId);
    // 가져오기로 들여온 세션은 다시 고를 때만 새 줄을 잇는다(spec 2 4절)
    if (mark !== undefined && (mark.entrypoint ?? SDK_ENTRYPOINT) !== plan.entrypoint) {
      // 고른 세션이 이미 다른 방식(sdk-ts)으로 옮겨진 것이면 건너뜀으로 센다
      if (plan.selected) result.skipped++;
      continue;
    }
    let outcome: Outcome | undefined;
    try {
      outcome = await migrateOne(deps, file, mark, owned, plan.entrypoint);
    } catch (error) {
      outcome = { kind: "failed", reason: errorText(error) };
    }
    if (outcome === undefined && plan.selected) {
      outcome = { kind: "failed", reason: `${plan.entrypoint} 세션이 아니에요` };
    }
    switch (outcome?.kind) {
      case "migrated":
        result.migrated++;
        marks.files.set(file.sessionId, withEntrypoint(outcome.mark, plan.entrypoint));
        await saveMarks();
        break;
      case "skipped": {
        result.skipped++;
        const next = outcome.mark === undefined ? undefined : withEntrypoint(outcome.mark, plan.entrypoint);
        if (next !== undefined && JSON.stringify(next) !== JSON.stringify(marks.files.get(file.sessionId))) {
          marks.files.set(file.sessionId, next);
          await saveMarks();
        }
        break;
      }
      case "failed":
        result.failed++;
        deps.onWarning(`${MIGRATE_FAILED_PREFIX} (${file.sessionId}): ${outcome.reason}`);
        break;
      default:
        break;
    }
  }

  // 깨진 표시 파일은 옮긴 세션이 없어도 고쳐 쓴다. 하네스 기록 캐시가 바뀌었을 때도 쓴다.
  if ((marks.broken || ownersChanged) && !marksWritten) {
    await saveMarks();
  }
  return result;
}

/**
 * 앱이 만든 SDK 세션을 하네스 기록으로 옮기고, 옮긴 세션마다 마지막 uuid와 마지막 항목 id를 표시 파일에 바로 적는다.
 * 파일 하나가 실패하면 경고하고 그 파일만 건너뛴다(표시하지 않으니 다음 시작에 다시 시도한다).
 * 다른 프로세스가 옮기는 중이면(잠금) 이번에는 옮기지 않는다.
 */
export async function migrateSdkSessions(deps: MigrateDeps): Promise<MigrateResult> {
  return runLocked(deps, async () => ({
    files: await listSdkFiles(deps.claudeProjectsDir),
    entrypoint: SDK_ENTRYPOINT,
    selected: false,
  }));
}

async function runLocked(deps: CoreDeps, planOf: () => Promise<MigratePlan>): Promise<MigrateResult> {
  const sessionsDir = join(deps.configDir, "sessions");
  try {
    // withFileLock이 잠금 폴더의 부모(sessionsDir)를 만든다
    const lockOptions = deps.lockWaitMs === undefined ? {} : { waitMs: deps.lockWaitMs };
    return await withFileLock(
      join(sessionsDir, LOCK_BASE),
      async (lock) => migrateAll(deps, sessionsDir, lock, await planOf()),
      "이전 대화 옮기기",
      lockOptions,
    );
  } catch (error) {
    deps.onWarning(`이번에는 이전 대화를 옮기지 않았어요: ${errorText(error)}`);
    return error instanceof LockUnavailableError ? { migrated: 0, skipped: 0, failed: 0, locked: true } : { migrated: 0, skipped: 0, failed: 0 };
  }
}

export interface MigrateSelectedParams extends CoreDeps {
  /** 고른 세션 파일(`~/.claude/projects/<키>/<세션 id>.jsonl`) */
  files: { sessionId: string; path: string }[];
  /** 고른 세션의 entrypoint(`cli`). 다르면 그 세션은 실패로 센다 */
  entrypoint: string;
}

/**
 * 고른 세션만 하네스 기록으로 옮긴다(spec 2 4절 "CLI 세션 가져오기"). 시작 때 옮기기와 같은 잠금·표시 파일을 쓰고,
 * 이미 들여온 세션은 표시한 마지막 줄 뒤에 생긴 줄만 이어 붙인다.
 */
export async function migrateSelectedSessions(params: MigrateSelectedParams): Promise<MigrateResult> {
  const { files, entrypoint, ...deps } = params;
  return runLocked(deps, async () => ({ files, entrypoint, selected: true }));
}

/** 가져오기로 들여온 세션 id(표시 파일 기준). 목록의 "이미 들여옴" 표시에 쓴다 */
export async function importedSessionIds(configDir: string, entrypoint: string): Promise<Set<string>> {
  const marks = await readMarks(join(configDir, "sessions", MARKS_FILE), () => undefined);
  return new Set([...marks.files].filter(([, mark]) => mark.entrypoint === entrypoint).map(([sessionId]) => sessionId));
}
