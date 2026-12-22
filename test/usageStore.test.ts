import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addUsage, readUsage, remainingCreditUsd, resetStartingCredit } from "../src/usageStore.js";

const DEFAULT_SNAPSHOT = { startingCreditUsd: 100, spentUsd: 0 };

describe("usageStore", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "claud3-usage-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("파일이 없으면 기본값을 반환한다", async () => {
    expect(await readUsage(dir)).toEqual(DEFAULT_SNAPSHOT);
  });

  it("JSON이 깨졌으면 기본값을 반환한다", async () => {
    await writeFile(join(dir, "usage.json"), "{ 깨진", "utf8");
    expect(await readUsage(dir)).toEqual(DEFAULT_SNAPSHOT);
  });

  it("addUsage를 두 번 호출하면 누적되고 파일에 기록된다", async () => {
    await addUsage(0.5, dir);
    const snapshot = await addUsage(0.5, dir);
    expect(snapshot.spentUsd).toBe(1.0);

    const saved = JSON.parse(await readFile(join(dir, "usage.json"), "utf8"));
    expect(saved).toEqual({ startingCreditUsd: 100, spentUsd: 1.0 });
  });

  it("다른 쪽에서 파일을 바꿨으면 바뀐 값에 더한다", async () => {
    await addUsage(0.5, dir);
    await writeFile(join(dir, "usage.json"), JSON.stringify({ startingCreditUsd: 100, spentUsd: 10 }), "utf8");
    const snapshot = await addUsage(0.25, dir);
    expect(snapshot.spentUsd).toBe(10.25);
  });

  it("비용이 유한수가 아니거나 음수면 기록하지 않는다", async () => {
    await addUsage(0.5, dir);
    for (const invalid of [Number.NaN, Number.POSITIVE_INFINITY, -1]) {
      expect((await addUsage(invalid, dir)).spentUsd).toBe(0.5);
    }
    expect((await readUsage(dir)).spentUsd).toBe(0.5);
  });

  it("디렉터리가 없으면 만든다", async () => {
    const nested = join(dir, "a", "b");
    await addUsage(1, nested);
    expect((await readUsage(nested)).spentUsd).toBe(1);
  });

  it("남은 크레딧은 0 아래로 내려가지 않는다", () => {
    expect(remainingCreditUsd({ startingCreditUsd: 100, spentUsd: 120 })).toBe(0);
    expect(remainingCreditUsd({ startingCreditUsd: 100, spentUsd: 30 })).toBe(70);
  });

  it("동시에 기록해도 모두 누적된다", async () => {
    await Promise.all([addUsage(0.1, dir), addUsage(0.2, dir), addUsage(0.3, dir)]);
    expect((await readUsage(dir)).spentUsd).toBeCloseTo(0.6);
  });

  it("startedOn을 읽고 addUsage가 보존한다", async () => {
    await writeFile(
      join(dir, "usage.json"),
      JSON.stringify({ startingCreditUsd: 50, spentUsd: 1, startedOn: "2026-12-01" }),
      "utf8",
    );
    expect(await addUsage(1, dir)).toEqual({ startingCreditUsd: 50, spentUsd: 2, startedOn: "2026-12-01" });
  });

  it("형식이 틀린 startedOn은 버린다", async () => {
    await writeFile(
      join(dir, "usage.json"),
      JSON.stringify({ startingCreditUsd: 50, spentUsd: 1, startedOn: "어제" }),
      "utf8",
    );
    expect(await readUsage(dir)).toEqual({ startingCreditUsd: 50, spentUsd: 1 });
  });

  it("resetStartingCredit은 잔액·누적·날짜를 새로 쓴다", async () => {
    await addUsage(3, dir);
    const expected = {
      startingCreditUsd: 20,
      spentUsd: 0,
      startedOn: "2026-12-17",
      startedAt: "2026-12-17T05:30:00.000Z",
    };
    expect(await resetStartingCredit(20, "2026-12-17", dir, new Date("2026-12-17T05:30:00Z"))).toEqual(expected);
    expect(await readUsage(dir)).toEqual(expected);
  });

  it("resetStartingCredit은 날짜 형식이 틀리면 거절한다", async () => {
    await expect(resetStartingCredit(10, "2026-1-7", dir)).rejects.toThrow();
  });

  it("resetStartingCredit은 음수·NaN·무한대를 거절한다", async () => {
    await expect(resetStartingCredit(-1, "2026-12-17", dir)).rejects.toThrow();
    await expect(resetStartingCredit(Number.NaN, "2026-12-17", dir)).rejects.toThrow();
    await expect(resetStartingCredit(Number.POSITIVE_INFINITY, "2026-12-17", dir)).rejects.toThrow();
  });

  it("resetStartingCredit은 시각을 주지 않으면 지금 시각을 startedAt에 쓴다", async () => {
    const before = Date.now();
    const { startedAt } = await resetStartingCredit(20, "2026-12-17", dir);
    expect(Date.parse(startedAt ?? "")).toBeGreaterThanOrEqual(before);
    expect(Date.parse(startedAt ?? "")).toBeLessThanOrEqual(Date.now());
  });

  it("addUsage는 startedAt을 보존한다", async () => {
    await resetStartingCredit(20, "2026-12-22", dir, new Date("2026-12-22T05:30:00Z"));
    expect((await addUsage(1, dir)).startedAt).toBe("2026-12-22T05:30:00.000Z");
  });

  it.each(["어제", "2026-12-22", 5])("ISO 시각이 아닌 startedAt %j은 그 키만 버린다", async (startedAt) => {
    await writeFile(
      join(dir, "usage.json"),
      JSON.stringify({ startingCreditUsd: 50, spentUsd: 1, startedOn: "2026-12-01", startedAt }),
      "utf8",
    );
    expect(await readUsage(dir)).toEqual({ startingCreditUsd: 50, spentUsd: 1, startedOn: "2026-12-01" });
  });
});
