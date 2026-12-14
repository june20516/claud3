import { mkdir, rm, stat } from "node:fs/promises";
import { dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { isMissingFile } from "./store.js";

/** 잠금을 기다리는 최대 시간. 넘기면 저장 실패로 처리해 다음 기록 때 다시 시도한다. */
const LOCK_WAIT_MS = 3_000;
const LOCK_RETRY_MS = 25;
/** 이보다 오래된 잠금은 죽은 프로세스가 남긴 것으로 보고 치운다(저장 한 번은 수 ms면 끝난다). */
const LOCK_STALE_MS = 10_000;

function isAlreadyExists(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "EEXIST";
}

async function isStaleLock(lockPath: string): Promise<boolean> {
  try {
    return Date.now() - (await stat(lockPath)).mtimeMs > LOCK_STALE_MS;
  } catch (error) {
    if (isMissingFile(error)) {
      return false;
    }
    throw error;
  }
}

/**
 * <파일>.lock 디렉터리로 잠그고 task를 실행한다. mkdir은 원자적이라 같은 인격의 다른 프로세스(와 같은 프로세스의
 * 다른 저장)가 "다시 읽기 → 합치기 → 쓰기" 사이에 끼어들지 못한다.
 */
export async function withFileLock<T>(filePath: string, task: () => Promise<T>, label: string): Promise<T> {
  const lockPath = `${filePath}.lock`;
  await mkdir(dirname(filePath), { recursive: true });
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      await mkdir(lockPath);
      break;
    } catch (error) {
      if (!isAlreadyExists(error)) {
        throw error;
      }
      if (await isStaleLock(lockPath)) {
        await rm(lockPath, { recursive: true, force: true });
        continue;
      }
      if (Date.now() >= deadline) {
        throw new Error(`${label} 잠금을 얻지 못했습니다`);
      }
      await sleep(LOCK_RETRY_MS);
    }
  }
  try {
    return await task();
  } finally {
    await rm(lockPath, { recursive: true, force: true });
  }
}
