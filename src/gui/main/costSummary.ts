import { open, stat } from "node:fs/promises";
import { basename } from "node:path";
import {
  estimateCost,
  WEB_SEARCH_USD_PER_REQUEST,
  type CostApprox,
  type PriceTable,
} from "../../harness/pricing.js";
import { parseUsageLines, usageLogPath, type UsageCall } from "../../usageLog.js";
import { readUsage, remainingCreditUsd, type UsageSnapshot } from "../../usageStore.js";
import type { CostBrief, CostDetail, CostRow, PeriodCost } from "../shared/ipc.js";
import { periodCost } from "./confirmedCost.js";
import type { ConfirmedFile } from "./costSync.js";

export interface CostFs {
  stat(path: string): Promise<{ size: number }>;
  /** `start` 바이트부터 끝까지 읽는다 */
  readFrom(path: string, start: number): Promise<Buffer>;
}

export const defaultCostFs: CostFs = {
  stat: (path) => stat(path),
  async readFrom(path, start) {
    const handle = await open(path, "r");
    try {
      const { size } = await handle.stat();
      const buffer = Buffer.alloc(Math.max(0, size - start));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
      return buffer.subarray(0, bytesRead);
    } finally {
      await handle.close();
    }
  },
};

interface FileCache {
  size: number;
  consumed: number;
  calls: UsageCall[];
}

interface CostReaderParams {
  dir: string;
  now: () => Date;
  onWarning: (message: string) => void;
  fs?: CostFs;
  /** 모델별 금액이 없는 옛 줄을 어림하는 가격표. 계산할 때마다 읽는다. 없으면 기본 가격표 */
  priceTable?: () => PriceTable;
  /** 확정 금액(`confirmed.json`). 없거나 던지면 추정만 쓴다. 경고는 부르는 쪽 몫 */
  readConfirmed?: () => Promise<ConfirmedFile | undefined>;
  /** 비용 패널에 보일 동기화 상태. 없으면 disabled */
  syncState?: () => CostDetail["syncState"];
}

export interface CostReader {
  detail(sessionId: string | undefined): Promise<CostDetail>;
  brief(sessionId: string | undefined): Promise<CostBrief>;
}

function isMissing(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "ENOENT";
}

/** 로컬 날짜 `YYYY-MM-DD` */
export function dayKey(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

/** 시각순 안정 정렬. 시각을 읽을 수 없는 줄은 바로 앞 줄의 시각을 이어받아 자리를 지킨다. */
function sortByAt(calls: UsageCall[]): UsageCall[] {
  let last = Number.NEGATIVE_INFINITY;
  return calls
    .map((call) => {
      const time = new Date(call.at).getTime();
      if (!Number.isNaN(time)) last = time;
      return { call, key: last };
    })
    .sort((a, b) => a.key - b.key)
    .map((entry) => entry.call);
}

/** 잔액에 확정을 쓰기 시작하는 시각(spec D23): startedAt, 없으면 startedOn 다음 날 로컬 0시 */
function balanceStart(usage: UsageSnapshot): { at: Date; exact: boolean } | undefined {
  if (usage.startedAt) return { at: new Date(usage.startedAt), exact: true };
  const match = usage.startedOn ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(usage.startedOn) : null;
  if (!match) return undefined;
  return { at: new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + 1), exact: false };
}

/** from이 든 달부터 to가 든 달까지 각 달의 1일 */
function monthsBetween(from: Date, to: Date): Date[] {
  const months: Date[] = [];
  for (let month = new Date(from.getFullYear(), from.getMonth(), 1); month <= to; ) {
    months.push(month);
    month = new Date(month.getFullYear(), month.getMonth() + 1, 1);
  }
  return months;
}

/** 시각을 읽을 수 없는 호출을 기간 금액의 추정에 더한다 */
function withUnplacedCalls(cost: PeriodCost, unplaced: UsageCall[]): PeriodCost {
  const extra = sum(unplaced);
  if (extra === 0) return cost;
  return {
    ...cost,
    usd: cost.usd + extra,
    ...(cost.estimatedUsd === undefined ? {} : { estimatedUsd: cost.estimatedUsd + extra }),
  };
}

/** 기록 파일의 시각 범위 끝으로 쓸 먼 미래 */
const FAR_FUTURE = new Date(8.64e15);

function sum(calls: UsageCall[]): number {
  return calls.reduce((total, call) => total + call.usd, 0);
}

type ModelApprox = CostRow["models"][number]["approx"];

/**
 * 모델 한 줄의 어림 표시. 지금 가격표로 어림한 금액이면 그 어림을, 기록한 금액이면 기록 때의 어림 여부를 따른다
 * (그 뒤 가격표가 바뀌어도 정확했던 금액에 표시를 붙이지 않는다).
 * 한계: 줄의 `approx`는 호출 전체에 하나라, 여러 모델이 든 줄에서는 어느 모델의 금액이 어림인지 모른다.
 * 그때는 지금 가격표에서도 어림인 모델에만 표시하고, 나머지 모델에는 줄의 어림을 옮기지 않는다
 */
function modelApprox(call: UsageCall, priceApprox: ModelApprox, recorded: boolean, onlyModel: boolean): ModelApprox {
  if (!recorded) return priceApprox;
  if (call.approx === undefined) return undefined;
  if (priceApprox !== undefined) return priceApprox;
  return onlyModel ? call.approx : undefined;
}

/** 금액은 기록한 `modelUsd`를 쓰고, 없는 옛 줄만 지금 가격표로 어림한다 */
function modelEntries(call: UsageCall, table: PriceTable | undefined): CostRow["models"] {
  const only = Object.keys(call.models).length === 1;
  return Object.entries(call.models).map(([model, usage]) => {
    const cost = estimateCost(model, usage, table);
    const recorded = call.modelUsd?.[model];
    const entry: CostRow["models"][number] = {
      model,
      sent: usage.input + usage.cacheRead + usage.cacheWrite,
      received: usage.output,
      usd: recorded ?? cost.usd + usage.webSearchRequests * WEB_SEARCH_USD_PER_REQUEST,
    };
    const approx = modelApprox(call, cost.approx, recorded !== undefined, only);
    if (approx) entry.approx = approx;
    return entry;
  });
}

function personaGroup(calls: UsageCall[]): NonNullable<CostRow["persona"]> {
  const byPurpose = new Map<string, { count: number; usd: number }>();
  for (const call of calls) {
    const purpose = call.purpose ?? call.kind;
    const entry = byPurpose.get(purpose) ?? { count: 0, usd: 0 };
    entry.count += 1;
    entry.usd += call.usd;
    byPurpose.set(purpose, entry);
  }
  return {
    count: calls.length,
    usd: sum(calls),
    byPurpose: [...byPurpose].map(([purpose, entry]) => ({ purpose, ...entry })),
  };
}

/** 세션 줄 → 턴별 목록. 턴 앞에 쌓인 인격 호출은 그 턴 줄에, 마지막 턴 뒤의 것은 빈 마지막 줄에 묶는다. */
function buildRows(sessionCalls: UsageCall[], table: PriceTable | undefined): CostRow[] {
  const rows: CostRow[] = [];
  let pending: UsageCall[] = [];
  for (const call of sessionCalls) {
    if (call.kind !== "turn") {
      pending.push(call);
    } else {
      const row: CostRow = { at: call.at, models: modelEntries(call, table), usd: call.usd };
      if (call.approx) row.approx = call.approx as CostApprox;
      if (pending.length > 0) row.persona = personaGroup(pending);
      pending = [];
      rows.push(row);
    }
  }
  if (pending.length > 0) {
    rows.push({ at: pending[pending.length - 1].at, models: [], usd: 0, persona: personaGroup(pending) });
  }
  return rows;
}

export function createCostReader(params: CostReaderParams): CostReader {
  const fs = params.fs ?? defaultCostFs;
  const caches = new Map<string, FileCache>();
  const warned = new Set<string>();
  let queue: Promise<unknown> = Promise.resolve();

  /** 파일의 줄을 돌려준다. 읽지 못하면 failed. */
  async function load(path: string): Promise<{ calls: UsageCall[]; failed: boolean }> {
    const cached = caches.get(path);
    try {
      const { size } = await fs.stat(path);
      let cache = cached;
      if (cache && size < cache.size) cache = undefined;
      if (cache && size === cache.size) return { calls: cache.calls, failed: false };
      const start = cache?.consumed ?? 0;
      const text = (await fs.readFrom(path, start)).toString("utf8");
      const parsed = parseUsageLines(text, () => {
        const name = basename(path);
        if (warned.has(name)) return;
        warned.add(name);
        params.onWarning(`비용 기록 ${name}에 읽지 못한 줄이 있어 건너뛰었습니다`);
      });
      const next: FileCache = {
        size,
        consumed: start + parsed.consumed,
        calls: [...(cache?.calls ?? []), ...parsed.calls],
      };
      caches.set(path, next);
      return { calls: next.calls, failed: false };
    } catch (error) {
      if (isMissing(error)) {
        caches.delete(path);
        return { calls: [], failed: false };
      }
      return { calls: cached?.calls ?? [], failed: true };
    }
  }

  async function readConfirmedSafely(): Promise<ConfirmedFile | undefined> {
    try {
      return await params.readConfirmed?.();
    } catch {
      return undefined;
    }
  }

  /**
   * 잔액(spec D23). 확정이 없거나 시작점을 모르면 `usage.json` 그대로. startedAt이면 그 시각부터 확정+추정,
   * startedOn만 있으면 그 다음 날 0시부터의 추정을 확정+추정으로 바꾸고 그 전은 spentUsd로 둔다.
   * `confirmed`는 뺀 사용분이 모두 확정분일 때만 참이다(화면이 ≈를 떼는 근거). 추정이 조금이라도 섞이면 거짓.
   */
  async function remaining(
    usage: UsageSnapshot,
    confirmed: ConfirmedFile | undefined,
    now: Date,
  ): Promise<{ usd: number; confirmed: boolean; failed: boolean }> {
    const base = { usd: remainingCreditUsd(usage), confirmed: false, failed: false };
    const start = balanceStart(usage);
    if (!confirmed || !start || Number.isNaN(start.at.getTime()) || start.at > now) return base;
    const files = await Promise.all(monthsBetween(start.at, now).map((month) => load(usageLogPath(params.dir, month))));
    const calls = files.flatMap((file) => file.calls);
    const failed = files.some((file) => file.failed);
    // 시각을 읽을 수 없는 줄은 시작 뒤에 쓴 것으로 보고 추정에 더한다(이번 달처럼)
    const unplaced = calls.filter((call) => Number.isNaN(new Date(call.at).getTime()));
    const since = withUnplacedCalls(periodCost({ from: start.at, to: FAR_FUTURE, calls, confirmed }), unplaced);
    if (since.confirmedUsd === undefined) return { ...base, failed };
    // 시작 시각을 모르는 옛 파일에서 확정으로 바꾸지 못한 그 전 사용분. 추정이다.
    // 시각 없는 줄은 since에 넣었으니 여기서도 빼 두 번 세지 않는다
    const estimatedSince = withUnplacedCalls(periodCost({ from: start.at, to: FAR_FUTURE, calls }), unplaced).usd;
    const spentBefore = start.exact ? 0 : usage.spentUsd - estimatedSince;
    // 읽지 못한 기록 파일이 있으면 그 사용분을 모르니 확정이라 하지 않는다.
    // spentBefore의 1센트 절반 아래는 부동소수점 오차로 본다
    const allConfirmed = !failed && since.estimatedUsd === 0 && Math.abs(spentBefore) < 0.005;
    return {
      usd: Math.max(0, usage.startingCreditUsd - spentBefore - since.usd),
      confirmed: allConfirmed,
      failed,
    };
  }

  async function compute(sessionId: string | undefined): Promise<CostDetail> {
    const now = params.now();
    const previousMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const [previous, current, usage, confirmed] = await Promise.all([
      sessionId === undefined ? { calls: [], failed: false } : load(usageLogPath(params.dir, previousMonth)),
      load(usageLogPath(params.dir, now)),
      readUsage(params.dir),
      readConfirmedSafely(),
    ]);
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const tomorrowStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const nextMonthStart = new Date(now.getFullYear(), now.getMonth() + 1, 1);
    const today = periodCost({ from: todayStart, to: tomorrowStart, calls: current.calls, confirmed });
    // 이번 달 파일의 시각을 읽을 수 없는 줄은 기간을 정할 수 없지만 이번 달에 쓴 것이라 확정 여부와 상관없이 추정에 더한다
    const month = withUnplacedCalls(
      periodCost({ from: monthStart, to: nextMonthStart, calls: current.calls, confirmed }),
      current.calls.filter((call) => Number.isNaN(new Date(call.at).getTime())),
    );
    const balance = await remaining(usage, confirmed, now);
    const sessionCalls =
      sessionId === undefined
        ? []
        : [...previous.calls, ...current.calls].filter((call) => call.sessionId === sessionId);
    const confirmedUntil = today.confirmedUntil ?? month.confirmedUntil;
    return {
      sessionUsd: sum(sessionCalls),
      today,
      month,
      startingCreditUsd: usage.startingCreditUsd,
      remainingUsd: balance.usd,
      remainingConfirmed: balance.confirmed,
      ...(confirmedUntil ? { confirmedUntil } : {}),
      syncState: params.syncState?.() ?? "disabled",
      ...(usage.startedOn ? { startedOn: usage.startedOn } : {}),
      rows: buildRows(sortByAt(sessionCalls), params.priceTable?.()),
      readFailed: previous.failed || current.failed || balance.failed,
    };
  }

  /** 같은 파일 캐시를 겹쳐 갱신하지 않게 한 줄로 세운다. */
  function serialized(sessionId: string | undefined): Promise<CostDetail> {
    const run = queue.then(
      () => compute(sessionId),
      () => compute(sessionId),
    );
    queue = run.catch(() => undefined);
    return run;
  }

  return {
    detail: serialized,
    async brief(sessionId) {
      const detail = await serialized(sessionId);
      return {
        sessionUsd: detail.sessionUsd,
        today: detail.today,
        remaining: { usd: detail.remainingUsd, confirmed: detail.remainingConfirmed },
      };
    },
  };
}
