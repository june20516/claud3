import { describe, expect, it } from "vitest";
import { DEFAULT_PRICE_TABLE, WEB_SEARCH_USD_PER_REQUEST, estimateCostUsd, estimateModelUsageCostUsd } from "../src/harness/pricing.js";
import type { TokenUsage } from "../src/harness/events.js";

const none: TokenUsage = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };

describe("estimateCostUsd", () => {
  it("입력과 출력 토큰 가격을 더한다", () => {
    const usage = { ...none, input: 1_000_000, output: 1_000_000 };
    expect(estimateCostUsd("claude-haiku-5-5", usage)).toBeCloseTo(0.6);
  });

  it("캐시 읽기·쓰기 가격을 따로 적용한다", () => {
    expect(estimateCostUsd("claude-opus-5-5", { ...none, cacheRead: 1_000_000 })).toBeCloseTo(0.2);
    expect(estimateCostUsd("claude-opus-5-5", { ...none, cacheWrite: 1_000_000 })).toBeCloseTo(5);
  });

  it("접두어가 맞는 모델은 그 가격을 쓴다", () => {
    const usage = { ...none, input: 1_000_000 };
    expect(estimateCostUsd("claude-opus-5-5[1m]", usage)).toBeCloseTo(4);
  });

  it("접두어가 여럿 맞으면 가장 긴 키를 쓴다", () => {
    const table = {
      "claude-opus": { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 },
      "claude-opus-5-5": { input: 2, output: 2, cacheRead: 2, cacheWrite: 2 },
    };
    expect(estimateCostUsd("claude-opus-5-5-x", { ...none, input: 1_000_000 }, table)).toBeCloseTo(2);
  });

  it("키 바로 뒤가 숫자면 접두어로 보지 않고 Opus 5.5 가격으로 폴백한다", () => {
    const usage = { ...none, input: 1_000_000 };
    expect(estimateCostUsd("claude-sonnet-5-50", usage)).toBeCloseTo(4);
    expect(estimateCostUsd("claude-opus-5-5-20260101", usage)).toBeCloseTo(4);
    const table = { "claude-x-1": { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 } };
    expect(estimateCostUsd("claude-x-10", usage, table)).toBeCloseTo(4);
    expect(estimateCostUsd("claude-x-1[1m]", usage, table)).toBeCloseTo(1);
  });

  it("모르는 모델은 Opus 5.5 가격을 쓴다", () => {
    expect(estimateCostUsd("x-model", { ...none, output: 1_000_000 })).toBeCloseTo(20);
  });

  it("가격표에 네 모델이 있다", () => {
    expect(Object.keys(DEFAULT_PRICE_TABLE).sort()).toEqual([
      "claude-fable-5-2",
      "claude-haiku-5-5",
      "claude-opus-5-5",
      "claude-sonnet-5-5",
    ]);
  });
});

describe("estimateModelUsageCostUsd", () => {
  it("모델마다 그 모델 가격을 쓰고, 웹 검색 요청 수 × 요청당 가격을 더한다", () => {
    const cost = estimateModelUsageCostUsd({
      "claude-opus-5-5": { ...none, input: 1_000_000, webSearchRequests: 3 },
      "claude-haiku-5-5": { ...none, output: 1_000_000, webSearchRequests: 0 },
    });
    expect(WEB_SEARCH_USD_PER_REQUEST).toBe(0.01);
    expect(cost).toBeCloseTo(4 + 0.5 + 0.03);
  });

  it("빈 사용량은 0", () => {
    expect(estimateModelUsageCostUsd({})).toBe(0);
  });
});
