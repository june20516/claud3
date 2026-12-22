import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  appendUsageCall,
  onUsageCall,
  parseUsageLines,
  recordCall,
  resetUsageLogWarningForTest,
  usageLogPath,
  type UsageCall,
} from "../src/usageLog.js";
import { readUsage, resetStartingCredit } from "../src/usageStore.js";

function call(overrides: Partial<UsageCall> = {}): UsageCall {
  return {
    at: "2026-12-17T01:00:00.000Z",
    kind: "turn",
    models: { "claude-opus-5-5": { input: 1, cacheRead: 2, cacheWrite: 3, output: 4, webSearchRequests: 0 } },
    usd: 0.5,
    ...overrides,
  };
}

async function readLog(dir: string, date: Date): Promise<string> {
  return readFile(usageLogPath(dir, date), "utf8");
}

describe("usageLog", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "claud3-usagelog-"));
    resetUsageLogWarningForTest();
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("로컬 달 기준 경로를 만든다", () => {
    expect(usageLogPath("/d", new Date(2026, 0, 5))).toBe(join("/d", "usage", "2026-01.jsonl"));
  });

  it("달별 파일에 한 줄씩 쓰고 다시 읽는다", async () => {
    const a = call({ usd: 1 });
    const b = call({ usd: 2, kind: "persona", purpose: "toneJudge", approx: "family" });
    await appendUsageCall(a, dir);
    await appendUsageCall(b, dir);
    const text = await readLog(dir, new Date(a.at));
    const r = parseUsageLines(text, vi.fn());
    expect(r.calls).toEqual([a, b]);
    expect(r.consumed).toBe(Buffer.byteLength(text));
  });

  it("modelUsd는 숫자가 아닌 값의 키만 버리고, 객체가 아니거나 남는 것이 없으면 뺀다", () => {
    const onBroken = vi.fn();
    const lines = [
      { ...call(), modelUsd: { a: 0.1, b: "1", c: null } },
      { ...call(), modelUsd: [1] },
      { ...call(), modelUsd: { a: "x" } },
    ];
    const r = parseUsageLines(lines.map((line) => `${JSON.stringify(line)}\n`).join(""), onBroken);
    expect(r.calls.map((item) => item.modelUsd)).toEqual([{ a: 0.1 }, undefined, undefined]);
    expect(r.calls.every((item, i) => i === 0 || !("modelUsd" in item))).toBe(true);
    expect(onBroken).not.toHaveBeenCalled();
  });

  it("반쯤 쓴 끝 줄은 consumed에 넣지 않고 경고하지 않는다", () => {
    const onBroken = vi.fn();
    const line = JSON.stringify(call()) + "\n";
    const r = parseUsageLines(line + '{"at":', onBroken);
    expect(r.calls).toHaveLength(1);
    expect(r.consumed).toBe(Buffer.byteLength(line));
    expect(onBroken).not.toHaveBeenCalled();
  });

  it("깨진 중간 줄은 건너뛰고 onBroken", () => {
    const onBroken = vi.fn();
    const r = parseUsageLines("x\n" + JSON.stringify(call()) + "\n", onBroken);
    expect(r.calls).toHaveLength(1);
    expect(onBroken).toHaveBeenCalledTimes(1);
  });

  it("모양이 틀린 줄(models 칸이 숫자가 아님)은 깨진 줄로 본다", () => {
    const onBroken = vi.fn();
    const bad = { ...call(), models: { m: { input: "1" } } };
    const r = parseUsageLines(JSON.stringify(bad) + "\n", onBroken);
    expect(r.calls).toHaveLength(0);
    expect(onBroken).toHaveBeenCalledTimes(1);
  });

  it("두 writer가 번갈아 써도 줄이 섞이지 않는다", async () => {
    const writer = (tag: string) =>
      Promise.all(Array.from({ length: 50 }, (_, i) => appendUsageCall(call({ sessionId: `${tag}${i}` }), dir)));
    await Promise.all([writer("a"), writer("b")]);
    const r = parseUsageLines(await readLog(dir, new Date(call().at)), vi.fn());
    expect(r.calls).toHaveLength(100);
  });

  it("recordCall은 usage.json 누적에도 더하고 startedOn을 지킨다", async () => {
    await resetStartingCredit(50, "2026-12-01", dir, new Date("2026-12-01T00:00:00Z"));
    await recordCall(call({ usd: 1.5 }), dir, vi.fn());
    expect(await readUsage(dir)).toEqual({
      startingCreditUsd: 50,
      spentUsd: 1.5,
      startedOn: "2026-12-01",
      startedAt: "2026-12-01T00:00:00.000Z",
    });
  });

  it("옛 usage.json(날짜 없음)에 더해도 날짜가 생기지 않는다", async () => {
    await recordCall(call({ usd: 1 }), dir, vi.fn());
    expect(await readUsage(dir)).toEqual({ startingCreditUsd: 100, spentUsd: 1 });
  });

  it("로그 쓰기 실패 경고는 프로세스당 한 번이고 누적은 계속 더한다", async () => {
    // usage 폴더 자리에 파일을 두어 로그만 쓰지 못하게 한다
    await writeFile(join(dir, "usage"), "x");
    const warn = vi.fn();
    await recordCall(call({ usd: 1 }), dir, warn);
    await recordCall(call({ usd: 1 }), dir, warn);
    const messages = warn.mock.calls.map((c) => String(c[0]));
    expect(messages.filter((m) => m.startsWith("비용 기록을 쓰지 못했습니다: "))).toHaveLength(1);
    expect((await readUsage(dir)).spentUsd).toBe(2);
  });

  it("잘못된 at이어도 현재 달 파일에 쓴다", async () => {
    await appendUsageCall(call({ at: "not-a-date" }), dir);
    const text = await readLog(dir, new Date());
    expect(parseUsageLines(text, vi.fn()).calls).toHaveLength(1);
  });

  it("onUsageCall 구독자는 기록된 줄을 받고 예외는 삼키며 해제할 수 있다", async () => {
    const got: UsageCall[] = [];
    const off = onUsageCall((c) => got.push(c));
    const offBad = onUsageCall(() => {
      throw new Error("boom");
    });
    const c = call();
    await recordCall(c, dir, vi.fn());
    expect(got).toEqual([c]);
    off();
    offBad();
    await recordCall(c, dir, vi.fn());
    expect(got).toHaveLength(1);
  });
});
