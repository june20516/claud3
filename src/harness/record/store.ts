import { appendFile, mkdir, readdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { isRecord } from "../guards.js";
import { parseRecordLine, projectKey } from "./types.js";
import type { RecordEntry, RecordHeader } from "./types.js";

const TITLE_FALLBACK_CHARS = 50;

export interface RecordStoreDeps {
  configDir: string;
  onWarning: (message: string) => void;
}

export interface SessionRecord {
  header: RecordHeader;
  entries: RecordEntry[];
  /** 마지막 `runner_state`의 값 (없으면 머리의 상태) */
  runnerState?: unknown;
  title?: string;
}

export interface RecordSummary {
  sessionId: string;
  title: string;
  lastModified: number;
  persona?: string;
  runnerId: string;
}

/** 하네스 기록 파일 하나에서 찾은 SDK 세션 id. 크기·수정 시각이 같으면 다시 읽지 않는다 */
export interface OwnerCacheEntry {
  size: number;
  mtimeMs: number;
  sdkSessionIds: string[];
}

/** 키는 `<프로젝트 폴더>/<파일 이름>` */
export type OwnerCache = Record<string, OwnerCacheEntry>;

export interface OwnerScan {
  ids: Set<string>;
  /** 이번에 본 파일들의 캐시. 다음 호출에 넘긴다 */
  cache: OwnerCache;
}

export interface RecordWriter {
  /** 동기로 부르고 쓰기는 안에서 순서대로 한다. 실패는 던지지 않고 경고만 한다. */
  append(entry: RecordEntry): void;
  /** 지금까지 맡긴 쓰기가 끝날 때까지 기다린다. */
  flush(): Promise<void>;
}

export interface RecordStore {
  create(header: RecordHeader): RecordWriter;
  /** 이미 있는 기록(이어가기)에 이어 쓴다. 머리는 다시 쓰지 않는다. */
  reopen(header: RecordHeader): RecordWriter;
  /**
   * 머리와 항목을 `<id>.jsonl.tmp`에 다 쓴 뒤 rename한다. 다른 읽기가 반쯤 쓴 기록을 보지 않는다(옮기기용).
   * 실패하면 던진다.
   */
  writeWhole(header: RecordHeader, entries: RecordEntry[]): Promise<void>;
  /** 있는 기록 뒤에 항목들을 쓰기 한 번으로 붙인다(옮기기용). 실패하면 던진다. */
  appendWhole(header: RecordHeader, entries: RecordEntry[]): Promise<void>;
  open(sessionId: string, cwd: string): Promise<SessionRecord | undefined>;
  list(cwd: string, limit: number): Promise<RecordSummary[]>;
  /**
   * 모든 프로젝트의 기록 머리와 모든 `runner_state`에 적힌 SDK 세션 id 집합.
   * previous에 있고 크기·수정 시각이 같은 파일은 읽지 않고 캐시의 id를 쓴다.
   */
  findBySdkSessionId(previous?: OwnerCache): Promise<OwnerScan>;
  /** 기록 파일이 있는지 (내용은 읽지 않는다) */
  has(sessionId: string, cwd: string): Promise<boolean>;
  /** 그 세션의 기록 파일 경로. 파일이 있는지는 보지 않는다(훅 입력 `harnessTranscriptPath`용) */
  pathOf(sessionId: string, cwd: string): string;
}

interface ParsedFile {
  header: RecordHeader;
  entries: RecordEntry[];
}

function sdkSessionIdOf(state: unknown): string | undefined {
  return isRecord(state) && typeof state.sdkSessionId === "string" ? state.sdkSessionId : undefined;
}

function lastRunnerState(parsed: ParsedFile): unknown {
  for (let i = parsed.entries.length - 1; i >= 0; i--) {
    const entry = parsed.entries[i];
    if (entry?.type === "runner_state") {
      return entry.state;
    }
  }
  return parsed.header.runner.state;
}

function lastTitle(entries: RecordEntry[]): string | undefined {
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (entry?.type === "title") {
      return entry.title;
    }
  }
  return undefined;
}

function titleOf(entries: RecordEntry[]): string {
  const explicit = lastTitle(entries);
  if (explicit !== undefined) {
    return explicit;
  }
  // 앱이 넣은 입력(요약·인수인계 요청)은 사용자의 말이 아니다
  const humanInputs = entries.filter(
    (entry): entry is Extract<RecordEntry, { type: "user" }> => entry.type === "user" && entry.source === "human",
  );
  const withText = humanInputs.find((entry) => entry.text.trim() !== "");
  if (withText !== undefined) return Array.from(withText.text).slice(0, TITLE_FALLBACK_CHARS).join("");
  const imageCount = humanInputs.find((entry) => (entry.images?.length ?? 0) > 0)?.images?.length;
  return imageCount === undefined ? "" : `그림 ${imageCount}장`;
}

export function createRecordStore(deps: RecordStoreDeps): RecordStore {
  const sessionsDir = join(deps.configDir, "sessions");
  const warnedFiles = new Set<string>();

  function filePathOf(sessionId: string, cwd: string): string {
    return join(sessionsDir, projectKey(cwd), `${sessionId}.jsonl`);
  }

  /** 머리가 없거나 읽을 수 없으면 undefined. 깨진 항목 줄은 건너뛰고 파일당 한 번 경고한다. */
  async function readParsed(filePath: string): Promise<ParsedFile | undefined> {
    let raw: string;
    try {
      raw = await readFile(filePath, "utf8");
    } catch {
      return undefined;
    }
    let header: RecordHeader | undefined;
    const entries: RecordEntry[] = [];
    let skipped = false;
    for (const line of raw.split("\n")) {
      if (line.trim() === "") {
        continue;
      }
      const parsed = parseRecordLine(line);
      if (parsed === undefined) {
        skipped = true;
      } else if (parsed.type === "header") {
        header ??= parsed;
      } else if (header === undefined) {
        skipped = true;
      } else {
        entries.push(parsed);
      }
    }
    if (header === undefined) {
      return undefined;
    }
    if (skipped && !warnedFiles.has(filePath)) {
      warnedFiles.add(filePath);
      deps.onWarning(`세션 기록의 일부 줄을 읽지 못했어요: ${filePath}`);
    }
    return { header, entries };
  }

  async function jsonlFilesIn(dir: string): Promise<string[]> {
    try {
      const names = await readdir(dir);
      return names.filter((name) => name.endsWith(".jsonl")).map((name) => join(dir, name));
    } catch {
      return [];
    }
  }

  /** 캐시와 크기·수정 시각이 같으면 캐시를, 아니면 파일을 읽어 SDK 세션 id를 모은다. 읽을 수 없으면 undefined */
  async function ownerEntryOf(filePath: string, cached: OwnerCacheEntry | undefined): Promise<OwnerCacheEntry | undefined> {
    let size: number;
    let mtimeMs: number;
    try {
      ({ size, mtimeMs } = await stat(filePath));
    } catch {
      return undefined;
    }
    if (cached !== undefined && cached.size === size && cached.mtimeMs === mtimeMs) {
      return cached;
    }
    const parsed = await readParsed(filePath);
    if (parsed === undefined) {
      return undefined;
    }
    const runnerStates = parsed.entries.flatMap((entry) => (entry.type === "runner_state" ? [entry.state] : []));
    const sdkSessionIds = new Set<string>();
    for (const state of [parsed.header.runner.state, ...runnerStates]) {
      const id = sdkSessionIdOf(state);
      if (id !== undefined) {
        sdkSessionIds.add(id);
      }
    }
    return { size, mtimeMs, sdkSessionIds: [...sdkSessionIds] };
  }

  function writerFor(header: RecordHeader, writeHeader: boolean): RecordWriter {
    const filePath = filePathOf(header.sessionId, header.cwd);
    let queue: Promise<void> = Promise.resolve();
    let warned = false;
    let folderReady = false;

    function enqueue(line: string): void {
      queue = queue.then(async () => {
        try {
          if (!folderReady) {
            await mkdir(join(sessionsDir, projectKey(header.cwd)), { recursive: true });
            folderReady = true;
          }
          await appendFile(filePath, `${line}\n`, "utf8");
        } catch (error) {
          if (!warned) {
            warned = true;
            const reason = error instanceof Error ? error.message : String(error);
            deps.onWarning(`세션 기록을 쓰지 못했어요: ${reason}`);
          }
        }
      });
    }

    if (writeHeader) {
      enqueue(JSON.stringify(header));
    }
    return {
      append(entry) {
        enqueue(JSON.stringify(entry));
      },
      flush() {
        return queue;
      },
    };
  }

  function linesOf(items: readonly (RecordHeader | RecordEntry)[]): string {
    return items.map((item) => `${JSON.stringify(item)}\n`).join("");
  }

  return {
    create(header) {
      return writerFor(header, true);
    },

    async writeWhole(header, entries) {
      const filePath = filePathOf(header.sessionId, header.cwd);
      const temp = `${filePath}.tmp`;
      await mkdir(join(sessionsDir, projectKey(header.cwd)), { recursive: true });
      await writeFile(temp, linesOf([header, ...entries]), "utf8");
      await rename(temp, filePath);
    },

    async appendWhole(header, entries) {
      if (entries.length === 0) return;
      await appendFile(filePathOf(header.sessionId, header.cwd), linesOf(entries), "utf8");
    },

    reopen(header) {
      return writerFor(header, false);
    },

    async open(sessionId, cwd) {
      const parsed = await readParsed(filePathOf(sessionId, cwd));
      if (parsed === undefined) {
        return undefined;
      }
      const record: SessionRecord = { header: parsed.header, entries: parsed.entries };
      const state = lastRunnerState(parsed);
      if (state !== undefined) {
        record.runnerState = state;
      }
      const title = lastTitle(parsed.entries);
      if (title !== undefined) {
        record.title = title;
      }
      return record;
    },

    async list(cwd, limit) {
      const files = await jsonlFilesIn(join(sessionsDir, projectKey(cwd)));
      const dated: { filePath: string; mtimeMs: number }[] = [];
      for (const filePath of files) {
        try {
          dated.push({ filePath, mtimeMs: (await stat(filePath)).mtimeMs });
        } catch {
          // 그 사이 사라진 파일은 목록에서 뺀다
        }
      }
      dated.sort((a, b) => b.mtimeMs - a.mtimeMs);

      // 최근 파일부터 읽다가 유효한 요약이 limit개 모이면 멈춘다
      const summaries: RecordSummary[] = [];
      for (const { filePath, mtimeMs } of dated) {
        if (summaries.length >= limit) {
          break;
        }
        const parsed = await readParsed(filePath);
        if (parsed === undefined) {
          continue;
        }
        const summary: RecordSummary = {
          sessionId: parsed.header.sessionId,
          title: titleOf(parsed.entries),
          lastModified: mtimeMs,
          runnerId: parsed.header.runner.id,
        };
        if (parsed.header.persona !== undefined) {
          summary.persona = parsed.header.persona;
        }
        summaries.push(summary);
      }
      return summaries;
    },

    async findBySdkSessionId(previous = {}) {
      const ids = new Set<string>();
      const cache: OwnerCache = {};
      let projects: string[];
      try {
        projects = await readdir(sessionsDir);
      } catch {
        return { ids, cache };
      }
      for (const project of projects) {
        for (const filePath of await jsonlFilesIn(join(sessionsDir, project))) {
          const key = `${project}/${basename(filePath)}`;
          const entry = await ownerEntryOf(filePath, previous[key]);
          if (entry === undefined) {
            continue;
          }
          cache[key] = entry;
          for (const id of entry.sdkSessionIds) {
            ids.add(id);
          }
        }
      }
      return { ids, cache };
    },

    async has(sessionId, cwd) {
      try {
        await stat(filePathOf(sessionId, cwd));
        return true;
      } catch {
        return false;
      }
    },

    pathOf: filePathOf,
  };
}
