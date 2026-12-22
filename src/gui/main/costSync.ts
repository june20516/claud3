import { join } from "node:path";
import { isRecord } from "../../harness/guards.js";
import { readJsonFile, writeFileAtomic } from "../../harness/store/jsonFile.js";
import type { AppKeyChoice, CostSyncErrorCode, CostSyncStatus } from "../shared/ipc.js";
import { ANTHROPIC_API_BASE, ANTHROPIC_VERSION, isUnauthorized, type FetchLike } from "./keyCheck.js";

/** 자동 동기화 간격(spec D11) */
export const SYNC_INTERVAL_MS = 3_600_000;

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** 비용 API 한 요청의 최대 범위 */
const CHUNK_MS = 31 * DAY_MS;
/** 동기화와 보관의 최근 범위 */
const KEEP_MS = 365 * DAY_MS;
/** 비용 API가 받는 가장 이른 시각 */
const EARLIEST_MS = Date.parse("2026-01-01T00:00:00Z");
const COST_BETA = "analytics-usage-cost-2026-08-24";

/** 비용·키 목록 API 실패. code만 담고 키 값·서버 응답 글은 담지 않는다 */
export class CostApiError extends Error {
  constructor(readonly code: CostSyncErrorCode) {
    super(`비용 API 호출 실패: ${code}`);
    this.name = "CostApiError";
  }
}

/** 키가 바뀌거나 멈춰 이 동기화의 결과를 더는 쓰지 않는다 */
class StaleRunError extends Error {}

/** 쪽 커서가 만료됐다(410). 그 구간을 첫 쪽부터 다시 받는다 */
class PageGoneError extends Error {}

export interface ConfirmedFile {
  apiKeyId: string;
  /** 마지막 응답의 data_refreshed_at */
  refreshedAt: string;
  syncedAt: string;
  /** 받은 범위의 시작(UTC 정각 ISO). 이 시각부터 기준 시각까지 행이 없는 묶음은 0이다 */
  coveredFrom: string;
  /** UTC 정각 ISO 시각 → USD */
  hours: Record<string, number>;
}

export interface CostSyncDeps {
  adminKey(): Promise<string | undefined>;
  /** 앱 API 키. 없으면 undefined(키 id를 hint로 찾지 못해 고르게 한다) */
  appKey(): Promise<string | undefined>;
  fetch: FetchLike;
  dir: string;
  now(): Date;
  /** 시작 잔액을 정한 로컬 날짜(YYYY-MM-DD) */
  startedOn(): Promise<string | undefined>;
  readKeyId(): string | undefined;
  /**
   * 키 id를 설정에 쓴다. `changedAt`(ISO)이 있으면 같은 쓰기로 `keys.api.changedAt`도 그 시각으로 둔다
   * (hint로 저장된 id를 바로잡았을 때, 그 앞 시간을 다음 동기화부터도 옛 키의 시간으로 보게)
   */
  writeKeyId(id: string | undefined, changedAt?: string): Promise<void>;
  /** API 키를 마지막으로 바꾼 시각(ISO). 그 앞 시간은 옛 키로 쓴 것이라 확정으로 보지 않는다 */
  apiKeyChangedAt?(): string | undefined;
  onChange(status: CostSyncStatus): void;
  onWarning(text: string): void;
  /** fn을 ms마다 부르고 멈추는 함수를 돌려준다(기본 setInterval) */
  setTimer?(fn: () => void, ms: number): () => void;
}

export interface CostSync {
  status(): CostSyncStatus;
  syncNow(): Promise<CostSyncStatus>;
  /** Admin 키가 있으면 바로 한 번 동기화하고 1시간마다 다시 한다 */
  start(): void;
  stop(): void;
  /** 멈추고 상태를 그 실패로 둔다(API 키를 바꿨는데 키 id를 설정에서 지우지 못했을 때). 꺼져 있으면 그대로 */
  fail(code: CostSyncErrorCode): void;
  listAppKeys(): Promise<AppKeyChoice[]>;
  /** API·Admin 키를 저장하거나 지웠다 → 멈추고 키 상태에 따라 다시 시작 */
  keysChanged(): void;
}

export function confirmedPath(dir: string): string {
  return join(dir, "usage", "confirmed.json");
}

function validateConfirmed(value: unknown): { value: ConfirmedFile | undefined; warnings: string[] } | undefined {
  if (!isRecord(value)) return undefined;
  const { apiKeyId, refreshedAt, syncedAt, coveredFrom, hours } = value;
  if (typeof apiKeyId !== "string" || typeof refreshedAt !== "string" || typeof syncedAt !== "string") return undefined;
  if (!isRecord(hours)) return undefined;
  const parsed: Record<string, number> = {};
  for (const [hour, usd] of Object.entries(hours)) {
    if (typeof usd !== "number" || !Number.isFinite(usd) || Number.isNaN(Date.parse(hour))) return undefined;
    parsed[hour] = usd;
  }
  // 받은 범위를 모르는 옛 파일은 경고 없이 확정분 없음으로 본다(다음 동기화가 새로 쓴다)
  if (typeof coveredFrom !== "string" || Number.isNaN(Date.parse(coveredFrom))) return { value: undefined, warnings: [] };
  return { value: { apiKeyId, refreshedAt, syncedAt, coveredFrom, hours: parsed }, warnings: [] };
}

/** `usage/confirmed.json`을 읽는다. 없거나 받은 범위를 모르는 옛 파일이면 undefined, 깨졌으면 경고하고 undefined */
export async function readConfirmed(dir: string, onWarning?: (text: string) => void): Promise<ConfirmedFile | undefined> {
  const result = await readJsonFile<ConfirmedFile | undefined>(confirmedPath(dir), validateConfirmed, undefined);
  for (const warning of result.warnings) onWarning?.(warning);
  return result.value;
}

/**
 * 화면 금액에 쓸 확정 파일(spec D12). Admin 키가 없거나(disabled) 키 id를 모르면(needsKeyChoice) 쓰지 않고,
 * 파일의 키 id가 지금 설정의 키 id와 다르면(키를 바꾼 뒤 다음 동기화 전) 옛 키의 파일이라 쓰지 않는다.
 * 동기화가 실패해도(쓰기 실패 말고) 앞 확정 값은 그대로 쓴다.
 * 쓰기 실패(`lastError: "write"`)도 쓰지 않는다
 */
export function usableConfirmed(
  file: ConfirmedFile | undefined,
  current: { status: CostSyncStatus; apiKeyId: string | undefined },
): ConfirmedFile | undefined {
  if (current.status.state === "disabled" || current.status.state === "needsKeyChoice") return undefined;
  // 쓰기 실패(키 id·파일·설정)면 키 id와 파일의 짝을 믿을 수 없다
  if (current.status.lastError === "write") return undefined;
  if (file === undefined || current.apiKeyId === undefined || file.apiKeyId !== current.apiKeyId) return undefined;
  return file;
}

/** 화면 금액용 확정 파일 읽기: 읽을 때마다 파일·동기화 상태·설정의 키 id로 `usableConfirmed`를 거친다 */
export function createConfirmedReader(deps: {
  dir: string;
  status(): CostSyncStatus;
  apiKeyId(): string | undefined;
  onWarning?: (text: string) => void;
}): () => Promise<ConfirmedFile | undefined> {
  return async () =>
    usableConfirmed(await readConfirmed(deps.dir, deps.onWarning), { status: deps.status(), apiKeyId: deps.apiKeyId() });
}

/** `partial_key_hint`(앞부분 `...` 뒷부분)가 앱 키의 앞뒤와 맞는지 */
export function matchKeyHint(appKey: string, hint: string): boolean {
  const at = hint.indexOf("...");
  if (at < 0) return false;
  const prefix = hint.slice(0, at);
  const suffix = hint.slice(at + 3);
  if (prefix === "" || suffix === "" || appKey.length < prefix.length + suffix.length) return false;
  return appKey.startsWith(prefix) && appKey.endsWith(suffix);
}

function floorHour(ms: number): number {
  return Math.floor(ms / HOUR_MS) * HOUR_MS;
}

function ceilHour(ms: number): number {
  return Math.ceil(ms / HOUR_MS) * HOUR_MS;
}

/** 시작 잔액 날짜의 로컬 0시, 없거나 형식이 틀리면 지난달 1일 로컬 0시 */
function rangeStartLocal(startedOn: string | undefined, now: Date): number {
  const match = startedOn ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(startedOn) : null;
  if (match) return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])).getTime();
  return new Date(now.getFullYear(), now.getMonth() - 1, 1).getTime();
}

interface CostPage {
  rows: Array<{ hour: string; cents: number; currency: string }>;
  refreshedAt: string | null;
  nextPage: string | null;
}

function parseCostPage(body: unknown): CostPage {
  if (!isRecord(body) || !Array.isArray(body.data) || typeof body.has_more !== "boolean") throw new CostApiError("format");
  const refreshed = body.data_refreshed_at ?? null;
  if (refreshed !== null && typeof refreshed !== "string") throw new CostApiError("format");
  const next = body.next_page ?? null;
  if (next !== null && typeof next !== "string") throw new CostApiError("format");
  if (body.has_more && next === null) throw new CostApiError("format");
  const rows = body.data.map((row: unknown) => {
    if (!isRecord(row) || !isRecord(row.cost) || typeof row.starting_at !== "string") throw new CostApiError("format");
    const { amount, currency } = row.cost;
    const start = Date.parse(row.starting_at);
    const cents = typeof amount === "string" && amount.trim() !== "" ? Number(amount) : Number.NaN;
    if (!Number.isFinite(cents) || Number.isNaN(start) || typeof currency !== "string") throw new CostApiError("format");
    return { hour: new Date(start).toISOString(), cents, currency };
  });
  return { rows, refreshedAt: refreshed, nextPage: body.has_more ? next : null };
}

interface KeyPage {
  keys: AppKeyChoice[];
  lastId: string | null;
  hasMore: boolean;
}

function parseKeyPage(body: unknown): KeyPage {
  if (!isRecord(body) || !Array.isArray(body.data) || typeof body.has_more !== "boolean") throw new CostApiError("format");
  const keys = body.data.map((row: unknown): AppKeyChoice => {
    if (!isRecord(row) || typeof row.id !== "string" || typeof row.partial_key_hint !== "string") throw new CostApiError("format");
    return {
      id: row.id,
      name: typeof row.name === "string" ? row.name : row.id,
      hint: row.partial_key_hint,
      createdAt: typeof row.created_at === "string" ? row.created_at : "",
    };
  });
  const lastId = typeof body.last_id === "string" ? body.last_id : (keys.at(-1)?.id ?? null);
  return { keys, lastId, hasMore: body.has_more && lastId !== null };
}

function sortedHours(hours: Map<string, number>): Record<string, number> {
  return Object.fromEntries([...hours.entries()].sort(([a], [b]) => a.localeCompare(b)));
}

export function createCostSync(deps: CostSyncDeps): CostSync {
  const setTimer =
    deps.setTimer ??
    ((fn: () => void, ms: number) => {
      const handle = setInterval(fn, ms);
      return () => clearInterval(handle);
    });
  let current: CostSyncStatus = { state: "disabled" };
  let running: { promise: Promise<CostSyncStatus>; epoch: number } | undefined;
  /** 키가 바뀌거나 멈출 때마다 올린다. 앞 시대의 결과는 상태에 반영하지 않는다 */
  let epoch = 0;
  let cancelTimer: (() => void) | undefined;
  let warnedBrokenFile = false;
  const warnedCurrencies = new Set<string>();

  function setStatus(next: CostSyncStatus): void {
    current = next;
    try {
      deps.onChange(next);
    } catch {
      // 알림을 받는 쪽의 실패가 동기화를 멈추거나 처리되지 않은 거절이 되지 않게 한다
    }
  }

  async function getJson(url: string, adminKey: string): Promise<unknown> {
    let response: { status: number; json(): Promise<unknown> };
    try {
      response = await deps.fetch(url, {
        headers: { "x-api-key": adminKey, "anthropic-version": ANTHROPIC_VERSION, "anthropic-beta": COST_BETA },
      });
    } catch {
      throw new CostApiError("network");
    }
    if (isUnauthorized(response.status)) throw new CostApiError("auth");
    if (response.status === 410) throw new PageGoneError();
    if (response.status < 200 || response.status >= 300) throw new CostApiError("network");
    try {
      return await response.json();
    } catch {
      throw new CostApiError("format");
    }
  }

  async function fetchKeys(adminKey: string): Promise<AppKeyChoice[]> {
    const keys: AppKeyChoice[] = [];
    let afterId: string | null = null;
    for (;;) {
      const params = new URLSearchParams({ status: "active", limit: "1000" });
      if (afterId) params.set("after_id", afterId);
      let page: KeyPage;
      try {
        page = parseKeyPage(await getJson(`${ANTHROPIC_API_BASE}/v1/organizations/api_keys?${params}`, adminKey));
      } catch (error) {
        throw error instanceof PageGoneError ? new CostApiError("network") : error;
      }
      keys.push(...page.keys);
      if (!page.hasMore) return keys;
      afterId = page.lastId;
    }
  }

  /** 한 구간(31일 이하)의 모든 쪽. 410이면 첫 쪽부터 한 번 다시 받는다 */
  async function fetchChunk(adminKey: string, keyId: string, start: number, end: number) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await fetchChunkOnce(adminKey, keyId, start, end);
      } catch (error) {
        if (!(error instanceof PageGoneError)) throw error;
        if (attempt >= 1) throw new CostApiError("network");
      }
    }
  }

  async function fetchChunkOnce(adminKey: string, keyId: string, start: number, end: number) {
    const cents = new Map<string, number>();
    let refreshedAt: string | null = null;
    let page: string | null = null;
    do {
      const params = new URLSearchParams({
        starting_at: new Date(start).toISOString(),
        ending_at: new Date(end).toISOString(),
        time_bucket_width: "1h",
        limit: "1000",
      });
      params.append("api_key_ids[]", keyId);
      if (page) params.set("page", page);
      const parsed = parseCostPage(await getJson(`${ANTHROPIC_API_BASE}/v1/organizations/analytics/cost?${params}`, adminKey));
      for (const row of parsed.rows) {
        if (row.currency !== "USD") {
          if (!warnedCurrencies.has(row.currency)) {
            warnedCurrencies.add(row.currency);
            deps.onWarning(`USD가 아닌 비용 행을 건너뛰었습니다: ${row.currency}`);
          }
          continue;
        }
        cents.set(row.hour, (cents.get(row.hour) ?? 0) + row.cents);
      }
      refreshedAt = parsed.refreshedAt ?? refreshedAt;
      page = parsed.nextPage;
    } while (page);
    return { cents, refreshedAt };
  }

  function assertCurrent(myEpoch: number): void {
    if (myEpoch !== epoch) throw new StaleRunError();
  }

  /**
   * 동기화할 키 id. 저장된 id가 있어도 지금 키체인의 앱 키와 hint로 맞춰 본다(키를 바꿨는데 설정에 옛 id가
   * 남았을 때 옛 키로 받지 않게). hint로 하나가 정해지면 그 id이고, 저장된 것과 다르면 바꾼 시각(이번 동기화 시각)과
   * 함께 저장한다(`replaced`). 하나로 정해지지 않거나, 앱 키를 읽지 못하거나, 키 목록을 받지 못하면 저장된(직접 고른) id,
   * 그것도 없으면 고르게 한다(키 목록 실패면 그 오류)
   */
  async function resolveKeyId(adminKey: string, myEpoch: number, now: number): Promise<{ id: string; replaced: boolean } | undefined> {
    const saved = deps.readKeyId();
    const keep = saved === undefined ? undefined : { id: saved, replaced: false };
    const appKey = await deps.appKey().catch(() => undefined);
    if (appKey === undefined) return keep;
    let keys: AppKeyChoice[];
    try {
      keys = await fetchKeys(adminKey);
    } catch (error) {
      // 바로잡기만 건너뛴다. 저장된 id가 없으면 찾을 수 없으므로 그 오류로 끝낸다
      if (keep === undefined) throw error;
      return keep;
    }
    const matches = keys.filter((key) => matchKeyHint(appKey, key.hint));
    if (matches.length !== 1) return keep;
    const id = matches[0].id;
    if (id === saved) return { id, replaced: false };
    // 기다리는 사이 키가 바뀌었으면 옛 키로 찾은 id를 남기지 않는다
    assertCurrent(myEpoch);
    try {
      if (saved === undefined) await deps.writeKeyId(id);
      else await deps.writeKeyId(id, new Date(now).toISOString());
    } catch {
      throw new CostApiError("write");
    }
    return { id, replaced: saved !== undefined };
  }

  function metaOf(source: { syncedAt?: string; refreshedAt?: string } | undefined): { syncedAt?: string; refreshedAt?: string } {
    if (source === undefined) return {};
    return {
      ...(source.syncedAt === undefined ? {} : { syncedAt: source.syncedAt }),
      ...(source.refreshedAt === undefined ? {} : { refreshedAt: source.refreshedAt }),
    };
  }

  async function run(myEpoch: number): Promise<CostSyncStatus> {
    const adminKey = await deps.adminKey().catch(() => undefined);
    if (!adminKey) return { state: "disabled" };
    let meta: { syncedAt?: string; refreshedAt?: string } = {};
    try {
      const previous = await readConfirmed(deps.dir, (text) => {
        if (warnedBrokenFile) return;
        warnedBrokenFile = true;
        deps.onWarning(text);
      });
      meta = metaOf(previous);
      if (myEpoch === epoch) setStatus({ state: "running", ...meta });
      const now = deps.now().getTime();
      const resolved = await resolveKeyId(adminKey, myEpoch, now);
      if (!resolved) return { state: "needsKeyChoice" };
      const keyId = resolved.id;
      const keepFrom = now - KEEP_MS;
      const start = floorHour(Math.max(rangeStartLocal(await deps.startedOn(), deps.now()), keepFrom, EARLIEST_MS));
      const end = ceilHour(now);

      // 앞 값은 모든 구간을 받은 뒤에만 바꾼다(실패하면 그대로 둔다)
      const fetched = new Map<string, number>();
      let refreshedAt: string | null = null;
      for (let from = start; from < end; from += CHUNK_MS) {
        const chunk = await fetchChunk(adminKey, keyId, from, Math.min(from + CHUNK_MS, end));
        for (const [hour, cents] of chunk.cents) fetched.set(hour, (fetched.get(hour) ?? 0) + cents);
        refreshedAt = chunk.refreshedAt ?? refreshedAt;
      }

      // 같은 키이고 앞 파일의 확정(앞 기준 시각까지)이 이번 범위 시작에 닿으면 앞 범위를 잇는다.
      // 그때만 앞 기준 시각 앞의 앞 묶음을 남기고(오래된 묶음은 지움), 아니면 앞 묶음을 모두 버린다
      const sameKey = previous?.apiKeyId === keyId;
      const previousFrom = sameKey ? Date.parse(previous.coveredFrom) : Number.NaN;
      const previousCutoff = sameKey ? floorHour(Date.parse(previous.refreshedAt)) : Number.NaN;
      const extended = !Number.isNaN(previousFrom) && !Number.isNaN(previousCutoff) && previousCutoff >= start ? previous : undefined;
      const hours = new Map<string, number>();
      if (extended) {
        for (const [hour, usd] of Object.entries(extended.hours)) {
          const at = Date.parse(hour);
          // 받은 범위는 새 값으로 덮어쓴다(행이 없는 묶음은 0)
          if (at >= keepFrom && at < start && at + HOUR_MS <= previousCutoff) hours.set(hour, usd);
        }
      }
      for (const [hour, cents] of fetched) hours.set(hour, cents / 100);
      // 남긴 묶음은 keepFrom 뒤 정각부터라 받은 범위도 그보다 이르지 않다
      const joinedFrom = extended ? Math.max(Math.min(previousFrom, start), ceilHour(keepFrom)) : start;
      // API 키를 바꾼 시각 앞은 옛 키로 쓴 시간이다. 새 키의 빈 행으로 확정 0이 되지 않게 받은 범위에서 뺀다
      // 저장된 id를 바로잡았으면 바꾼 시각을 알 수 없으므로(설정 쓰기 실패 등) 이번 동기화 시각을 그 시각으로 본다.
      // 같은 시각을 keys.api.changedAt으로 저장했으므로 다음 동기화부터는 그 값이 같은 일을 한다
      const keyChangedAt = resolved.replaced ? now : Date.parse(deps.apiKeyChangedAt?.() ?? "");
      const coveredFrom = Number.isNaN(keyChangedAt) ? joinedFrom : Math.max(joinedFrom, ceilHour(keyChangedAt));
      const file: ConfirmedFile = {
        apiKeyId: keyId,
        // 응답에 기준 시각이 없으면(아직 내보낸 데이터 없음) 범위 시작으로 둔다. 이번 범위는 추정으로 보고,
        // 앞 범위를 이었으면 그 앞(이번 범위 시작 앞)의 남긴 묶음만 확정이다. 앞 기준 시각을 이으면
        // [범위 시작, 앞 기준 시각)이 행 없는 확정 0이 된다
        refreshedAt: refreshedAt ?? new Date(start).toISOString(),
        syncedAt: new Date(now).toISOString(),
        coveredFrom: new Date(coveredFrom).toISOString(),
        hours: sortedHours(hours),
      };
      assertCurrent(myEpoch);
      try {
        await writeFileAtomic(confirmedPath(deps.dir), `${JSON.stringify(file, null, 2)}\n`);
      } catch (error) {
        deps.onWarning(`confirmed.json을 쓰지 못했습니다: ${error instanceof Error ? error.message : String(error)}`);
        throw new CostApiError("write");
      }
      return { state: "idle", syncedAt: file.syncedAt, refreshedAt: file.refreshedAt };
    } catch (error) {
      // 옛 시대의 결과는 상태에 반영하지 않으므로 지금 상태를 그대로 돌려준다
      if (error instanceof StaleRunError) return current;
      const code: CostSyncErrorCode = error instanceof CostApiError ? error.code : "network";
      return { state: "idle", ...meta, lastError: code };
    }
  }

  function syncNow(): Promise<CostSyncStatus> {
    if (running) {
      // 키가 바뀐 뒤의 요청이면 앞 동기화가 끝난 다음 새로 한다
      if (running.epoch === epoch) return running.promise;
      const again = () => syncNow();
      return running.promise.then(again, again);
    }
    const myEpoch = epoch;
    const promise = run(myEpoch)
      .then((status) => {
        if (myEpoch === epoch) setStatus(status);
        return status;
      })
      .finally(() => {
        running = undefined;
      });
    running = { promise, epoch: myEpoch };
    return promise;
  }

  function stop(): void {
    epoch++;
    cancelTimer?.();
    cancelTimer = undefined;
  }

  function fail(code: CostSyncErrorCode): void {
    stop();
    if (current.state === "disabled") return;
    setStatus({ state: "idle", ...(current.state === "needsKeyChoice" ? {} : metaOf(current)), lastError: code });
  }

  function start(): void {
    stop();
    const myEpoch = epoch;
    void (async () => {
      const adminKey = await deps.adminKey().catch(() => undefined);
      if (myEpoch !== epoch) return;
      if (!adminKey) {
        setStatus({ state: "disabled" });
        return;
      }
      cancelTimer = setTimer(() => void syncNow().catch(() => undefined), SYNC_INTERVAL_MS);
      await syncNow();
    })().catch(() => undefined);
  }

  async function listAppKeys(): Promise<AppKeyChoice[]> {
    const adminKey = await deps.adminKey();
    if (!adminKey) return [];
    return fetchKeys(adminKey);
  }

  return {
    status: () => current,
    syncNow,
    start,
    stop,
    fail,
    listAppKeys,
    keysChanged: start,
  };
}
