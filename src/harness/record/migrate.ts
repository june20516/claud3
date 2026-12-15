/**
 * 앱이 SDK로 만든 예전 세션(`~/.claude/projects/<프로젝트>/<세션 id>.jsonl`, entrypoint `sdk-ts`)을
 * 하네스 기록으로 옮긴다 (spec 9절). SDK 파일은 읽기만 하고, 쓰는 곳은 `<configDir>/sessions` 아래뿐이다.
 * SDK 메시지 해석은 SDK 타입 없이 unknown을 좁혀서 한다 (하네스는 SDK를 import하지 않는다).
 */
import { createReadStream } from "node:fs";
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { isRecord } from "../guards.js";
import type { RecordStore } from "./store.js";
import type { RecordEntry, RecordHeader } from "./types.js";

const SDK_ENTRYPOINT = "sdk-ts";
const RUNNER_ID = "claude-sdk";
const MARKS_FILE = ".migrated.json";
/** 하네스 세션이 쓰는 도구 결과 글 상한과 같다 */
const TOOL_RESULT_MAX_CHARS = 4000;
/** 서브에이전트 메시지에 agentId도 parent_tool_use_id도 없을 때 붙이는 소속 */
const UNKNOWN_AGENT = "sidechain";

export interface MigrateDeps {
  claudeProjectsDir: string;
  configDir: string;
  records: RecordStore;
  /** SDK 세션 id로 그 세션을 쓴 인격 이름을 찾는다. 없으면 undefined. */
  findPersona: (sessionId: string) => Promise<string | undefined>;
  onWarning: (message: string) => void;
}

export interface MigrateResult {
  /** 새로 옮겼거나 새 줄을 이어 붙인 세션 수 */
  migrated: number;
  /** sdk-ts 세션 중 하네스가 직접 만든 것, 이미 옮겨 새 줄이 없는 것 */
  skipped: number;
  failed: number;
}

/** 표시 파일 `<configDir>/sessions/.migrated.json`의 모양 */
interface MarksFile {
  files: Record<string, { lastUuid: string }>;
}

type SdkLine = Record<string, unknown>;
type ContentEntry = Extract<RecordEntry, { id: string }>;

type Outcome = { kind: "migrated"; lastUuid: string } | { kind: "skipped" } | { kind: "failed"; reason: string };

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
async function firstEntrypoint(path: string): Promise<string | undefined> {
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

function parseJson(line: string): SdkLine | undefined {
  try {
    const value: unknown = JSON.parse(line);
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** 파일의 모든 줄을 읽는다. 읽을 수 없는 줄이 하나라도 있으면 실패로 본다(다음 시작에 다시 시도). */
async function readSdkLines(path: string): Promise<SdkLine[]> {
  const raw = await readFile(path, "utf8");
  const lines: SdkLine[] = [];
  for (const [index, line] of raw.split("\n").entries()) {
    if (line.trim() === "") {
      continue;
    }
    const parsed = parseJson(line);
    if (parsed === undefined) {
      throw new MigrateError(`${index + 1}번째 줄을 읽지 못했어요`);
    }
    lines.push(parsed);
  }
  return lines;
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

function toolResultText(content: unknown): string {
  return sliceChars(userTextOf(content), TOOL_RESULT_MAX_CHARS);
}

/**
 * 사람이 아닌 출처의 입력인지: 메타(isMeta), 압축 요약(isCompactSummary),
 * origin.kind가 human이 아닌 하네스 주입(subagent 보고 peer, 작업 알림 task-notification 등).
 */
function isInjected(line: SdkLine): boolean {
  if (line.isMeta === true || line.isCompactSummary === true) {
    return true;
  }
  return isRecord(line.origin) && line.origin.kind !== "human";
}

/** 서브에이전트 메시지의 소속. SDK가 적은 agentId, 없으면 parent_tool_use_id. 본 대화면 undefined. */
function agentOf(line: SdkLine): string | undefined {
  if (line.isSidechain !== true) {
    return undefined;
  }
  return stringField(line, "agentId") ?? stringField(line, "parent_tool_use_id") ?? UNKNOWN_AGENT;
}

function withAgent<T extends ContentEntry>(entry: T, agentId: string | undefined): T {
  return agentId === undefined ? entry : { ...entry, agentId };
}

function assistantEntries(line: SdkLine, base: { id: string; at: string }, agentId: string | undefined): ContentEntry[] {
  const blocks = blocksOf(contentOf(line));
  const entries: ContentEntry[] = [];
  const text = textOfBlocks(blocks, "");
  if (text.trim() !== "") {
    entries.push(withAgent({ type: "assistant", ...base, text }, agentId));
  }
  for (const block of blocks) {
    if (block.type === "tool_use" && typeof block.id === "string" && typeof block.name === "string") {
      const input = block.input ?? {};
      entries.push(withAgent({ type: "tool_call", ...base, toolUseId: block.id, name: block.name, input }, agentId));
    }
  }
  return entries;
}

function userEntries(line: SdkLine, base: { id: string; at: string }, agentId: string | undefined): ContentEntry[] {
  const content = contentOf(line);
  const entries: ContentEntry[] = [];
  for (const block of blocksOf(content)) {
    if (block.type === "tool_result" && typeof block.tool_use_id === "string") {
      entries.push(
        withAgent(
          {
            type: "tool_result",
            ...base,
            toolUseId: block.tool_use_id,
            isError: block.is_error === true,
            text: toolResultText(block.content),
          },
          agentId,
        ),
      );
    }
  }
  // 서브에이전트가 받은 지시는 하네스 세션도 기록하지 않는다.
  const text = userTextOf(content);
  if (agentId === undefined && text.trim() !== "") {
    entries.push({ type: "user", ...base, text, source: isInjected(line) ? "injected" : "human" });
  }
  return entries;
}

function compactEntries(line: SdkLine, base: { id: string; at: string }): ContentEntry[] {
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

/**
 * SDK 줄 하나를 기록 항목들로 바꾼다. 생각·첨부·대기열 같은 줄은 항목이 없다.
 * 한 줄이 여러 항목이 되면 SDK uuid는 마지막 항목에, 앞 항목에는 `<uuid>:<순번>`을 준다.
 * 기억 커서(SDK uuid)가 그 줄의 마지막 항목을 가리켜야 다음 구간이 같은 경계에서 시작하기 때문이다.
 */
function entriesOfSdkLine(line: SdkLine, at: string): ContentEntry[] {
  const uuid = stringField(line, "uuid");
  if (uuid === undefined) {
    return [];
  }
  const base = { id: uuid, at };
  const agentId = agentOf(line);
  let entries: ContentEntry[];
  switch (line.type) {
    case "assistant":
      entries = assistantEntries(line, base, agentId);
      break;
    case "user":
      entries = userEntries(line, base, agentId);
      break;
    case "system":
      entries = compactEntries(line, base);
      break;
    default:
      entries = [];
  }
  const lastIndex = entries.length - 1;
  return entries.map((entry, index) => ({ ...entry, id: index === lastIndex ? uuid : `${uuid}:${index}` }));
}

function convertLines(lines: SdkLine[], fallbackAt: string): ContentEntry[] {
  let at = fallbackAt;
  return lines.flatMap((line) => {
    at = stringField(line, "timestamp") ?? at;
    return entriesOfSdkLine(line, at);
  });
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

function lastUuidOf(lines: SdkLine[]): string | undefined {
  for (let i = lines.length - 1; i >= 0; i--) {
    const uuid = stringField(lines[i] ?? {}, "uuid");
    if (uuid !== undefined) {
      return uuid;
    }
  }
  return undefined;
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
  files: Map<string, string>;
  broken: boolean;
}

async function readMarks(path: string, onWarning: (message: string) => void): Promise<LoadedMarks> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch {
    return { files: new Map(), broken: false };
  }
  const value = parseJson(raw);
  if (value === undefined || !isRecord(value.files)) {
    onWarning(`옮기기 표시 파일을 읽지 못해 처음부터 확인해요: ${path}`);
    return { files: new Map(), broken: true };
  }
  const files = new Map<string, string>();
  for (const [sessionId, mark] of Object.entries(value.files)) {
    if (isRecord(mark) && typeof mark.lastUuid === "string") {
      files.set(sessionId, mark.lastUuid);
    }
  }
  return { files, broken: false };
}

/** 임시 파일에 쓰고 rename해 반쯤 쓴 표시 파일이 남지 않게 한다 */
async function writeMarks(path: string, files: Map<string, string>): Promise<void> {
  const body: MarksFile = { files: {} };
  for (const [sessionId, lastUuid] of files) {
    body.files[sessionId] = { lastUuid };
  }
  const temp = `${path}.${process.pid}.tmp`;
  await writeFile(temp, `${JSON.stringify(body, null, 2)}\n`, "utf8");
  await rename(temp, path);
}

// ---------- 옮기기 ----------

/** 쓰기 실패는 writer가 던지지 않으므로, 다시 열어 마지막 항목이 들어갔는지로 확인한다 */
async function verifyWritten(records: RecordStore, sessionId: string, cwd: string, lastId: string | undefined): Promise<void> {
  const record = await records.open(sessionId, cwd);
  const hasLast = lastId === undefined || record?.entries.some((entry) => "id" in entry && entry.id === lastId) === true;
  const written = record !== undefined && hasLast;
  if (!written) {
    throw new MigrateError("하네스 기록을 쓰지 못했어요");
  }
}

function lastIdOf(entries: ContentEntry[]): string | undefined {
  return entries.at(-1)?.id;
}

async function migrateNew(deps: MigrateDeps, file: SdkFile): Promise<Outcome> {
  const lines = await readSdkLines(file.path);
  const lastUuid = lastUuidOf(lines);
  if (lastUuid === undefined) {
    throw new MigrateError("uuid가 적힌 줄이 없어요");
  }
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
  const entries = convertLines(lines, createdAt);
  const writer = deps.records.create(header);
  for (const entry of entries) {
    writer.append(entry);
  }
  const title = sdkTitleOf(lines);
  if (title !== undefined) {
    writer.append({ type: "title", title });
  }
  await writer.flush();
  await verifyWritten(deps.records, file.sessionId, cwd, lastIdOf(entries));
  return { kind: "migrated", lastUuid };
}

/** 이미 옮긴 세션: 표시한 마지막 uuid 다음 줄부터 이어 붙인다 */
async function appendNew(deps: MigrateDeps, file: SdkFile, markedUuid: string): Promise<Outcome> {
  const lines = await readSdkLines(file.path);
  const markedIndex = lines.findIndex((line) => line.uuid === markedUuid);
  if (markedIndex < 0) {
    throw new MigrateError("마지막으로 옮긴 줄을 SDK 파일에서 찾지 못했어요 (파일이 다시 쓰였을 수 있어요)");
  }
  const newLines = lines.slice(markedIndex + 1);
  const lastUuid = lastUuidOf(newLines);
  if (lastUuid === undefined) {
    return { kind: "skipped" };
  }
  const cwd = cwdOf(lines);
  const record = await deps.records.open(file.sessionId, cwd);
  if (record === undefined) {
    throw new MigrateError("이어 붙일 하네스 기록을 찾지 못했어요");
  }
  const fallbackAt = stringField(lines[markedIndex] ?? {}, "timestamp") ?? record.header.createdAt;
  const entries = convertLines(newLines, fallbackAt);
  const writer = deps.records.reopen(record.header);
  for (const entry of entries) {
    writer.append(entry);
  }
  const title = sdkTitleOf(lines);
  if (title !== undefined) {
    writer.append({ type: "title", title });
  }
  await writer.flush();
  await verifyWritten(deps.records, file.sessionId, cwd, lastIdOf(entries));
  return { kind: "migrated", lastUuid };
}

/** 옮길 대상이 아니면(CLI 세션 등) undefined */
async function migrateOne(
  deps: MigrateDeps,
  file: SdkFile,
  markedUuid: string | undefined,
  owned: Set<string>,
): Promise<Outcome | undefined> {
  if (markedUuid !== undefined) {
    return appendNew(deps, file, markedUuid);
  }
  // 하네스가 직접 만든 세션의 SDK 기록도 sdk-ts다. 하네스 기록이 이미 주인이다.
  if (owned.has(file.sessionId)) {
    return { kind: "skipped" };
  }
  if ((await firstEntrypoint(file.path)) !== SDK_ENTRYPOINT) {
    return undefined;
  }
  return migrateNew(deps, file);
}

/**
 * 앱이 만든 SDK 세션을 하네스 기록으로 옮기고, 옮긴 세션마다 마지막 uuid를 표시 파일에 적는다.
 * 파일 하나가 실패하면 경고하고 그 파일만 건너뛴다(표시하지 않으니 다음 시작에 다시 시도한다).
 */
export async function migrateSdkSessions(deps: MigrateDeps): Promise<MigrateResult> {
  const sessionsDir = join(deps.configDir, "sessions");
  const marksPath = join(sessionsDir, MARKS_FILE);
  const marks = await readMarks(marksPath, deps.onWarning);
  const owned = await deps.records.findBySdkSessionId();
  const result: MigrateResult = { migrated: 0, skipped: 0, failed: 0 };
  let marksChanged = false;

  for (const file of await listSdkFiles(deps.claudeProjectsDir)) {
    let outcome: Outcome | undefined;
    try {
      outcome = await migrateOne(deps, file, marks.files.get(file.sessionId), owned);
    } catch (error) {
      outcome = { kind: "failed", reason: errorText(error) };
    }
    if (outcome === undefined) {
      continue;
    }
    switch (outcome.kind) {
      case "migrated":
        result.migrated++;
        marks.files.set(file.sessionId, outcome.lastUuid);
        marksChanged = true;
        break;
      case "skipped":
        result.skipped++;
        break;
      case "failed":
        result.failed++;
        deps.onWarning(`이전 대화를 옮기지 못했어요 (${file.sessionId}): ${outcome.reason}`);
        break;
    }
  }

  if (marksChanged || marks.broken) {
    try {
      await mkdir(sessionsDir, { recursive: true });
      await writeMarks(marksPath, marks.files);
    } catch (error) {
      deps.onWarning(`옮기기 표시 파일을 쓰지 못했어요: ${errorText(error)}`);
    }
  }
  return result;
}
