import { describe, expect, it } from "vitest";
import { periodCost } from "../src/gui/main/confirmedCost.js";
import type { ConfirmedFile } from "../src/gui/main/costSync.js";
import type { UsageCall } from "../src/usageLog.js";

const HOUR = 3_600_000;

/** 로컬 시각. 어느 시간대에서도 같은 뜻이 되게 생성자로 만든다 */
function local(y: number, m: number, d: number, h = 0, min = 0): Date {
  return new Date(y, m - 1, d, h, min);
}

function call(at: Date, usd: number): UsageCall {
  return { at: at.toISOString(), kind: "turn", models: {}, usd };
}

/** start부터 한 시간씩 이어지는 묶음 */
function hoursFrom(start: Date, amounts: number[]): Record<string, number> {
  const startHour = Math.floor(start.getTime() / HOUR) * HOUR;
  return Object.fromEntries(amounts.map((usd, i) => [new Date(startHour + i * HOUR).toISOString(), usd]));
}

function conf(partial: { refreshedAt: Date; hours: Record<string, number>; coveredFrom?: Date }): ConfirmedFile {
  return {
    apiKeyId: "apikey_1",
    refreshedAt: partial.refreshedAt.toISOString(),
    syncedAt: partial.refreshedAt.toISOString(),
    coveredFrom: (partial.coveredFrom ?? new Date("2026-01-01T00:00:00Z")).toISOString(),
    hours: partial.hours,
  };
}

const sameAsUtc = local(2026, 12, 22).getTimezoneOffset() === 0;
/** 로컬 자정이 UTC 정각이 아닌 시간대(+5:30 등)에서는 하루 경계가 시간 묶음을 가른다 */
const midnightOffHour = local(2026, 12, 22).getTime() % HOUR !== 0;

describe("periodCost", () => {
  it.skipIf(midnightOffHour)("기준 시각 앞은 확정, 뒤는 추정", () => {
    const r = periodCost({
      from: local(2026, 12, 22),
      to: local(2026, 12, 23),
      calls: [call(local(2026, 12, 22, 3, 10), 1), call(local(2026, 12, 22, 10, 30), 2)],
      confirmed: conf({
        refreshedAt: local(2026, 12, 22, 9, 40),
        hours: hoursFrom(local(2026, 12, 22), [0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5]),
      }),
    });
    expect(r.confirmedUsd).toBeCloseTo(4.5);
    expect(r.estimatedUsd).toBeCloseTo(2);
    expect(r.usd).toBeCloseTo(6.5);
    // 기준 시각은 UTC 정각으로 내린 값
    expect(r.confirmedUntil).toBe(new Date(Math.floor(local(2026, 12, 22, 9, 40).getTime() / HOUR) * HOUR).toISOString());
  });

  it.skipIf(midnightOffHour)("기준 시각 안의 행 없는 묶음은 0으로 보고, 그 시간의 호출을 추정에 더하지 않는다", () => {
    const r = periodCost({
      from: local(2026, 12, 22),
      to: local(2026, 12, 23),
      calls: [call(local(2026, 12, 22, 2, 15), 3)],
      confirmed: conf({ refreshedAt: local(2026, 12, 22, 5), hours: {} }),
    });
    expect(r).toEqual({ usd: 0, confirmedUsd: 0, estimatedUsd: 0, confirmedUntil: local(2026, 12, 22, 5).toISOString() });
  });

  it.skipIf(sameAsUtc || midnightOffHour)("자정을 걸친 묶음은 그 날짜에만 한 번 센다", () => {
    // 로컬 자정 앞뒤 두 시간씩. UTC 날짜로는 로컬 날짜와 다른 묶음이 섞인다
    const hours = hoursFrom(local(2026, 12, 21, 22), [1, 2, 4, 8]);
    const confirmed = conf({ refreshedAt: local(2026, 12, 22, 6), hours });
    const calls = [call(local(2026, 12, 21, 23, 50), 100), call(local(2026, 12, 22, 0, 10), 100)];
    const yesterday = periodCost({ from: local(2026, 12, 21), to: local(2026, 12, 22), calls, confirmed });
    const today = periodCost({ from: local(2026, 12, 22), to: local(2026, 12, 23), calls, confirmed });
    expect(yesterday.confirmedUsd).toBeCloseTo(3);
    expect(today.confirmedUsd).toBeCloseTo(12);
    expect(yesterday.estimatedUsd).toBe(0);
    expect(today.estimatedUsd).toBe(0);
    expect(yesterday.usd + today.usd).toBeCloseTo(15);
  });

  it("시작 시각이 걸친 묶음은 확정에서 빼고 그 시간 호출을 추정으로", () => {
    const hourStart = new Date(Math.floor(local(2026, 12, 22, 10).getTime() / HOUR) * HOUR);
    const from = new Date(hourStart.getTime() + 20 * 60_000);
    const r = periodCost({
      from,
      to: local(2027, 1, 1),
      calls: [
        call(new Date(hourStart.getTime() + 10 * 60_000), 7), // 시작 전
        call(new Date(hourStart.getTime() + 40 * 60_000), 1), // 걸친 시간, 시작 뒤
        call(new Date(hourStart.getTime() + 90 * 60_000), 5), // 확정된 다음 시간
      ],
      confirmed: conf({ refreshedAt: new Date(hourStart.getTime() + 3 * HOUR), hours: hoursFrom(hourStart, [9, 2, 3]) }),
    });
    expect(r.confirmedUsd).toBeCloseTo(5);
    expect(r.estimatedUsd).toBeCloseTo(1);
    expect(r.usd).toBeCloseTo(6);
  });

  it("끝이 정각이 아니면 걸친 묶음도 확정에서 빼고 그 시간 호출을 추정으로", () => {
    const hourStart = new Date(Math.floor(local(2026, 12, 22, 10).getTime() / HOUR) * HOUR);
    const to = new Date(hourStart.getTime() + HOUR + 30 * 60_000);
    const r = periodCost({
      from: hourStart,
      to,
      calls: [call(new Date(hourStart.getTime() + 70 * 60_000), 1), call(new Date(hourStart.getTime() + 100 * 60_000), 50)],
      confirmed: conf({ refreshedAt: new Date(hourStart.getTime() + 5 * HOUR), hours: hoursFrom(hourStart, [2, 30]) }),
    });
    expect(r.confirmedUsd).toBeCloseTo(2);
    expect(r.estimatedUsd).toBeCloseTo(1);
  });

  it("경계가 시간 묶음을 가르면(정각이 아닌 자정) 그 묶음은 양쪽 확정에서 빠지고 호출을 한 번씩만 추정으로 센다", () => {
    const hourStart = Date.parse("2026-12-21T18:00:00.000Z");
    const boundary = new Date(hourStart + 30 * 60_000); // +5:30 시간대의 로컬 자정
    const confirmed = conf({
      refreshedAt: new Date(hourStart + 4 * HOUR),
      hours: hoursFrom(new Date(hourStart - HOUR), [1, 50, 2]),
    });
    const calls = [call(new Date(hourStart + 10 * 60_000), 3), call(new Date(hourStart + 40 * 60_000), 4)];
    const before = periodCost({ from: new Date(hourStart - 2 * HOUR), to: boundary, calls, confirmed });
    const after = periodCost({ from: boundary, to: new Date(hourStart + 3 * HOUR), calls, confirmed });
    expect(before.confirmedUsd).toBeCloseTo(1);
    expect(before.estimatedUsd).toBeCloseTo(3);
    expect(after.confirmedUsd).toBeCloseTo(2);
    expect(after.estimatedUsd).toBeCloseTo(4);
    expect(before.usd + after.usd).toBeCloseTo(10);
  });

  it("받은 범위(coveredFrom) 앞 시간은 확정으로 세지 않고 호출로 추정한다", () => {
    const hourStart = Date.parse("2026-12-22T00:00:00.000Z");
    const r = periodCost({
      from: new Date(hourStart),
      to: new Date(hourStart + 6 * HOUR),
      calls: [call(new Date(hourStart + 30 * 60_000), 3), call(new Date(hourStart + 150 * 60_000), 40)],
      confirmed: conf({
        refreshedAt: new Date(hourStart + 4 * HOUR),
        coveredFrom: new Date(hourStart + 2 * HOUR),
        hours: { [new Date(hourStart).toISOString()]: 100, [new Date(hourStart + 2 * HOUR).toISOString()]: 5 },
      }),
    });
    expect(r.confirmedUsd).toBeCloseTo(5);
    expect(r.estimatedUsd).toBeCloseTo(3);
    expect(r.usd).toBeCloseTo(8);
  });

  it("받은 범위가 기준 시각 뒤에서 시작하면 확정 없이 usd만", () => {
    const hourStart = Date.parse("2026-12-22T00:00:00.000Z");
    const r = periodCost({
      from: new Date(hourStart),
      to: new Date(hourStart + 6 * HOUR),
      calls: [call(new Date(hourStart + 30 * 60_000), 3)],
      confirmed: conf({ refreshedAt: new Date(hourStart + 2 * HOUR), coveredFrom: new Date(hourStart + 2 * HOUR), hours: {} }),
    });
    expect(r).toEqual({ usd: 3 });
  });

  it("확정이 없으면 usd만, 기간 안 호출 합계와 같다", () => {
    const calls = [call(local(2026, 12, 22, 1), 1), call(local(2026, 12, 22, 23), 2), call(local(2026, 12, 23, 1), 4)];
    expect(periodCost({ from: local(2026, 12, 22), to: local(2026, 12, 23), calls })).toEqual({ usd: 3 });
  });

  it("기준 시각이 기간 시작 앞이면 모두 추정이라 usd만", () => {
    const r = periodCost({
      from: local(2026, 12, 22),
      to: local(2026, 12, 23),
      calls: [call(local(2026, 12, 22, 1), 1)],
      confirmed: conf({ refreshedAt: local(2026, 12, 21, 20), hours: hoursFrom(local(2026, 12, 21), [5]) }),
    });
    expect(r).toEqual({ usd: 1 });
  });

  it("읽을 수 없는 시각의 호출과 기준 시각은 건너뛴다", () => {
    const calls = [call(local(2026, 12, 22, 1), 1), { ...call(local(2026, 12, 22, 1), 9), at: "깨진 시각" }];
    const r = periodCost({
      from: local(2026, 12, 22),
      to: local(2026, 12, 23),
      calls,
      confirmed: { apiKeyId: "k", refreshedAt: "깨진", syncedAt: "깨진", coveredFrom: "2026-01-01T00:00:00Z", hours: {} },
    });
    expect(r).toEqual({ usd: 1 });
  });
});
