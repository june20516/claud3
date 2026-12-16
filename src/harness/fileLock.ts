import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

function isMissingFile(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

/** 잠금을 기다리는 기본 최대 시간. 넘기면 실패로 처리해 다음에 다시 시도한다. */
const LOCK_WAIT_MS = 3_000;
const LOCK_RETRY_MS = 25;
/** 이보다 오래된 잠금은 죽은 프로세스가 남긴 것으로 보고 치운다. */
const LOCK_STALE_MS = 10_000;
/** 잠금 디렉터리 안에 쥔 쪽의 토큰을 적는 파일. 해제·갱신 때 자기 잠금인지 확인한다. */
const OWNER_FILE = "owner";

/** task가 받는 잠금 손잡이 */
export interface HeldLock {
  /**
   * 잠금의 mtime을 지금으로 갱신해 다른 쪽이 낡은 잠금(10초)으로 보고 치우지 않게 한다.
   * 오래 걸리는 작업이 중간중간 부른다. 자기 잠금이 아니거나 실패하면 아무것도 하지 않는다.
   */
  refresh(): Promise<void>;
}

function isAlreadyExists(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "EEXIST";
}

async function isOwnLock(lockPath: string, token: string): Promise<boolean> {
  try {
    return (await readFile(join(lockPath, OWNER_FILE), "utf8")) === token;
  } catch {
    return false;
  }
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

/** 기다리는 시간 안에 잠금을 얻지 못했을 때(다른 쪽이 쥐고 있음) */
export class LockUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LockUnavailableError";
  }
}

/**
 * <파일>.lock 디렉터리로 잠그고 task를 실행한다. mkdir은 원자적이라 다른 프로세스(와 같은 프로세스의
 * 다른 작업)가 "다시 읽기 → 합치기 → 쓰기" 사이에 끼어들지 못한다. 인격 저장과 하네스 세션 옮기기가 함께 쓴다.
 * `waitMs`(기본 3초) 안에 잠금을 얻지 못하면 던진다. 해제는 자기 토큰이 든 잠금일 때만 한다
 * (그 사이 다른 쪽이 낡은 잠금으로 보고 치운 뒤 새로 잡았으면 그 잠금은 두고 간다).
 */
export async function withFileLock<T>(
  filePath: string,
  task: (lock: HeldLock) => Promise<T>,
  label: string,
  options: { waitMs?: number } = {},
): Promise<T> {
  const lockPath = `${filePath}.lock`;
  await mkdir(dirname(filePath), { recursive: true });
  const deadline = Date.now() + (options.waitMs ?? LOCK_WAIT_MS);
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
        throw new LockUnavailableError(`${label} 잠금을 얻지 못했습니다`);
      }
      await sleep(LOCK_RETRY_MS);
    }
  }
  const token = randomUUID();
  try {
    await writeFile(join(lockPath, OWNER_FILE), token, "utf8");
  } catch (error) {
    await rm(lockPath, { recursive: true, force: true });
    throw error;
  }
  const lock: HeldLock = {
    async refresh() {
      if (!(await isOwnLock(lockPath, token))) return;
      const now = new Date();
      await utimes(lockPath, now, now).catch(() => undefined);
    },
  };
  try {
    return await task(lock);
  } finally {
    if (await isOwnLock(lockPath, token)) {
      await rm(lockPath, { recursive: true, force: true });
    }
  }
}
