import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { initialMood } from "../src/persona/mood.js";
import type { MoodState } from "../src/persona/mood.js";
import type { PersonaProfile } from "../src/persona/profile.js";
import { cpuUsageBetween, createSystemSignalSources, parseMemoryStatusLevel, sampleCpuUsage, signalEvents } from "../src/persona/signals.js";
import type { SignalSources } from "../src/persona/signals.js";

const PROFILE = JSON.parse(
  readFileSync(new URL("./fixtures/persona-rapi.json", import.meta.url), "utf8"),
) as PersonaProfile;
const OFFICE_PROFILE: PersonaProfile = { ...PROFILE, workHours: { days: [1, 2, 3, 4, 5], start: "09:00", end: "18:00" } };
const WEDNESDAY_10 = new Date(2026, 10, 4, 10, 0);
const WEDNESDAY_20 = new Date(2026, 10, 4, 20, 0);
const SATURDAY = new Date(2026, 10, 7, 10, 0);

function sources(overrides: Partial<SignalSources> = {}): SignalSources {
  return {
    now: WEDNESDAY_10,
    readMemoryAvailablePercent: async () => 50,
    loadAverage1m: 1,
    cpuCount: 8,
    ...overrides,
  };
}

function freshState(now: Date): MoodState {
  return initialMood(now);
}

describe("parseMemoryStatusLevel", () => {
  it("숫자 한 줄을 읽고, 아니면 undefined", () => {
    expect(parseMemoryStatusLevel("81\n")).toBe(81);
    expect(parseMemoryStatusLevel("abc")).toBeUndefined();
  });
});

describe("signalEvents", () => {
  it("메모리 읽기와 CPU 샘플을 동시에 시작하고 이벤트 순서는 그대로다", async () => {
    let releaseMemory = (): void => undefined;
    const memoryGate = new Promise<void>((resolve) => {
      releaseMemory = resolve;
    });
    let cpuStartedBeforeMemoryDone = false;
    let memoryDone = false;
    const pending = signalEvents(
      freshState(WEDNESDAY_10),
      OFFICE_PROFILE,
      sources({
        readMemoryAvailablePercent: async () => {
          await memoryGate;
          memoryDone = true;
          return 5;
        },
        readCpuUsage: async () => {
          cpuStartedBeforeMemoryDone = !memoryDone;
          return 0.99;
        },
      }),
      false,
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    releaseMemory();
    expect(await pending).toEqual([{ kind: "memoryPressure" }, { kind: "cpuBusy" }]);
    expect(cpuStartedBeforeMemoryDone).toBe(true);
  });

  it("평일 업무 시간, 여유 있는 시스템이면 신호 없음", async () => {
    expect(await signalEvents(freshState(WEDNESDAY_10), OFFICE_PROFILE, sources(), true)).toEqual([]);
  });

  it("메모리 여유율 15% 미만이면 memoryPressure, 읽지 못하면 건너뜀", async () => {
    const low = sources({ readMemoryAvailablePercent: async () => 14 });
    expect(await signalEvents(freshState(WEDNESDAY_10), PROFILE, low, false)).toEqual([{ kind: "memoryPressure" }]);
    const unknown = sources({ readMemoryAvailablePercent: async () => undefined });
    expect(await signalEvents(freshState(WEDNESDAY_10), PROFILE, unknown, false)).toEqual([]);
  });

  it("1분 loadavg ÷ 코어 수가 0.8을 넘으면 cpuBusy", async () => {
    expect(await signalEvents(freshState(WEDNESDAY_10), PROFILE, sources({ loadAverage1m: 7 }), false)).toEqual([
      { kind: "cpuBusy" },
    ]);
  });

  it("darwin처럼 CPU 사용률을 읽는 출처가 있으면 loadavg 대신 사용률이 0.8을 넘을 때만 cpuBusy", async () => {
    const busyLoad = { loadAverage1m: 8 };
    const at = (usage: number | undefined) => sources({ ...busyLoad, readCpuUsage: async () => usage });
    expect(await signalEvents(freshState(WEDNESDAY_10), PROFILE, at(0.9), false)).toEqual([{ kind: "cpuBusy" }]);
    expect(await signalEvents(freshState(WEDNESDAY_10), PROFILE, at(0.3), false)).toEqual([]);
    expect(await signalEvents(freshState(WEDNESDAY_10), PROFILE, at(undefined), false)).toEqual([]);
  });

  it("사용률이 정확히 0.8이면 cpuBusy가 아니고 0.81이면 cpuBusy", async () => {
    const at = (usage: number) => sources({ readCpuUsage: async () => usage });
    expect(await signalEvents(freshState(WEDNESDAY_10), PROFILE, at(0.8), false)).toEqual([]);
    expect(await signalEvents(freshState(WEDNESDAY_10), PROFILE, at(0.81), false)).toEqual([{ kind: "cpuBusy" }]);
  });

  it("주말 세션의 첫 입력에만 weekendStart", async () => {
    const weekend = sources({ now: SATURDAY });
    expect(await signalEvents(freshState(SATURDAY), PROFILE, weekend, true)).toEqual([{ kind: "weekendStart" }]);
    expect(await signalEvents(freshState(SATURDAY), PROFILE, weekend, false)).toEqual([]);
  });

  it("업무 시간이 정해진 인격에게 업무 시간 밖에 말을 걸면 afterHours", async () => {
    const evening = sources({ now: WEDNESDAY_20 });
    expect(await signalEvents(freshState(WEDNESDAY_20), OFFICE_PROFILE, evening, false)).toEqual([{ kind: "afterHours" }]);
    expect(await signalEvents(freshState(WEDNESDAY_20), PROFILE, evening, false)).toEqual([]);
  });

  it("마지막 갱신 후 8시간이 넘었으면 returnAfterBreak", async () => {
    const longAgo = initialMood(new Date(WEDNESDAY_10.getTime() - 9 * 3_600_000));
    expect(await signalEvents(longAgo, PROFILE, sources(), false)).toEqual([{ kind: "returnAfterBreak" }]);
  });
});

describe("cpuUsageBetween", () => {
  const before = { idle: 100, total: 200 };

  it("1 − idle 증가분 ÷ 전체 증가분", () => {
    expect(cpuUsageBetween(before, { idle: 110, total: 300 })).toBeCloseTo(0.9);
    expect(cpuUsageBetween(before, { idle: 170, total: 300 })).toBeCloseTo(0.3);
  });

  it("증가분이 0이거나 줄었으면 undefined", () => {
    expect(cpuUsageBetween(before, before)).toBeUndefined();
    expect(cpuUsageBetween(before, { idle: 90, total: 150 })).toBeUndefined();
  });

  it("전체는 늘었는데 idle만 줄었으면(카운터 이상) undefined", () => {
    expect(cpuUsageBetween(before, { idle: 90, total: 300 })).toBeUndefined();
  });
});

describe("sampleCpuUsage", () => {
  it("두 번 읽은 차이로 사용률을 낸다", async () => {
    const reads = [{ idle: 100, total: 200 }, { idle: 110, total: 300 }];
    expect(await sampleCpuUsage(() => reads.shift()!, async () => {})).toBeCloseTo(0.9);
  });

  it("읽다 예외가 나면 undefined", async () => {
    const failing = (): never => {
      throw new Error("읽기 실패");
    };
    expect(await sampleCpuUsage(failing, async () => {})).toBeUndefined();
  });
});

describe("createSystemSignalSources", () => {
  const now = new Date(2026, 10, 4, 10, 0);

  it("darwin이면 readCpuUsage를 주입하고, 그 밖의 OS는 주입하지 않는다", () => {
    expect(createSystemSignalSources(now, "darwin").readCpuUsage).toBeTypeOf("function");
    expect(createSystemSignalSources(now, "linux").readCpuUsage).toBeUndefined();
  });
});
