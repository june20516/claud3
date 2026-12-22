import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCostReader } from "../src/gui/main/costSummary.js";
import { usageLogPath, type UsageCall } from "../src/usageLog.js";

const NOW = new Date(2026, 11, 17, 12, 0, 0); // 로컬 2026-12-17
const MODEL = "claude-opus-5-5";

function iso(y: number, m: number, d: number, h = 9): string {
  return new Date(y, m - 1, d, h).toISOString();
}

function call(partial: Partial<UsageCall> & { at: string }): UsageCall {
  return {
    kind: "turn",
    models: { [MODEL]: { input: 1000, output: 500, cacheRead: 200, cacheWrite: 100, webSearchRequests: 0 } },
    usd: 1,
    ...partial,
  };
}

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "cost-"));
  await writeFile(join(dir, "usage.json"), JSON.stringify({ startingCreditUsd: 100, spentUsd: 30, startedOn: "2026-12-01" }));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function write(date: Date, calls: UsageCall[]): Promise<string> {
  const path = usageLogPath(dir, date);
  await mkdir(join(dir, "usage"), { recursive: true });
  await appendFile(path, calls.map((c) => `${JSON.stringify(c)}\n`).join(""));
  return path;
}

function reader(extra: Partial<Parameters<typeof createCostReader>[0]> = {}) {
  return createCostReader({ dir, now: () => NOW, onWarning: () => {}, ...extra });
}

describe("createCostReader", () => {
  it("세션·오늘·이번 달 합계와 잔액", async () => {
    await write(NOW, [
      call({ at: iso(2026, 12, 17), sessionId: "s1", usd: 1 }),
      call({ at: iso(2026, 12, 17), sessionId: "s1", usd: 2 }),
      call({ at: iso(2026, 12, 5), sessionId: "s2", usd: 4 }),
    ]);
    const detail = await reader().detail("s1");
    expect(detail.sessionUsd).toBe(3);
    expect(detail.todayUsd).toBe(3);
    expect(detail.monthUsd).toBe(7);
    expect(detail.remainingUsd).toBe(70);
    expect(detail.startingCreditUsd).toBe(100);
    expect(detail.startedOn).toBe("2026-12-01");
    expect(detail.readFailed).toBe(false);
    const brief = await reader().brief("s1");
    expect(brief).toEqual({ sessionUsd: 3, todayUsd: 3, remainingUsd: 70 });
  });

  it("세션 밖 줄은 오늘·이번 달에만", async () => {
    await write(NOW, [
      call({ at: iso(2026, 12, 17), kind: "rulebookMerge", usd: 5 }),
      call({ at: iso(2026, 12, 17), sessionId: "s1", usd: 1 }),
    ]);
    const detail = await reader().detail("s1");
    expect(detail.sessionUsd).toBe(1);
    expect(detail.todayUsd).toBe(6);
    expect(detail.monthUsd).toBe(6);
    expect(detail.rows).toHaveLength(1);
    const none = await reader().detail(undefined);
    expect(none.sessionUsd).toBe(0);
    expect(none.rows).toEqual([]);
  });

  it("시각을 읽을 수 없는 줄은 오늘에서만 뺀다", async () => {
    await write(NOW, [call({ at: "깨진 시각", sessionId: "s1", usd: 2 })]);
    const detail = await reader().detail("s1");
    expect(detail.sessionUsd).toBe(2);
    expect(detail.monthUsd).toBe(2);
    expect(detail.todayUsd).toBe(0);
  });

  it("턴 사이 인격 호출을 다음 턴 줄에 묶고 종류별로 센다", async () => {
    await write(NOW, [
      call({ at: iso(2026, 12, 17, 9), sessionId: "s1", usd: 1 }),
      call({ at: iso(2026, 12, 17, 10), sessionId: "s1", kind: "persona", purpose: "toneJudge", usd: 0.1 }),
      call({ at: iso(2026, 12, 17, 10), sessionId: "s1", kind: "persona", purpose: "toneJudge", usd: 0.1 }),
      call({ at: iso(2026, 12, 17, 10), sessionId: "s1", kind: "personaResearch", usd: 0.5 }),
      call({ at: iso(2026, 12, 17, 11), sessionId: "s1", usd: 2, approx: "family" }),
      call({ at: iso(2026, 12, 17, 12), sessionId: "s1", kind: "persona", purpose: "memoryRecord", usd: 0.2 }),
    ]);
    const detail = await reader().detail("s1");
    expect(detail.rows).toHaveLength(3);
    expect(detail.rows[0].persona).toBeUndefined();
    expect(detail.rows[1].usd).toBe(2);
    expect(detail.rows[1].approx).toBe("family");
    expect(detail.rows[1].persona).toEqual({
      count: 3,
      usd: 0.7,
      byPurpose: [
        { purpose: "toneJudge", count: 2, usd: 0.2 },
        { purpose: "personaResearch", count: 1, usd: 0.5 },
      ],
    });
    const last = detail.rows[2];
    expect(last.models).toEqual([]);
    expect(last.usd).toBe(0);
    expect(last.persona?.count).toBe(1);
    const rowsSum = detail.rows.reduce((sum, r) => sum + r.usd + (r.persona?.usd ?? 0), 0);
    expect(rowsSum).toBeCloseTo(detail.sessionUsd, 9);
  });

  it("파일 순서와 시각 순서가 달라도 시각순으로 낸다(읽을 수 없는 시각은 앞 줄 자리를 따른다)", async () => {
    await write(NOW, [
      call({ at: iso(2026, 12, 17, 11), sessionId: "s1", usd: 2 }),
      call({ at: "깨진 시각", sessionId: "s1", usd: 3 }),
      call({ at: iso(2026, 12, 17, 9), sessionId: "s1", usd: 1 }),
    ]);
    const detail = await reader().detail("s1");
    expect(detail.rows.map((r) => r.usd)).toEqual([1, 2, 3]);
  });

  it("세션 id가 있는 turn 아닌 줄은 모두 묶음에 들어가 합이 맞는다", async () => {
    await write(NOW, [
      call({ at: iso(2026, 12, 17, 9), sessionId: "s1", usd: 1 }),
      call({ at: iso(2026, 12, 17, 10), sessionId: "s1", kind: "rulebookMerge", usd: 0.3 }),
    ]);
    const detail = await reader().detail("s1");
    expect(detail.rows[1].persona?.byPurpose).toEqual([{ purpose: "rulebookMerge", count: 1, usd: 0.3 }]);
    const rowsSum = detail.rows.reduce((sum, r) => sum + r.usd + (r.persona?.usd ?? 0), 0);
    expect(rowsSum).toBeCloseTo(detail.sessionUsd, 9);
  });

  it("모델별 토큰과 금액을 낸다", async () => {
    await write(NOW, [call({ at: iso(2026, 12, 17), sessionId: "s1" })]);
    const [row] = (await reader().detail("s1")).rows;
    expect(row.models).toHaveLength(1);
    expect(row.models[0].model).toBe(MODEL);
    expect(row.models[0].sent).toBe(1300);
    expect(row.models[0].received).toBe(500);
    expect(row.models[0].usd).toBeGreaterThan(0);
  });

  it("늘어난 부분만 읽는다(같은 크기면 읽지 않음)", async () => {
    const path = await write(NOW, [call({ at: iso(2026, 12, 17), sessionId: "s1", usd: 1 })]);
    const { stat, readFrom } = await import("../src/gui/main/costSummary.js").then((m) => m.defaultCostFs);
    const readSpy = vi.fn(readFrom);
    const r = reader({ fs: { stat, readFrom: readSpy } });
    await r.detail("s1");
    const first = readSpy.mock.calls.length;
    await r.detail("s1");
    expect(readSpy.mock.calls.length).toBe(first);
    await appendFile(path, `${JSON.stringify(call({ at: iso(2026, 12, 17), sessionId: "s1", usd: 2 }))}\n`);
    const detail = await r.detail("s1");
    expect(detail.sessionUsd).toBe(3);
    expect(readSpy.mock.calls.length).toBe(first + 1);
    expect(readSpy.mock.calls[first][1]).toBeGreaterThan(0);
  });

  it("파일이 줄면 처음부터 다시 읽는다", async () => {
    const path = await write(NOW, [
      call({ at: iso(2026, 12, 17), sessionId: "s1", usd: 1 }),
      call({ at: iso(2026, 12, 17), sessionId: "s1", usd: 2 }),
    ]);
    const r = reader();
    expect((await r.detail("s1")).sessionUsd).toBe(3);
    await writeFile(path, `${JSON.stringify(call({ at: iso(2026, 12, 17), sessionId: "s1", usd: 5 }))}\n`);
    expect((await r.detail("s1")).sessionUsd).toBe(5);
  });

  it("지난달 파일의 같은 세션 줄도 세션 합계에 넣는다", async () => {
    await write(new Date(2026, 10, 30), [call({ at: iso(2026, 11, 30), sessionId: "s1", usd: 4 })]);
    await write(NOW, [call({ at: iso(2026, 12, 17), sessionId: "s1", usd: 1 })]);
    const detail = await reader().detail("s1");
    expect(detail.sessionUsd).toBe(5);
    expect(detail.monthUsd).toBe(1);
    expect(detail.rows).toHaveLength(2);
  });

  it("깨진 줄 경고는 파일마다 한 번", async () => {
    const path = await write(NOW, [call({ at: iso(2026, 12, 17), sessionId: "s1" })]);
    await appendFile(path, "깨진 줄\n");
    const onWarning = vi.fn();
    const r = reader({ onWarning });
    await r.detail("s1");
    await appendFile(path, "또 깨진 줄\n");
    await r.detail("s1");
    expect(onWarning).toHaveBeenCalledTimes(1);
    expect(onWarning.mock.calls[0][0]).toBe(
      `비용 기록 ${usageLogPath(dir, NOW).split("/").pop()}에 읽지 못한 줄이 있어 건너뛰었습니다`,
    );
  });

  it("모델 금액은 modelUsd가 있으면 그 값, 없으면 지금 가격표로 어림한다", async () => {
    const price = { input: 1000, output: 0, cacheRead: 0, cacheWrite: 0 };
    let table = { [MODEL]: price };
    await write(NOW, [
      call({ at: iso(2026, 12, 17, 9), sessionId: "s1", modelUsd: { [MODEL]: 0.25 } }),
      call({ at: iso(2026, 12, 17, 10), sessionId: "s1" }),
    ]);
    const r = reader({ priceTable: () => table });
    const rows = (await r.detail("s1")).rows;
    expect(rows[0].models[0].usd).toBe(0.25);
    expect(rows[1].models[0].usd).toBeCloseTo(1);
    table = { [MODEL]: { ...price, input: 2000 } };
    const after = (await r.detail("s1")).rows;
    expect(after[0].models[0].usd).toBe(0.25);
    expect(after[1].models[0].usd).toBeCloseTo(2);
  });

  it("기록한 금액이 어림이 아니었으면 가격표에서 그 모델이 빠져도 어림 표시를 붙이지 않는다", async () => {
    await write(NOW, [
      call({
        at: iso(2026, 12, 17),
        sessionId: "s1",
        models: { "my-model": { input: 1, output: 0, cacheRead: 0, cacheWrite: 0, webSearchRequests: 0 } },
        modelUsd: { "my-model": 0.5 },
      }),
      call({
        at: iso(2026, 12, 17, 10),
        sessionId: "s1",
        approx: "maxPrice",
        models: { "gpt-x": { input: 1, output: 0, cacheRead: 0, cacheWrite: 0, webSearchRequests: 0 } },
        modelUsd: { "gpt-x": 0.5 },
      }),
    ]);
    const rows = (await reader({ priceTable: () => ({ "gpt-x": { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 } }) }).detail("s1")).rows;
    expect("approx" in rows[0].models[0]).toBe(false);
    expect(rows[1].models[0].approx).toBe("maxPrice");
  });

  it("기록이 없으면 0이고, 읽을 수 없으면 readFailed", async () => {
    const empty = await reader().detail("s1");
    expect(empty.sessionUsd).toBe(0);
    expect(empty.readFailed).toBe(false);
    const failing = reader({
      fs: {
        stat: async () => {
          throw Object.assign(new Error("denied"), { code: "EACCES" });
        },
        readFrom: async () => Buffer.alloc(0),
      },
    });
    expect((await failing.detail("s1")).readFailed).toBe(true);
  });
});
