import { readdir, readFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { withFileLock } from "../../harness/fileLock.js";
import { isMissingFile, personasDir, writeJsonAtomically } from "../store.js";
import { emptyMemoryFile, mergeMemoryFiles, parseMemoryFile, trimSessions } from "./experience.js";
import type { MemoryFile } from "./experience.js";

const MEMORIES_SUFFIX = ".memories.json";
const BROKEN_MEMORIES_WARNING = "기억 파일이 깨져 새로 시작합니다";
export function memoriesPath(name: string, dir: string = personasDir()): string {
  return join(dir, `${name}${MEMORIES_SUFFIX}`);
}

/** 파일이 없으면 undefined. JSON·형식이 깨졌으면 "broken". */
async function readMemoryFile(filePath: string): Promise<MemoryFile | "broken" | undefined> {
  let raw: string;
  try {
    raw = await readFile(filePath, "utf8");
  } catch (error) {
    if (isMissingFile(error)) {
      return undefined;
    }
    throw error;
  }
  try {
    return parseMemoryFile(JSON.parse(raw)) ?? "broken";
  } catch {
    return "broken";
  }
}

/** 디스크의 현재 기억. 없거나 깨졌으면 undefined이고 파일을 옮기지 않는다. */
export async function readMemories(name: string, dir: string = personasDir()): Promise<MemoryFile | undefined> {
  const file = await readMemoryFile(memoriesPath(name, dir));
  return file === "broken" ? undefined : file;
}

/**
 * 그 세션 id를 등록한 인격 이름. 이전 대화 옮기기가 기록 머리의 인격을 정할 때 쓴다(하네스는 인격을 import하지 않는다).
 * 폴더가 없거나 등록한 인격이 없으면 undefined. 깨졌거나 읽지 못하는 기억 파일은 건너뛰고 옮기지 않는다.
 */
export async function findPersonaBySession(sessionId: string, dir: string = personasDir()): Promise<string | undefined> {
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch (error) {
    if (isMissingFile(error)) {
      return undefined;
    }
    throw error;
  }
  const names = entries.filter((entry) => entry.endsWith(MEMORIES_SUFFIX)).map((entry) => entry.slice(0, -MEMORIES_SUFFIX.length));
  for (const name of names.sort()) {
    const file = await readMemories(name, dir).catch(() => undefined);
    if (file?.sessions.some((session) => session.sessionId === sessionId) === true) {
      return name;
    }
  }
  return undefined;
}

/** 없으면 빈 기억, 깨졌으면 .broken으로 옮기고 경고와 함께 빈 기억. */
export async function loadMemories(
  name: string,
  dir: string = personasDir(),
): Promise<{ file: MemoryFile; warning?: string }> {
  const filePath = memoriesPath(name, dir);
  const file = await readMemoryFile(filePath);
  if (file === undefined) {
    return { file: emptyMemoryFile() };
  }
  if (file === "broken") {
    await rename(filePath, `${filePath}.broken`);
    return { file: emptyMemoryFile(), warning: BROKEN_MEMORIES_WARNING };
  }
  return { file };
}

/**
 * 잠근 채로 디스크 파일을 다시 읽어 합친 뒤 쓴다. 같은 인격으로 claud3를 두 개 띄워도 서로의 기록을 지우지 않는다.
 * 디스크 파일이 없거나 깨졌으면 합치지 않는다. 오래 못 읽은 세션은 디스크에서도 뺀다(합집합으로 되살아나지 않게).
 * 합친 결과를 돌려준다.
 */
export async function saveMemories(
  name: string,
  file: MemoryFile,
  dir: string = personasDir(),
  now: Date = new Date(),
): Promise<MemoryFile> {
  const filePath = memoriesPath(name, dir);
  return withFileLock(filePath, async () => {
    const onDisk = await readMemoryFile(filePath);
    const merged = onDisk === undefined || onDisk === "broken" ? file : mergeMemoryFiles(onDisk, file);
    const trimmed: MemoryFile = { ...merged, sessions: trimSessions(merged.sessions, now) };
    await writeJsonAtomically(filePath, trimmed);
    return trimmed;
  }, "기억 파일");
}
