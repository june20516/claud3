import { describe, expect, it } from "vitest";
import {
  DEFAULT_PRICE_TABLE,
  WEB_SEARCH_USD_PER_REQUEST,
  estimateCost,
  estimateCostUsd,
  estimateModelUsageCost,
  estimateModelUsageCostUsd,
} from "../src/harness/pricing.js";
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

  it("키 바로 뒤가 숫자면 접두어로 보지 않고 같은 계열 가장 비싼 가격을 쓴다", () => {
    const usage = { ...none, input: 1_000_000 };
    expect(estimateCostUsd("claude-sonnet-5-50", usage)).toBeCloseTo(2);
    const table = { "claude-x-1": { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 } };
    expect(estimateCostUsd("claude-x-10", usage, table)).toBeCloseTo(1);
    expect(estimateCostUsd("claude-x-1[1m]", usage, table)).toBeCloseTo(1);
  });

  it("계열도 모르는 모델은 칸마다 가장 비싼 단가를 쓴다", () => {
    expect(estimateCostUsd("x-model", { ...none, output: 1_000_000 })).toBeCloseTo(40);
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

const tokens = (input: number, output: number): TokenUsage => ({ ...none, input, output });
const m = (input: number, output: number, webSearchRequests: number) => ({ ...none, input, output, webSearchRequests });
const prices = Object.entries(DEFAULT_PRICE_TABLE);
const maxInputOf = (family: string): number =>
  Math.max(...prices.filter(([key]) => key.includes(family)).map(([, price]) => price.input));
const maxOf = (field: "input" | "output"): number => Math.max(...prices.map(([, price]) => price[field]));

describe("estimateCost", () => {
  it("같은 이름·접두어는 어림이 아니다", () => {
    expect(estimateCost("claude-haiku-5-5", tokens(1_000_000, 0)).approx).toBeUndefined();
    expect(estimateCost("claude-haiku-5-5-20261201", tokens(1_000_000, 0)).approx).toBeUndefined();
  });

  it("모르는 같은 계열은 그 계열에서 입력 단가가 가장 비싼 항목의 가격", () => {
    const r = estimateCost("claude-sonnet-9", tokens(1_000_000, 0));
    expect(r.usd).toBeCloseTo(maxInputOf("sonnet"));
    expect(r.approx).toBe("family");
  });

  it("계열 이름이 여럿이면 가장 앞에 나온 것을 쓴다", () => {
    const table = {
      "claude-opus-1": { input: 9, output: 9, cacheRead: 9, cacheWrite: 9 },
      "claude-haiku-1": { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 },
    };
    expect(estimateCost("x-HAIKU-opus", tokens(1_000_000, 0), table).usd).toBeCloseTo(1);
  });

  it("같은 계열 항목이 여럿이면 입력 단가가 큰 항목의 가격 전체를 쓴다", () => {
    const table = {
      "claude-opus-1": { input: 1, output: 100, cacheRead: 1, cacheWrite: 1 },
      "claude-opus-2": { input: 9, output: 2, cacheRead: 3, cacheWrite: 4 },
    };
    const usage = { input: 1_000_000, output: 1_000_000, cacheRead: 1_000_000, cacheWrite: 1_000_000 };
    expect(estimateCost("claude-opus-9", usage, table)).toEqual({ usd: 9 + 2 + 3 + 4, approx: "family" });
  });

  it("가격표에 그 계열이 없으면 칸마다 가장 비싼 단가", () => {
    const r = estimateCost("claude-mythos-1", tokens(1_000_000, 1_000_000));
    expect(r.usd).toBeCloseTo(maxOf("input") + maxOf("output"));
    expect(r.approx).toBe("maxPrice");
  });

  it("계열도 모르면 칸마다 가장 비싼 단가", () => {
    const r = estimateCost("gpt-x", tokens(1_000_000, 1_000_000));
    expect(r.approx).toBe("maxPrice");
    expect(r.usd).toBeCloseTo(maxOf("input") + maxOf("output"));
  });
});

describe("estimateModelUsageCost", () => {
  it("여러 모델이면 maxPrice가 family보다 우선하고 웹 검색을 더한다", () => {
    const r = estimateModelUsageCost({ "claude-opus-9": m(1, 0, 0), foo: m(1, 0, 2) });
    expect(r.approx).toBe("maxPrice");
    const expected = (1 * maxInputOf("opus") + 1 * maxOf("input")) / 1_000_000 + 2 * WEB_SEARCH_USD_PER_REQUEST;
    expect(r.usd).toBeCloseTo(expected, 10);
  });

  it("순서를 뒤집어 maxPrice 모델이 먼저 나와도 maxPrice가 남는다", () => {
    const r = estimateModelUsageCost({ foo: m(1, 0, 0), "claude-opus-9": m(1, 0, 1) });
    expect(r.approx).toBe("maxPrice");
    const expected = (maxOf("input") + maxInputOf("opus")) / 1_000_000 + WEB_SEARCH_USD_PER_REQUEST;
    expect(r.usd).toBeCloseTo(expected, 10);
  });

  it("어림이 family뿐이면 family, 없으면 이유 없음", () => {
    expect(estimateModelUsageCost({ "claude-opus-9": m(1, 0, 0) }).approx).toBe("family");
    expect(estimateModelUsageCost({ "claude-opus-5-5": m(1, 0, 0) }).approx).toBeUndefined();
  });
});
