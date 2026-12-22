import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCostReader } from "../src/gui/main/costSummary.js";
import { readConfirmed, type ConfirmedFile } from "../src/gui/main/costSync.js";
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
    expect(detail.today.usd).toBe(3);
    expect(detail.month.usd).toBe(7);
    expect(detail.remainingUsd).toBe(70);
    expect(detail.remainingConfirmed).toBe(false);
    expect(detail.syncState).toBe("disabled");
    expect(detail.today).toEqual({ usd: 3 });
    expect("confirmedUntil" in detail).toBe(false);
    expect(detail.startingCreditUsd).toBe(100);
    expect(detail.startedOn).toBe("2026-12-01");
    expect(detail.readFailed).toBe(false);
    const brief = await reader().brief("s1");
    expect(brief).toEqual({ sessionUsd: 3, today: { usd: 3 }, remaining: { usd: 70, confirmed: false } });
  });

  it("세션 밖 줄은 오늘·이번 달에만", async () => {
    await write(NOW, [
      call({ at: iso(2026, 12, 17), kind: "rulebookMerge", usd: 5 }),
      call({ at: iso(2026, 12, 17), sessionId: "s1", usd: 1 }),
    ]);
    const detail = await reader().detail("s1");
    expect(detail.sessionUsd).toBe(1);
    expect(detail.today.usd).toBe(6);
    expect(detail.month.usd).toBe(6);
    expect(detail.rows).toHaveLength(1);
    const none = await reader().detail(undefined);
    expect(none.sessionUsd).toBe(0);
    expect(none.rows).toEqual([]);
  });

  it("시각을 읽을 수 없는 줄은 오늘에서만 뺀다", async () => {
    await write(NOW, [call({ at: "깨진 시각", sessionId: "s1", usd: 2 })]);
    const detail = await reader().detail("s1");
    expect(detail.sessionUsd).toBe(2);
    expect(detail.month.usd).toBe(2);
    expect(detail.today.usd).toBe(0);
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
    expect(detail.month.usd).toBe(1);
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

  // 로컬 자정이 UTC 정각인 시간대를 전제로 기대값을 셈한다. 정각이 아닌 경계는 test/gui-confirmedCost.test.ts가 본다
  describe.skipIf(new Date(2026, 11, 1).getTime() % 3_600_000 !== 0)("확정 금액 반영", () => {
    const HOUR = 3_600_000;
    function floorHour(date: Date): Date {
      return new Date(Math.floor(date.getTime() / HOUR) * HOUR);
    }
    /** 2026-12-01 로컬 0시부터 NOW 앞 정각까지 묶음마다 0.1, 기준 시각은 NOW 3시간 전 */
    function confirmedFile(): ConfirmedFile {
      const hours: Record<string, number> = {};
      for (let t = floorHour(new Date(2026, 11, 1)).getTime(); t < NOW.getTime(); t += HOUR) {
        hours[new Date(t).toISOString()] = 0.1;
      }
      const refreshed = new Date(NOW.getTime() - 3 * HOUR + 20 * 60_000);
      return {
        apiKeyId: "k",
        refreshedAt: refreshed.toISOString(),
        syncedAt: NOW.toISOString(),
        coveredFrom: new Date(2026, 10, 1).toISOString(),
        hours,
      };
    }
    const cutoff = floorHour(new Date(NOW.getTime() - 3 * HOUR + 20 * 60_000));

    async function usageJson(value: Record<string, unknown>): Promise<void> {
      await writeFile(join(dir, "usage.json"), JSON.stringify(value));
    }

    it("오늘·이번 달은 확정과 추정을 나누고, 세션 금액은 늘 추정", async () => {
      await write(NOW, [
        call({ at: iso(2026, 12, 17, 2), sessionId: "s1", usd: 1 }), // 확정 구간
        call({ at: iso(2026, 12, 17, 11), sessionId: "s1", usd: 2 }), // 기준 시각 뒤
        call({ at: iso(2026, 12, 5), sessionId: "s2", usd: 4 }), // 확정 구간
      ]);
      const detail = await reader({ readConfirmed: async () => confirmedFile(), syncState: () => "ok" }).detail("s1");
      expect(detail.sessionUsd).toBe(3);
      const todayHours = (cutoff.getTime() - new Date(2026, 11, 17).getTime()) / HOUR;
      expect(detail.today.confirmedUsd).toBeCloseTo(todayHours * 0.1);
      expect(detail.today.estimatedUsd).toBeCloseTo(2);
      expect(detail.today.usd).toBeCloseTo(todayHours * 0.1 + 2);
      const monthHours = (cutoff.getTime() - new Date(2026, 11, 1).getTime()) / HOUR;
      expect(detail.month.confirmedUsd).toBeCloseTo(monthHours * 0.1);
      expect(detail.month.estimatedUsd).toBeCloseTo(2);
      expect(detail.confirmedUntil).toBe(cutoff.toISOString());
      expect(detail.syncState).toBe("ok");
      const brief = await reader({ readConfirmed: async () => confirmedFile() }).brief("s1");
      expect(brief.sessionUsd).toBe(3);
      expect(brief.today.confirmedUsd).toBeCloseTo(todayHours * 0.1);
    });

    it("startedAt이 있으면 그 시각부터 확정+추정으로 잔액을 낸다", async () => {
      const startedAt = new Date(2026, 11, 16, 9, 30);
      await usageJson({ startingCreditUsd: 100, spentUsd: 999, startedOn: "2026-12-16", startedAt: startedAt.toISOString() });
      await write(NOW, [
        call({ at: new Date(2026, 11, 16, 9, 10).toISOString(), usd: 50 }), // 시작 전
        call({ at: new Date(2026, 11, 16, 9, 45).toISOString(), usd: 1 }), // 걸친 시간
        call({ at: iso(2026, 12, 17, 11), usd: 2 }), // 기준 시각 뒤
      ]);
      const detail = await reader({ readConfirmed: async () => confirmedFile() }).detail(undefined);
      const startHour = floorHour(startedAt).getTime() + HOUR;
      const confirmedHours = (cutoff.getTime() - startHour) / HOUR;
      expect(detail.remainingUsd).toBeCloseTo(100 - (confirmedHours * 0.1 + 1 + 2));
      expect(detail.remainingConfirmed).toBe(false);
      const brief = await reader({ readConfirmed: async () => confirmedFile() }).brief(undefined);
      expect(brief.remaining.confirmed).toBe(false);
      expect(brief.remaining.usd).toBeCloseTo(detail.remainingUsd);
    });

    it("startedAt이 없고 startedOn만 있으면 다음 날 0시부터 확정, 그 전은 spentUsd", async () => {
      await usageJson({ startingCreditUsd: 100, spentUsd: 30, startedOn: "2026-12-15" });
      await write(NOW, [
        call({ at: iso(2026, 12, 15, 10), usd: 5 }), // 시작한 날: spentUsd로 둠
        call({ at: iso(2026, 12, 16, 10), usd: 20 }), // 다음 날부터: 확정으로 바꿈
        call({ at: iso(2026, 12, 17, 11), usd: 2 }), // 기준 시각 뒤
      ]);
      const detail = await reader({ readConfirmed: async () => confirmedFile() }).detail(undefined);
      const confirmedHours = (cutoff.getTime() - new Date(2026, 11, 16).getTime()) / HOUR;
      // 30 중 다음 날부터의 추정 22를 빼고 확정+추정으로 바꾼다
      expect(detail.remainingUsd).toBeCloseTo(100 - (30 - 22 + confirmedHours * 0.1 + 2));
      expect(detail.remainingConfirmed).toBe(false);
    });

    // remaining.confirmed는 화면이 ≈를 떼는 근거라, 뺀 사용분이 모두 확정분일 때만 참이어야 한다
    it("시작 뒤 사용분이 모두 확정분이면 잔액은 확정", async () => {
      const startedAt = new Date(2026, 11, 16);
      await usageJson({ startingCreditUsd: 100, spentUsd: 999, startedOn: "2026-12-16", startedAt: startedAt.toISOString() });
      await write(NOW, [call({ at: iso(2026, 12, 16, 10), usd: 5 })]);
      const brief = await reader({ readConfirmed: async () => confirmedFile() }).brief(undefined);
      expect(brief.remaining.confirmed).toBe(true);
    });

    it("잔액에 쓸 기록 파일을 읽지 못하면 모두 확정이라고 하지 않는다", async () => {
      // 지난달에 시작했는데 지난달 파일을 읽지 못했다. 그 달 사용분을 모른다
      const startedAt = new Date(2026, 10, 20);
      await usageJson({ startingCreditUsd: 100, spentUsd: 0, startedAt: startedAt.toISOString() });
      const { defaultCostFs } = await import("../src/gui/main/costSummary.js");
      const lastMonth = usageLogPath(dir, new Date(2026, 10, 1));
      const fs = {
        stat: async (path: string) => {
          if (path === lastMonth) throw Object.assign(new Error("권한 없음"), { code: "EACCES" });
          return defaultCostFs.stat(path);
        },
        readFrom: defaultCostFs.readFrom,
      };
      const detail = await reader({ fs, readConfirmed: async () => ({ ...confirmedFile(), hours: {} }) }).detail(undefined);
      expect(detail.readFailed).toBe(true);
      expect(detail.remainingConfirmed).toBe(false);
    });

    it("startedAt이 있어도 시각을 읽을 수 없는 줄은 잔액의 추정에 넣는다", async () => {
      const startedAt = new Date(2026, 11, 16);
      await usageJson({ startingCreditUsd: 100, spentUsd: 999, startedOn: "2026-12-16", startedAt: startedAt.toISOString() });
      await write(NOW, [call({ at: iso(2026, 12, 16, 10), usd: 5 }), call({ at: "깨진 시각", usd: 3 })]);
      const detail = await reader({ readConfirmed: async () => ({ ...confirmedFile(), hours: {} }) }).detail(undefined);
      expect(detail.remainingUsd).toBeCloseTo(100 - 3);
      expect(detail.remainingConfirmed).toBe(false);
    });

    it("startedOn만 있을 때 시각을 읽을 수 없는 줄은 두 번 빼지 않는다", async () => {
      await usageJson({ startingCreditUsd: 100, spentUsd: 23, startedOn: "2026-12-15" });
      await write(NOW, [call({ at: iso(2026, 12, 16, 10), usd: 20 }), call({ at: "깨진 시각", usd: 3 })]);
      const detail = await reader({ readConfirmed: async () => ({ ...confirmedFile(), hours: {} }) }).detail(undefined);
      // 23 = 다음 날의 20(확정 0으로 바뀜) + 시각 없는 3(추정)
      expect(detail.remainingUsd).toBeCloseTo(100 - 3);
    });

    it.each([
      ["0이면 확정", 20, true],
      ["남아 있으면 추정이 섞임", 25, false],
    ])("startedOn만 있을 때 다음 날 전의 spentUsd가 %s", async (_name, spentUsd, confirmed) => {
      await usageJson({ startingCreditUsd: 100, spentUsd, startedOn: "2026-12-15" });
      await write(NOW, [call({ at: iso(2026, 12, 16, 10), usd: 20 })]);
      const detail = await reader({ readConfirmed: async () => confirmedFile() }).detail(undefined);
      expect(detail.remainingConfirmed).toBe(confirmed);
    });

    it("startedAt·startedOn이 모두 없으면 잔액에 확정을 쓰지 않는다", async () => {
      await usageJson({ startingCreditUsd: 100, spentUsd: 30 });
      await write(NOW, [call({ at: iso(2026, 12, 17, 2), usd: 1 })]);
      const detail = await reader({ readConfirmed: async () => confirmedFile() }).detail(undefined);
      expect(detail.remainingUsd).toBe(70);
      expect(detail.remainingConfirmed).toBe(false);
      expect(detail.today.confirmedUsd).toBeDefined();
    });

    it("지난달에 시작했으면 지난달 기록 파일도 읽는다", async () => {
      const startedAt = new Date(2026, 10, 30, 10, 20);
      await usageJson({ startingCreditUsd: 100, spentUsd: 0, startedAt: startedAt.toISOString() });
      await write(new Date(2026, 10, 30), [
        call({ at: new Date(2026, 10, 30, 10, 40).toISOString(), usd: 40 }), // 걸친 시간 → 추정
        call({ at: new Date(2026, 10, 30, 13).toISOString(), usd: 9 }), // 행 없는 확정 묶음 → 0
      ]);
      const file = confirmedFile();
      const detail = await reader({ readConfirmed: async () => ({ ...file, hours: {} }) }).detail(undefined);
      expect(detail.remainingUsd).toBe(60);
      expect(detail.remainingConfirmed).toBe(false);
    });

    it("startedAt이 받은 범위 시작보다 이르면 그 앞 시간의 호출을 추정으로 넣는다", async () => {
      const startedAt = new Date(2026, 11, 10, 6);
      await usageJson({ startingCreditUsd: 100, spentUsd: 0, startedAt: startedAt.toISOString() });
      await write(NOW, [
        call({ at: new Date(2026, 11, 10, 7).toISOString(), usd: 10 }), // 받은 범위 앞 → 추정
        call({ at: new Date(2026, 11, 12, 7).toISOString(), usd: 99 }), // 받은 범위 안 → 확정 묶음으로
      ]);
      const coveredFrom = new Date(2026, 11, 11);
      const file = { ...confirmedFile(), coveredFrom: coveredFrom.toISOString() };
      const detail = await reader({ readConfirmed: async () => file }).detail(undefined);
      const confirmedHours = (cutoff.getTime() - coveredFrom.getTime()) / HOUR;
      expect(detail.remainingUsd).toBeCloseTo(100 - (10 + confirmedHours * 0.1));
      expect(detail.remainingConfirmed).toBe(false);
    });

    it("coveredFrom이 없는 옛 파일은 확정 없이 전부 추정", async () => {
      await mkdir(join(dir, "usage"), { recursive: true });
      const { coveredFrom: _dropped, ...old } = confirmedFile();
      await writeFile(join(dir, "usage", "confirmed.json"), JSON.stringify(old));
      await write(NOW, [call({ at: iso(2026, 12, 17, 2), usd: 1 })]);
      const detail = await reader({ readConfirmed: () => readConfirmed(dir) }).detail(undefined);
      expect(detail.today).toEqual({ usd: 1 });
      expect(detail.month).toEqual({ usd: 1 });
      expect(detail.remainingConfirmed).toBe(false);
      expect(detail.remainingUsd).toBe(70);
    });

    it("시각을 읽을 수 없는 줄은 확정이 있든 없든 이번 달(추정)에 넣는다", async () => {
      await write(NOW, [call({ at: "깨진 시각", usd: 2 }), call({ at: iso(2026, 12, 17, 11), usd: 1 })]);
      const without = await reader().detail(undefined);
      const withConfirmed = await reader({ readConfirmed: async () => ({ ...confirmedFile(), hours: {} }) }).detail(undefined);
      expect(without.month.usd).toBe(3);
      expect(withConfirmed.month.usd).toBeCloseTo(3);
      expect(withConfirmed.month.estimatedUsd).toBeCloseTo(3);
      expect(withConfirmed.month.confirmedUsd).toBe(0);
    });

    it("확정 파일을 읽다 던지면 확정 없이 낸다", async () => {
      await write(NOW, [call({ at: iso(2026, 12, 17, 2), usd: 1 })]);
      const detail = await reader({ readConfirmed: async () => { throw new Error("x"); } }).detail(undefined);
      expect(detail.today).toEqual({ usd: 1 });
      expect(detail.remainingConfirmed).toBe(false);
    });
  });
});
