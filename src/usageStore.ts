import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

const USAGE_FILE_NAME = "usage.json";
const DEFAULT_STARTING_CREDIT_USD = 100;

export interface UsageSnapshot {
  startingCreditUsd: number;
  spentUsd: number;
  /** 시작 잔액을 정한 로컬 날짜(`YYYY-MM-DD`). 옛 파일에는 없다 */
  startedOn?: string;
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export function configDir(): string {
  return process.env.CLAUD3_CONFIG_DIR ?? join(homedir(), ".config", "claud3");
}

function defaultSnapshot(): UsageSnapshot {
  return { startingCreditUsd: DEFAULT_STARTING_CREDIT_USD, spentUsd: 0 };
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function parseSnapshot(raw: string): UsageSnapshot {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === "object" && parsed !== null) {
      const { startingCreditUsd, spentUsd, startedOn } = parsed as Record<string, unknown>;
      if (isFiniteNumber(startingCreditUsd) && isFiniteNumber(spentUsd)) {
        const snapshot: UsageSnapshot = { startingCreditUsd, spentUsd };
        if (typeof startedOn === "string" && DATE_PATTERN.test(startedOn)) {
          snapshot.startedOn = startedOn;
        }
        return snapshot;
      }
    }
  } catch {
    // 깨진 JSON은 기본값으로 취급한다.
  }
  return defaultSnapshot();
}

export async function readUsage(dir: string = configDir()): Promise<UsageSnapshot> {
  try {
    return parseSnapshot(await readFile(join(dir, USAGE_FILE_NAME), "utf8"));
  } catch {
    return defaultSnapshot();
  }
}

/** 읽고-더하고-쓰기가 겹치면 갱신이 사라지고 같은 임시 파일 이름이 충돌하므로 한 줄로 세운다. */
let writeQueue: Promise<unknown> = Promise.resolve();

export function addUsage(costUsd: number, dir: string = configDir()): Promise<UsageSnapshot> {
  const run = writeQueue.then(
    () => addUsageNow(costUsd, dir),
    () => addUsageNow(costUsd, dir),
  );
  writeQueue = run.catch(() => undefined);
  return run;
}

/** 기다리지 않는 기록(인격의 반응 판단·조사 비용). 실패하면 알리기만 하고 거부된 promise를 남기지 않는다. */
export async function recordUsageInBackground(
  costUsd: number,
  onError: (message: string) => void,
  dir: string = configDir(),
): Promise<void> {
  try {
    await addUsage(costUsd, dir);
  } catch (error) {
    onError(`사용량을 기록하지 못했습니다: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function addUsageNow(costUsd: number, dir: string): Promise<UsageSnapshot> {
  const current = await readUsage(dir);
  if (!Number.isFinite(costUsd) || costUsd < 0) {
    return current;
  }
  return writeSnapshot({ ...current, spentUsd: current.spentUsd + costUsd }, dir);
}

async function writeSnapshot(next: UsageSnapshot, dir: string): Promise<UsageSnapshot> {
  await mkdir(dir, { recursive: true });
  const filePath = join(dir, USAGE_FILE_NAME);
  const tempPath = `${filePath}.${process.pid}.tmp`;
  await writeFile(tempPath, JSON.stringify(next, null, 2), "utf8");
  await rename(tempPath, filePath);
  return next;
}

/** 시작 잔액을 새로 정한다. 누적 사용액은 0으로, 날짜는 오늘로 되돌린다. */
export function resetStartingCredit(
  usd: number,
  today: string,
  dir: string = configDir(),
): Promise<UsageSnapshot> {
  if (!Number.isFinite(usd) || usd < 0) {
    return Promise.reject(new Error("시작 잔액은 0 이상의 숫자여야 합니다"));
  }
  if (!DATE_PATTERN.test(today)) {
    return Promise.reject(new Error("날짜는 YYYY-MM-DD 형식이어야 합니다"));
  }
  const next: UsageSnapshot = { startingCreditUsd: usd, spentUsd: 0, startedOn: today };
  const run = writeQueue.then(
    () => writeSnapshot(next, dir),
    () => writeSnapshot(next, dir),
  );
  writeQueue = run.catch(() => undefined);
  return run;
}

export function remainingCreditUsd(snapshot: UsageSnapshot): number {
  return Math.max(0, snapshot.startingCreditUsd - snapshot.spentUsd);
}
