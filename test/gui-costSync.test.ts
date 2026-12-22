import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CostApiError,
  SYNC_INTERVAL_MS,
  createConfirmedReader,
  createCostSync,
  matchKeyHint,
  readConfirmed,
  usableConfirmed,
  type ConfirmedFile,
} from "../src/gui/main/costSync.js";
import type { FetchLike } from "../src/gui/main/keyCheck.js";
import type { CostSyncStatus } from "../src/gui/shared/ipc.js";

const ADMIN_KEY = "sk-ant-admin01-TOPSECRETVALUE";
const APP_KEY = "sk-ant-api03-R2Dxxxxxxxxxxxxxxxxxxxx-igAA";
const NOW = new Date("2026-12-22T10:30:00Z");
const HOUR = 3_600_000;

interface FakeResponse {
  status: number;
  body?: unknown;
}
type Route = (url: URL) => FakeResponse | Promise<FakeResponse>;

function fakeFetch(route: Route): FetchLike & ReturnType<typeof vi.fn> {
  return vi.fn(async (url: string) => {
    const res = await route(new URL(url));
    return { status: res.status, json: async () => res.body };
  });
}

function keyList(keys: Array<{ id: string; hint: string; name?: string }>): FakeResponse {
  return {
    status: 200,
    body: {
      data: keys.map((k) => ({
        id: k.id,
        name: k.name ?? k.id,
        partial_key_hint: k.hint,
        created_at: "2026-01-02T00:00:00Z",
        status: "active",
        type: "api_key",
      })),
      has_more: false,
      first_id: keys[0]?.id ?? null,
      last_id: keys.at(-1)?.id ?? null,
    },
  };
}

function costPage(rows: Array<{ start: string; amount: string; currency?: string }>, extra: Record<string, unknown> = {}): FakeResponse {
  return {
    status: 200,
    body: {
      data: rows.map((r) => ({
        cost: { amount: r.amount, currency: r.currency ?? "USD", list_amount: r.amount, requests: 1 },
        starting_at: r.start,
        ending_at: new Date(Date.parse(r.start) + HOUR).toISOString(),
        group: {},
      })),
      data_refreshed_at: "2026-12-22T08:02:11Z",
      has_more: false,
      next_page: null,
      ...extra,
    },
  };
}

const MATCHING_KEYS = keyList([
  { id: "apikey_01", hint: "sk-ant-api03-R2D...igAA" },
  { id: "apikey_02", hint: "sk-ant-api03-ZZZ...abcd" },
]);

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "costsync-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

interface Overrides {
  adminKey?: string | undefined;
  keyId?: string | undefined;
  startedOn?: string | undefined;
  route: Route;
  setTimer?: (fn: () => void, ms: number) => () => void;
  apiKeyChangedAt?: string;
  appKey?: () => Promise<string | undefined>;
  now?: () => Date;
}

function makeSync(o: Overrides) {
  let keyId = o.keyId;
  let changedAt = o.apiKeyChangedAt;
  const changes: CostSyncStatus[] = [];
  const warnings: string[] = [];
  const fetch = fakeFetch(o.route);
  // 설정 쓰기 한 번에 키 id와 (바로잡았으면) 바꾼 시각을 함께 남긴다
  const writeKeyId = vi.fn(async (id: string | undefined, at?: string) => {
    keyId = id;
    if (at !== undefined) changedAt = at;
  });
  const sync = createCostSync({
    adminKey: async () => ("adminKey" in o ? o.adminKey : ADMIN_KEY),
    appKey: o.appKey ?? (async () => APP_KEY),
    fetch,
    dir,
    now: o.now ?? (() => NOW),
    startedOn: async () => ("startedOn" in o ? o.startedOn : "2026-12-01"),
    apiKeyChangedAt: () => changedAt,
    readKeyId: () => keyId,
    writeKeyId,
    onChange: (s) => changes.push(s),
    onWarning: (t) => warnings.push(t),
    setTimer: o.setTimer,
  });
  return { sync, fetch, writeKeyId, changes, warnings, keyId: () => keyId, changedAt: () => changedAt };
}

function urls(fetch: ReturnType<typeof vi.fn>): URL[] {
  return fetch.mock.calls.map((c) => new URL(c[0] as string));
}

function costUrls(fetch: ReturnType<typeof vi.fn>): URL[] {
  return urls(fetch).filter((u) => u.pathname === "/v1/organizations/analytics/cost");
}

async function confirmedJson(): Promise<ConfirmedFile> {
  return JSON.parse(await readFile(join(dir, "usage", "confirmed.json"), "utf8")) as ConfirmedFile;
}

async function writeConfirmed(file: ConfirmedFile): Promise<void> {
  await mkdir(join(dir, "usage"), { recursive: true });
  await writeFile(join(dir, "usage", "confirmed.json"), JSON.stringify(file));
}

function route(costs: Route = () => costPage([])): Route {
  return (url) => (url.pathname === "/v1/organizations/api_keys" ? MATCHING_KEYS : costs(url));
}

describe("matchKeyHint", () => {
  it("앞부분은 접두어, 뒷부분은 접미어로 맞춘다", () => {
    expect(matchKeyHint(APP_KEY, "sk-ant-api03-R2D...igAA")).toBe(true);
    expect(matchKeyHint(APP_KEY, "sk-ant-api03-R2D...igAB")).toBe(false);
    expect(matchKeyHint(APP_KEY, "sk-ant-api03-XXX...igAA")).toBe(false);
  });

  it("...가 없거나 키보다 길면 false", () => {
    expect(matchKeyHint(APP_KEY, "sk-ant-api03-R2D")).toBe(false);
    expect(matchKeyHint("sk-ab", "sk-ab...ab")).toBe(false);
  });
});

describe("createCostSync", () => {
  it("Admin 키가 없으면 fetch를 부르지 않고 disabled", async () => {
    const { sync, fetch } = makeSync({ adminKey: undefined, route: route() });
    expect(await sync.syncNow()).toEqual({ state: "disabled" });
    expect(fetch).not.toHaveBeenCalled();
    expect(sync.status()).toEqual({ state: "disabled" });
    expect(await sync.listAppKeys()).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("hint가 하나 맞으면 키 id를 저장하고 그 id로 비용을 부른다", async () => {
    const { sync, fetch, writeKeyId } = makeSync({ route: route() });
    const status = await sync.syncNow();
    expect(writeKeyId).toHaveBeenCalledWith("apikey_01");
    const listUrl = urls(fetch)[0];
    expect(listUrl.pathname).toBe("/v1/organizations/api_keys");
    expect(listUrl.searchParams.get("status")).toBe("active");
    expect(listUrl.searchParams.get("limit")).toBe("1000");
    const cost = costUrls(fetch)[0];
    expect(cost.toString()).toContain("api_key_ids%5B%5D=apikey_01");
    expect(cost.searchParams.get("time_bucket_width")).toBe("1h");
    const init = fetch.mock.calls[1][1] as Parameters<FetchLike>[1];
    expect(init.headers).toEqual({
      "x-api-key": ADMIN_KEY,
      "anthropic-version": "2026-10-21",
      "anthropic-beta": "analytics-usage-cost-2026-08-24",
    });
    expect(status).toMatchObject({ state: "idle", syncedAt: NOW.toISOString(), refreshedAt: "2026-12-22T08:02:11Z" });
    expect(status).not.toHaveProperty("lastError");
  });

  it("키 목록은 has_more면 after_id로 다음 쪽을 부른다", async () => {
    const { sync, fetch } = makeSync({
      route: (url) => {
        if (url.pathname !== "/v1/organizations/api_keys") return costPage([]);
        if (!url.searchParams.get("after_id")) {
          const page = keyList([{ id: "apikey_09", hint: "sk-ant-api03-ZZZ...abcd" }]);
          return { status: 200, body: { ...(page.body as object), has_more: true } };
        }
        return keyList([{ id: "apikey_10", hint: "sk-ant-api03-R2D...igAA" }]);
      },
    });
    await sync.syncNow();
    const lists = urls(fetch).filter((u) => u.pathname === "/v1/organizations/api_keys");
    expect(lists[1].searchParams.get("after_id")).toBe("apikey_09");
    expect(costUrls(fetch)[0].searchParams.getAll("api_key_ids[]")).toEqual(["apikey_10"]);
  });

  it("hint가 여럿이거나 없으면 needsKeyChoice이고 비용을 부르지 않는다", async () => {
    for (const keys of [
      keyList([
        { id: "a", hint: "sk-ant-api03-R2D...igAA" },
        { id: "b", hint: "sk-ant-api03-R2D...igAA" },
      ]),
      keyList([{ id: "c", hint: "sk-ant-api03-ZZZ...abcd" }]),
    ]) {
      const { sync, fetch, writeKeyId } = makeSync({ route: (u) => (u.pathname.endsWith("api_keys") ? keys : costPage([])) });
      expect(await sync.syncNow()).toEqual({ state: "needsKeyChoice" });
      expect(costUrls(fetch)).toHaveLength(0);
      expect(writeKeyId).not.toHaveBeenCalled();
    }
  });

  it("listAppKeys는 active 키를 이름·hint·만든 날로 돌려준다", async () => {
    const { sync } = makeSync({ route: route() });
    expect(await sync.listAppKeys()).toEqual([
      { id: "apikey_01", name: "apikey_01", hint: "sk-ant-api03-R2D...igAA", createdAt: "2026-01-02T00:00:00Z" },
      { id: "apikey_02", name: "apikey_02", hint: "sk-ant-api03-ZZZ...abcd", createdAt: "2026-01-02T00:00:00Z" },
    ]);
  });

  it("listAppKeys 실패는 code를 가진 CostApiError이고 키 값을 담지 않는다", async () => {
    const { sync } = makeSync({ route: () => ({ status: 401, body: { error: { message: ADMIN_KEY } } }) });
    const error: unknown = await sync.listAppKeys().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CostApiError);
    expect((error as CostApiError).code).toBe("auth");
    expect(String((error as Error).message)).not.toContain("TOPSECRET");

    const broken = makeSync({ route: () => ({ status: 200, body: { data: 1 } }) });
    await expect(broken.sync.listAppKeys()).rejects.toMatchObject({ code: "format" });
  });

  it("confirmed.json을 쓰지 못하면 write이고 경고한다", async () => {
    await mkdir(join(dir, "usage", "confirmed.json"), { recursive: true });
    const { sync, warnings } = makeSync({ keyId: "apikey_01", route: () => costPage([]) });
    expect(await sync.syncNow()).toMatchObject({ state: "idle", lastError: "write" });
    expect(warnings.some((w) => w.includes("쓰지 못했습니다"))).toBe(true);
  });

  it("저장된 키 id가 hint로 찾은 키와 같으면 그대로 쓰고 다시 저장하지 않는다", async () => {
    const { sync, fetch, writeKeyId } = makeSync({ keyId: "apikey_01", route: route() });
    await sync.syncNow();
    expect(writeKeyId).not.toHaveBeenCalled();
    expect(costUrls(fetch)[0].searchParams.getAll("api_key_ids[]")).toEqual(["apikey_01"]);
  });

  it("저장된 키 id가 지금 앱 키와 다른 키면(키를 바꾸고 설정을 못 쓴 뒤 등) hint로 찾은 키로 바꾼다", async () => {
    const { sync, fetch, writeKeyId } = makeSync({ keyId: "apikey_old", route: route() });
    await sync.syncNow();
    // 바로잡은 시각(이번 동기화 시각)을 키 id와 같은 쓰기로 남긴다
    expect(writeKeyId).toHaveBeenCalledWith("apikey_01", NOW.toISOString());
    expect(costUrls(fetch)[0].searchParams.getAll("api_key_ids[]")).toEqual(["apikey_01"]);
    expect((await confirmedJson()).apiKeyId).toBe("apikey_01");
  });

  it("키 id를 바로잡았으면 바꾼 시각을 모르므로 이번 동기화 시각 앞은 확정으로 보지 않는다", async () => {
    const { sync } = makeSync({
      keyId: "apikey_old",
      route: route(() => costPage([{ start: "2026-12-20T03:00:00Z", amount: "100" }])),
    });
    await sync.syncNow();
    const file = await confirmedJson();
    expect(Date.parse(file.coveredFrom)).toBeGreaterThanOrEqual(Date.parse(file.syncedAt));
  });

  it("바뀐 키 id를 저장하지 못하면 write이고 옛 키 id로 받지 않는다", async () => {
    const { sync, fetch, writeKeyId } = makeSync({ keyId: "apikey_old", route: route() });
    writeKeyId.mockRejectedValueOnce(new Error("잠금 실패"));
    expect(await sync.syncNow()).toMatchObject({ state: "idle", lastError: "write" });
    expect(costUrls(fetch)).toHaveLength(0);
  });

  it("바로잡은 뒤 다시 동기화해도 받은 범위가 바로잡은 시각 앞으로 넓어지지 않는다", async () => {
    let now = NOW;
    const { sync, keyId } = makeSync({
      keyId: "apikey_old",
      now: () => now,
      route: route(() => ({
        status: 200,
        body: { data: [], data_refreshed_at: new Date(now.getTime() - 2 * HOUR).toISOString(), has_more: false, next_page: null },
      })),
    });
    await sync.syncNow();
    now = new Date(NOW.getTime() + HOUR);
    await sync.syncNow();
    expect(keyId()).toBe("apikey_01");
    const file = await confirmedJson();
    expect(Date.parse(file.coveredFrom)).toBeGreaterThanOrEqual(Math.ceil(NOW.getTime() / HOUR) * HOUR);
  });

  it("처음 hint로 찾은 키 id는 바꾼 시각을 남기지 않는다", async () => {
    const { sync, writeKeyId } = makeSync({ route: route() });
    await sync.syncNow();
    expect(writeKeyId).toHaveBeenCalledWith("apikey_01");
  });

  it("키 목록을 받지 못하면 저장된 키 id로 받는다(바로잡기만 건너뜀)", async () => {
    const { sync, fetch, writeKeyId } = makeSync({
      keyId: "apikey_old",
      route: (url) => (url.pathname === "/v1/organizations/api_keys" ? { status: 500, body: {} } : costPage([])),
    });
    const status = await sync.syncNow();
    expect(status).not.toHaveProperty("lastError");
    expect(writeKeyId).not.toHaveBeenCalled();
    expect(costUrls(fetch)[0].searchParams.getAll("api_key_ids[]")).toEqual(["apikey_old"]);
  });

  it("키 목록을 받지 못하고 저장된 키 id도 없으면 그 오류로 끝난다", async () => {
    const { sync, fetch } = makeSync({
      route: (url) => (url.pathname === "/v1/organizations/api_keys" ? { status: 500, body: {} } : costPage([])),
    });
    expect(await sync.syncNow()).toMatchObject({ state: "idle", lastError: "network" });
    expect(costUrls(fetch)).toHaveLength(0);
  });

  it("hint로 하나로 정해지지 않으면 저장된(직접 고른) 키 id를 쓴다", async () => {
    const { sync, fetch, writeKeyId } = makeSync({
      keyId: "apikey_77",
      route: (url) => (url.pathname === "/v1/organizations/api_keys" ? keyList([{ id: "apikey_02", hint: "sk-ant-api03-ZZZ...abcd" }]) : costPage([])),
    });
    await sync.syncNow();
    expect(writeKeyId).not.toHaveBeenCalled();
    expect(costUrls(fetch)[0].searchParams.getAll("api_key_ids[]")).toEqual(["apikey_77"]);
  });

  it("앱 키를 읽지 못하면 저장된 키 id를 쓴다", async () => {
    const { sync, fetch } = makeSync({
      keyId: "apikey_77",
      appKey: async () => undefined,
      route: route(),
    });
    await sync.syncNow();
    expect(costUrls(fetch)[0].searchParams.getAll("api_key_ids[]")).toEqual(["apikey_77"]);
  });

  it("범위를 31일씩 나누고 has_more·next_page를 따른다", async () => {
    const { sync, fetch } = makeSync({
      keyId: "apikey_01",
      startedOn: "2026-10-01",
      route: (url) => {
        const page = url.searchParams.get("page");
        const start = url.searchParams.get("starting_at") ?? "";
        const isSecond = Date.parse(start) > Date.parse("2026-10-15T00:00:00Z") && Date.parse(start) < Date.parse("2026-11-15T00:00:00Z");
        if (isSecond && !page) return costPage([{ start: "2026-11-05T03:00:00Z", amount: "100" }], { has_more: true, next_page: "p2" });
        if (isSecond && page === "p2") return costPage([{ start: "2026-11-06T03:00:00Z", amount: "250" }]);
        return costPage([]);
      },
    });
    await sync.syncNow();
    const calls = costUrls(fetch);
    expect(calls).toHaveLength(4);
    const firstStart = new Date(2026, 9, 1);
    firstStart.setUTCMinutes(0, 0, 0);
    expect(calls[0].searchParams.get("starting_at")).toBe(firstStart.toISOString());
    // 구간이 이어지고 31일을 넘지 않는다
    const chunks = calls.filter((u) => !u.searchParams.get("page"));
    expect(chunks).toHaveLength(3);
    for (let i = 0; i < chunks.length; i++) {
      const s = Date.parse(chunks[i].searchParams.get("starting_at") ?? "");
      const e = Date.parse(chunks[i].searchParams.get("ending_at") ?? "");
      expect(e - s).toBeLessThanOrEqual(31 * 24 * HOUR);
      if (i > 0) expect(chunks[i - 1].searchParams.get("ending_at")).toBe(chunks[i].searchParams.get("starting_at"));
    }
    expect(chunks[2].searchParams.get("ending_at")).toBe("2026-12-22T11:00:00.000Z");
    expect(calls[2].searchParams.get("page")).toBe("p2");
    expect(calls[2].searchParams.get("starting_at")).toBe(calls[1].searchParams.get("starting_at"));
    expect((await confirmedJson()).hours).toEqual({ "2026-11-05T03:00:00.000Z": 1, "2026-11-06T03:00:00.000Z": 2.5 });
  });

  it("startedOn이 없으면 지난달 1일부터, 365일·2026-01-01 이전으로 가지 않는다", async () => {
    const a = makeSync({ keyId: "k", startedOn: undefined, route: route() });
    await a.sync.syncNow();
    const lastMonth = new Date(2026, 10, 1);
    lastMonth.setUTCMinutes(0, 0, 0);
    expect(costUrls(a.fetch)[0].searchParams.get("starting_at")).toBe(lastMonth.toISOString());

    const b = makeSync({ keyId: "k", startedOn: "2025-06-01", route: route() });
    await b.sync.syncNow();
    expect(costUrls(b.fetch)[0].searchParams.get("starting_at")).toBe("2026-01-01T00:00:00.000Z");
  });

  it("센트 문자열을 USD로 바꾸고 같은 묶음은 더하며, USD가 아닌 행은 버리고 한 번 경고", async () => {
    const { sync, warnings } = makeSync({
      keyId: "apikey_01",
      route: route(() =>
        costPage([
          { start: "2026-12-10T01:00:00Z", amount: "41280.000000" },
          { start: "2026-12-10T01:00:00Z", amount: "20.5" },
          { start: "2026-12-10T02:00:00Z", amount: "999", currency: "EUR" },
          { start: "2026-12-10T03:00:00Z", amount: "1", currency: "EUR" },
        ]),
      ),
    });
    await sync.syncNow();
    expect((await confirmedJson()).hours).toEqual({ "2026-12-10T01:00:00.000Z": 413.005 });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("EUR");
  });

  it("빈 data는 그 구간 0이고 실패가 아니다", async () => {
    await writeConfirmed({
      apiKeyId: "apikey_01",
      refreshedAt: "2026-12-20T00:00:00Z",
      syncedAt: "2026-12-20T00:00:00Z",
      coveredFrom: "2025-11-01T00:00:00.000Z",
      hours: { "2026-12-10T01:00:00.000Z": 5, "2026-12-21T01:00:00.000Z": 3 },
    });
    const { sync } = makeSync({ keyId: "apikey_01", route: () => ({ status: 200, body: { data: [], data_refreshed_at: null, has_more: false, next_page: null } }) });
    const status = await sync.syncNow();
    expect(status).toMatchObject({ state: "idle" });
    expect(status).not.toHaveProperty("lastError");
    const file = await confirmedJson();
    expect(file.hours).toEqual({});
    expect(file.syncedAt).toBe(NOW.toISOString());
  });

  it("앞 범위를 이었는데 응답에 기준 시각이 없으면 기준 시각을 이번 범위 시작으로 둔다", async () => {
    // 앞 기준 시각(12/20)을 이으면 [12/1, 12/20)이 행 없는 확정 0이 된다
    await writeConfirmed({
      apiKeyId: "apikey_01",
      refreshedAt: "2026-12-20T00:00:00Z",
      syncedAt: "2026-12-20T00:00:00Z",
      coveredFrom: "2026-11-01T00:00:00.000Z",
      hours: { "2026-11-10T01:00:00.000Z": 5 },
    });
    const { sync } = makeSync({ keyId: "apikey_01", route: () => ({ status: 200, body: { data: [], data_refreshed_at: null, has_more: false, next_page: null } }) });
    await sync.syncNow();
    const file = await confirmedJson();
    const start = new Date(Math.floor(new Date(2026, 11, 1).getTime() / HOUR) * HOUR).toISOString();
    expect(file.refreshedAt).toBe(start);
    // 이번 범위 앞의 앞 묶음은 그대로 확정이다
    expect(file.coveredFrom).toBe("2026-11-01T00:00:00.000Z");
    expect(file.hours).toEqual({ "2026-11-10T01:00:00.000Z": 5 });
  });

  it("API 키를 바꾼 시각이 있으면 받은 범위는 그 시각(정각으로 올림)부터다", async () => {
    // 바꾸기 전 시간은 옛 키로 쓴 것이라 새 키의 빈 행으로 확정 0이 되면 안 된다
    const { sync } = makeSync({
      keyId: "apikey_01",
      apiKeyChangedAt: "2026-12-15T09:20:00.000Z",
      route: route(() => costPage([{ start: "2026-12-15T11:00:00Z", amount: "100" }])),
    });
    await sync.syncNow();
    const file = await confirmedJson();
    expect(file.coveredFrom).toBe("2026-12-15T10:00:00.000Z");
    expect(file.hours).toEqual({ "2026-12-15T11:00:00.000Z": 1 });
  });

  it("같은 키로 앞 범위를 이어도 받은 범위는 키를 바꾼 시각보다 이르지 않다", async () => {
    await writeConfirmed({
      apiKeyId: "apikey_01",
      refreshedAt: "2026-12-20T00:00:00Z",
      syncedAt: "2026-12-20T00:00:00Z",
      coveredFrom: "2026-11-01T00:00:00.000Z",
      hours: { "2026-11-10T01:00:00.000Z": 5 },
    });
    const { sync } = makeSync({ keyId: "apikey_01", apiKeyChangedAt: "2026-11-20T00:00:00.000Z", route: () => costPage([]) });
    await sync.syncNow();
    expect((await confirmedJson()).coveredFrom).toBe("2026-11-20T00:00:00.000Z");
  });

  it("앱 API 키를 읽지 못하면 키 id를 찾을 수 없어 needsKeyChoice", async () => {
    const { sync, fetch } = makeSync({
      keyId: undefined,
      appKey: async () => {
        throw new Error("키 없음");
      },
      route: route(),
    });
    expect(await sync.syncNow()).toEqual({ state: "needsKeyChoice" });
    expect(costUrls(fetch)).toHaveLength(0);
  });

  it("범위 밖의 앞 묶음은 남기고, 365일보다 오래된 묶음은 지운다", async () => {
    await writeConfirmed({
      apiKeyId: "apikey_01",
      refreshedAt: "2026-12-20T00:00:00Z",
      syncedAt: "2026-12-20T00:00:00Z",
      coveredFrom: "2025-11-01T00:00:00.000Z",
      hours: { "2026-03-01T00:00:00.000Z": 7, "2025-12-01T00:00:00.000Z": 9 },
    });
    const { sync } = makeSync({ keyId: "apikey_01", route: () => costPage([]) });
    await sync.syncNow();
    const file = await confirmedJson();
    expect(file.hours).toEqual({ "2026-03-01T00:00:00.000Z": 7 });
    // 같은 키면 남긴 앞 묶음까지 받은 범위로 잇되, 365일 앞(정각으로 올림)보다 이르지 않다
    expect(file.coveredFrom).toBe(new Date(Math.ceil((NOW.getTime() - 365 * 24 * HOUR) / HOUR) * HOUR).toISOString());
  });

  it("앞 기준 시각이 이번 범위 시작보다 앞이면 앞 범위를 잇지 않고 앞 묶음을 버린다", async () => {
    // 11/1부터 받았지만 기준 시각은 11/25. 그 뒤 시작 잔액을 12/20로 다시 정했다
    await writeConfirmed({
      apiKeyId: "apikey_01",
      refreshedAt: "2026-11-25T00:00:00Z",
      syncedAt: "2026-11-25T00:00:00Z",
      coveredFrom: "2026-11-01T00:00:00.000Z",
      hours: { "2026-11-10T01:00:00.000Z": 5 },
    });
    const { sync } = makeSync({ keyId: "apikey_01", startedOn: "2026-12-20", route: () => costPage([]) });
    await sync.syncNow();
    const file = await confirmedJson();
    const start = new Date(2026, 11, 20);
    expect(file.coveredFrom).toBe(new Date(Math.floor(start.getTime() / HOUR) * HOUR).toISOString());
    expect(file.hours).toEqual({});
  });

  it("범위가 이어져도 앞 기준 시각 뒤의 앞 묶음은 남기지 않는다", async () => {
    // 이번 범위는 로컬 12/1부터. 앞 기준 시각(12/20)이 그 뒤라 이어지고, 12/1 앞 묶음은 남긴다.
    // 이번 범위 끝 뒤의 묶음은 앞 기준 시각 뒤라 덜 집계된 값일 수 있어 버린다
    await writeConfirmed({
      apiKeyId: "apikey_01",
      refreshedAt: "2026-12-20T00:00:00Z",
      syncedAt: "2026-12-20T00:00:00Z",
      coveredFrom: "2026-11-01T00:00:00.000Z",
      hours: { "2026-11-10T01:00:00.000Z": 5, "2026-12-23T01:00:00.000Z": 4 },
    });
    const { sync } = makeSync({ keyId: "apikey_01", route: () => costPage([]) });
    await sync.syncNow();
    const file = await confirmedJson();
    expect(file.coveredFrom).toBe("2026-11-01T00:00:00.000Z");
    expect(file.hours).toEqual({ "2026-11-10T01:00:00.000Z": 5 });
  });

  it("받은 범위 시작을 coveredFrom으로 적는다", async () => {
    const { sync } = makeSync({ keyId: "apikey_01", route: () => costPage([]) });
    await sync.syncNow();
    const start = new Date(2026, 11, 1);
    expect((await confirmedJson()).coveredFrom).toBe(new Date(Math.floor(start.getTime() / HOUR) * HOUR).toISOString());
  });

  it("키 id가 바뀌면 hours를 비운다", async () => {
    await writeConfirmed({
      apiKeyId: "apikey_old",
      refreshedAt: "2026-12-20T00:00:00Z",
      syncedAt: "2026-12-20T00:00:00Z",
      coveredFrom: "2025-11-01T00:00:00.000Z",
      hours: { "2026-03-01T00:00:00.000Z": 7 },
    });
    const { sync } = makeSync({ keyId: "apikey_01", route: route(() => costPage([{ start: "2026-12-10T01:00:00Z", amount: "100" }])) });
    await sync.syncNow();
    const file = await confirmedJson();
    expect(file.apiKeyId).toBe("apikey_01");
    expect(file.hours).toEqual({ "2026-12-10T01:00:00.000Z": 1 });
    // 옛 키의 범위는 잇지 않는다
    expect(file.coveredFrom).toBe(new Date(Math.floor(new Date(2026, 11, 1).getTime() / HOUR) * HOUR).toISOString());
  });

  it("410이면 그 구간을 첫 쪽부터 한 번 다시 받는다", async () => {
    let gone = 0;
    const { sync, fetch } = makeSync({
      keyId: "apikey_01",
      route: route((url) => {
        if (!url.searchParams.get("page")) {
          return costPage([{ start: "2026-12-10T01:00:00Z", amount: gone === 0 ? "100" : "300" }], { has_more: true, next_page: "p2" });
        }
        if (gone === 0) {
          gone++;
          return { status: 410, body: {} };
        }
        return costPage([{ start: "2026-12-11T01:00:00Z", amount: "200" }]);
      }),
    });
    const status = await sync.syncNow();
    expect(status).not.toHaveProperty("lastError");
    expect(costUrls(fetch).map((u) => u.searchParams.get("page"))).toEqual([null, "p2", null, "p2"]);
    expect((await confirmedJson()).hours).toEqual({ "2026-12-10T01:00:00.000Z": 3, "2026-12-11T01:00:00.000Z": 2 });
  });

  it("두 번째 410은 network", async () => {
    const { sync } = makeSync({
      keyId: "apikey_01",
      route: (url) => (url.searchParams.get("page") ? { status: 410, body: {} } : costPage([], { has_more: true, next_page: "p2" })),
    });
    expect(await sync.syncNow()).toMatchObject({ state: "idle", lastError: "network" });
  });

  it("401·403은 auth, 5xx·예외는 network, 형식이 틀리면 format, 앞의 confirmed.json은 그대로", async () => {
    const before: ConfirmedFile = {
      apiKeyId: "apikey_01",
      refreshedAt: "2026-12-20T00:00:00Z",
      syncedAt: "2026-12-20T00:00:00Z",
      coveredFrom: "2025-11-01T00:00:00.000Z",
      hours: { "2026-12-10T01:00:00.000Z": 5 },
    };
    const cases: Array<[Route, string]> = [
      [() => ({ status: 401, body: {} }), "auth"],
      [() => ({ status: 403, body: {} }), "auth"],
      [() => ({ status: 503, body: {} }), "network"],
      [() => { throw new Error("ECONNRESET"); }, "network"],
      [() => ({ status: 200, body: { data: "nope" } }), "format"],
      [() => costPage([{ start: "2026-12-10T01:00:00Z", amount: "abc" }]), "format"],
    ];
    for (const [r, error] of cases) {
      await writeConfirmed(before);
      const { sync } = makeSync({ keyId: "apikey_01", route: r });
      expect(await sync.syncNow()).toEqual({ state: "idle", syncedAt: before.syncedAt, refreshedAt: before.refreshedAt, lastError: error });
      expect(await confirmedJson()).toEqual(before);
    }
  });

  it("키 목록을 받지 못해도 같은 실패 이유를 쓴다", async () => {
    const { sync } = makeSync({ route: () => ({ status: 401, body: {} }) });
    expect(await sync.syncNow()).toMatchObject({ state: "idle", lastError: "auth" });
  });

  it("오류 문구·경고에 Admin 키 값이 없다", async () => {
    await mkdir(join(dir, "usage"), { recursive: true });
    await writeFile(join(dir, "usage", "confirmed.json"), "{broken");
    const routes: Route[] = [
      () => ({ status: 401, body: { error: { message: `bad key ${ADMIN_KEY}` } } }),
      () => { throw new Error(`fetch failed for ${ADMIN_KEY}`); },
      () => costPage([{ start: "2026-12-10T01:00:00Z", amount: "1", currency: "JPY" }]),
    ];
    for (const r of routes) {
      const { sync, changes, warnings } = makeSync({ keyId: "apikey_01", route: r });
      await sync.syncNow();
      const text = JSON.stringify([changes, warnings, sync.status()]);
      expect(text).not.toContain(ADMIN_KEY);
      expect(text).not.toContain("TOPSECRET");
      expect(text).not.toContain(APP_KEY);
    }
  });

  it("키 목록을 기다리는 사이 keysChanged가 오면 옛 키 id를 쓰지 않고 confirmed.json도 쓰지 않는다", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    let appKey = APP_KEY;
    let keyId: string | undefined;
    const writeKeyId = vi.fn(async (id: string | undefined) => {
      keyId = id;
    });
    const fetch = fakeFetch(async (url) => {
      if (url.pathname.endsWith("api_keys")) {
        await gate;
        return MATCHING_KEYS;
      }
      return costPage([{ start: "2026-12-10T01:00:00Z", amount: "100" }]);
    });
    const sync = createCostSync({
      adminKey: async () => ADMIN_KEY,
      appKey: async () => appKey,
      fetch,
      dir,
      now: () => NOW,
      startedOn: async () => "2026-12-01",
      readKeyId: () => keyId,
      writeKeyId,
      onChange: () => {},
      onWarning: () => {},
      setTimer: () => () => {},
    });
    const first = sync.syncNow();
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    // API 키를 바꿨다: 새 키는 apikey_02의 hint와 맞는다
    appKey = "sk-ant-api03-ZZZxxxxxxxxxxxxxxxxxxxxx-abcd";
    sync.keysChanged();
    release();
    await first;
    await vi.waitFor(() => expect(sync.status()).toMatchObject({ state: "idle" }));
    expect(writeKeyId.mock.calls).toEqual([["apikey_02"]]);
    expect(costUrls(fetch).every((u) => u.searchParams.getAll("api_key_ids[]")[0] === "apikey_02")).toBe(true);
    expect((await confirmedJson()).apiKeyId).toBe("apikey_02");
  });

  it("비용을 받는 사이 stop되면 confirmed.json을 쓰지 않는다", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const { sync, fetch } = makeSync({
      keyId: "apikey_01",
      route: async () => {
        await gate;
        return costPage([{ start: "2026-12-10T01:00:00Z", amount: "100" }]);
      },
    });
    const done = sync.syncNow();
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    sync.stop();
    release();
    await done;
    await expect(readFile(join(dir, "usage", "confirmed.json"), "utf8")).rejects.toThrow();
  });

  it("키 id를 저장하지 못하면 write", async () => {
    const fetch = fakeFetch(route());
    const sync = createCostSync({
      adminKey: async () => ADMIN_KEY,
      appKey: async () => APP_KEY,
      fetch,
      dir,
      now: () => NOW,
      startedOn: async () => "2026-12-01",
      readKeyId: () => undefined,
      writeKeyId: async () => {
        throw new Error("config.json 깨짐");
      },
      onChange: () => {},
      onWarning: () => {},
    });
    expect(await sync.syncNow()).toMatchObject({ state: "idle", lastError: "write" });
    expect(costUrls(fetch)).toHaveLength(0);
  });

  it("onChange가 던져도 동기화는 끝나고 처리되지 않은 거절이 없다", async () => {
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      const timers: Array<() => void> = [];
      const fetch = fakeFetch(() => costPage([]));
      const sync = createCostSync({
        adminKey: async () => ADMIN_KEY,
        appKey: async () => APP_KEY,
        fetch,
        dir,
        now: () => NOW,
        startedOn: async () => "2026-12-01",
        readKeyId: () => "apikey_01",
        writeKeyId: async () => {},
        onChange: () => {
          throw new Error("listener broke");
        },
        onWarning: () => {},
        setTimer: (fn) => {
          timers.push(fn);
          return () => {};
        },
      });
      sync.start();
      await vi.waitFor(() => expect(sync.status()).toMatchObject({ state: "idle" }));
      timers[0]();
      await vi.waitFor(() => expect(costUrls(fetch)).toHaveLength(2));
      await new Promise((r) => setTimeout(r, 20));
      expect(sync.status()).toMatchObject({ state: "idle" });
      expect(sync.status()).not.toHaveProperty("lastError");
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });

  it("동시에 두 번 부르면 한 번만 돈다", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const { sync, fetch, changes } = makeSync({
      keyId: "apikey_01",
      route: async () => {
        await gate;
        return costPage([]);
      },
    });
    const a = sync.syncNow();
    const b = sync.syncNow();
    await vi.waitFor(() => expect(sync.status()).toMatchObject({ state: "running" }));
    release();
    expect(await a).toEqual(await b);
    expect(costUrls(fetch)).toHaveLength(1);
    expect(changes.map((c) => c.state)).toEqual(["running", "idle"]);
  });

  it("start는 Admin 키가 있을 때 바로 한 번, 그 뒤 1시간마다", async () => {
    const timers: Array<{ fn: () => void; ms: number; cancelled: boolean }> = [];
    const setTimer = (fn: () => void, ms: number) => {
      const t = { fn, ms, cancelled: false };
      timers.push(t);
      return () => {
        t.cancelled = true;
      };
    };
    const { sync, fetch } = makeSync({ keyId: "apikey_01", route: () => costPage([]), setTimer });
    sync.start();
    await vi.waitFor(() => expect(costUrls(fetch)).toHaveLength(1));
    await vi.waitFor(() => expect(sync.status()).toMatchObject({ state: "idle" }));
    expect(timers).toHaveLength(1);
    expect(timers[0].ms).toBe(SYNC_INTERVAL_MS);
    timers[0].fn();
    await vi.waitFor(() => expect(costUrls(fetch)).toHaveLength(2));
    sync.stop();
    expect(timers[0].cancelled).toBe(true);
  });

  it("fail은 멈추고 앞 동기화 시각을 둔 채 그 실패를 알린다", async () => {
    const cancel = vi.fn();
    const { sync, changes } = makeSync({ keyId: "apikey_01", route: () => costPage([]), setTimer: () => cancel });
    sync.start();
    await vi.waitFor(() => expect(sync.status()).toMatchObject({ state: "idle", syncedAt: NOW.toISOString() }));
    sync.fail("write");
    expect(cancel).toHaveBeenCalled();
    expect(sync.status()).toEqual({
      state: "idle",
      syncedAt: NOW.toISOString(),
      refreshedAt: "2026-12-22T08:02:11Z",
      lastError: "write",
    });
    expect(changes.at(-1)).toEqual(sync.status());
  });

  it("fail은 Admin 키가 없어 꺼져 있으면 꺼진 상태를 둔다", () => {
    const { sync } = makeSync({ adminKey: undefined, route: route() });
    sync.fail("write");
    expect(sync.status()).toEqual({ state: "disabled" });
  });

  it("start는 Admin 키가 없으면 타이머를 걸지 않고 disabled를 알린다", async () => {
    const setTimer = vi.fn(() => () => {});
    const { sync, fetch, changes } = makeSync({ adminKey: undefined, route: route(), setTimer });
    sync.start();
    await vi.waitFor(() => expect(changes).toContainEqual({ state: "disabled" }));
    expect(setTimer).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("keysChanged는 타이머를 멈추고 키 상태에 따라 다시 시작한다", async () => {
    let admin: string | undefined = ADMIN_KEY;
    const cancels: Array<ReturnType<typeof vi.fn>> = [];
    const setTimer = vi.fn(() => {
      const cancel = vi.fn();
      cancels.push(cancel);
      return cancel;
    });
    const fetch = fakeFetch(() => costPage([]));
    const changes: CostSyncStatus[] = [];
    const sync = createCostSync({
      adminKey: async () => admin,
      appKey: async () => APP_KEY,
      fetch,
      dir,
      now: () => NOW,
      startedOn: async () => "2026-12-01",
      readKeyId: () => "apikey_01",
      writeKeyId: async () => {},
      onChange: (s) => changes.push(s),
      onWarning: () => {},
      setTimer,
    });
    sync.start();
    await vi.waitFor(() => expect(setTimer).toHaveBeenCalledTimes(1));
    admin = undefined;
    sync.keysChanged();
    expect(cancels[0]).toHaveBeenCalled();
    await vi.waitFor(() => expect(sync.status()).toEqual({ state: "disabled" }));
    expect(setTimer).toHaveBeenCalledTimes(1);
  });
});

describe("readConfirmed", () => {
  it("없으면 undefined, 깨지면 경고하고 undefined", async () => {
    expect(await readConfirmed(dir)).toBeUndefined();
    await mkdir(join(dir, "usage"), { recursive: true });
    await writeFile(join(dir, "usage", "confirmed.json"), JSON.stringify({ apiKeyId: 1 }));
    const warn = vi.fn();
    expect(await readConfirmed(dir, warn)).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("coveredFrom이 없거나 틀린 옛 파일은 경고 없이 확정분 없음", async () => {
    await mkdir(join(dir, "usage"), { recursive: true });
    const old = { apiKeyId: "k", refreshedAt: "2026-12-20T00:00:00Z", syncedAt: "2026-12-20T00:00:00Z", hours: { "2026-12-10T01:00:00.000Z": 5 } };
    const warn = vi.fn();
    await writeFile(join(dir, "usage", "confirmed.json"), JSON.stringify(old));
    expect(await readConfirmed(dir, warn)).toBeUndefined();
    await writeFile(join(dir, "usage", "confirmed.json"), JSON.stringify({ ...old, coveredFrom: "아님" }));
    expect(await readConfirmed(dir, warn)).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
    await writeFile(join(dir, "usage", "confirmed.json"), JSON.stringify({ ...old, coveredFrom: "2026-12-01T00:00:00.000Z" }));
    expect((await readConfirmed(dir, warn))?.coveredFrom).toBe("2026-12-01T00:00:00.000Z");
  });

  it("깨진 파일은 동기화가 경고 한 번 뒤 새로 쓴다", async () => {
    await mkdir(join(dir, "usage"), { recursive: true });
    await writeFile(join(dir, "usage", "confirmed.json"), "{broken");
    const { sync, warnings } = makeSync({ keyId: "apikey_01", route: () => costPage([]) });
    await sync.syncNow();
    await sync.syncNow();
    expect(warnings.filter((w) => w.includes("confirmed.json"))).toHaveLength(1);
    expect((await confirmedJson()).apiKeyId).toBe("apikey_01");
  });
});

describe("createConfirmedReader", () => {
  it("앱을 켠 뒤 첫 동기화가 network로 실패해도 앞 확정 파일을 쓴다", async () => {
    const previous: ConfirmedFile = {
      apiKeyId: "apikey_01",
      refreshedAt: "2026-12-20T00:00:00Z",
      syncedAt: "2026-12-20T00:00:00Z",
      coveredFrom: "2026-12-01T00:00:00.000Z",
      hours: { "2026-12-10T01:00:00.000Z": 3 },
    };
    await writeConfirmed(previous);
    const { sync, keyId } = makeSync({ keyId: "apikey_01", route: () => ({ status: 503, body: {} }) });
    expect(await sync.syncNow()).toMatchObject({ lastError: "network" });
    const read = createConfirmedReader({ dir, status: () => sync.status(), apiKeyId: keyId });
    expect((await read())?.hours).toEqual(previous.hours);
  });

  it("파일의 키 id가 설정의 키 id와 다르면 쓰지 않는다", async () => {
    await writeConfirmed({
      apiKeyId: "apikey_old",
      refreshedAt: "2026-12-20T00:00:00Z",
      syncedAt: "2026-12-20T00:00:00Z",
      coveredFrom: "2026-12-01T00:00:00.000Z",
      hours: {},
    });
    const read = createConfirmedReader({ dir, status: () => ({ state: "idle" }), apiKeyId: () => "apikey_01" });
    expect(await read()).toBeUndefined();
  });
});

describe("usableConfirmed", () => {
  const file: ConfirmedFile = {
    apiKeyId: "apikey_01",
    refreshedAt: "2026-12-20T00:00:00Z",
    syncedAt: "2026-12-20T00:00:00Z",
    coveredFrom: "2026-12-01T00:00:00.000Z",
    hours: {},
  };
  const idle: CostSyncStatus = { state: "idle" };

  it("동기화가 돌고 파일의 키 id가 지금 키 id와 같을 때만 쓴다", () => {
    expect(usableConfirmed(file, { status: idle, apiKeyId: "apikey_01" })).toBe(file);
    expect(usableConfirmed(file, { status: { state: "running" }, apiKeyId: "apikey_01" })).toBe(file);
    expect(usableConfirmed(file, { status: { state: "idle", lastError: "network" }, apiKeyId: "apikey_01" })).toBe(file);
  });

  it("쓰기에 실패해 키 id와 파일의 짝을 믿을 수 없으면 쓰지 않는다", () => {
    expect(usableConfirmed(file, { status: { state: "idle", lastError: "write" }, apiKeyId: "apikey_01" })).toBeUndefined();
  });

  it("Admin 키가 없거나(disabled) 키 id를 모르면(needsKeyChoice) 쓰지 않는다", () => {
    expect(usableConfirmed(file, { status: { state: "disabled" }, apiKeyId: "apikey_01" })).toBeUndefined();
    expect(usableConfirmed(file, { status: { state: "needsKeyChoice" }, apiKeyId: "apikey_01" })).toBeUndefined();
  });

  it("키를 바꿔 키 id가 없거나 다르면 옛 키의 파일을 쓰지 않는다", () => {
    expect(usableConfirmed(file, { status: idle, apiKeyId: undefined })).toBeUndefined();
    expect(usableConfirmed(file, { status: idle, apiKeyId: "apikey_02" })).toBeUndefined();
    expect(usableConfirmed(undefined, { status: idle, apiKeyId: "apikey_01" })).toBeUndefined();
  });
});
