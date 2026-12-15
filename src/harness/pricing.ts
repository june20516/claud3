import type { TokenUsage, UsageByModel } from "./events.js";

/** 1M 토큰당 USD */
export interface ModelPrice {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

/** 웹 검색 요청 하나의 가격(USD). 토큰 가격과 따로 붙는다 */
export const WEB_SEARCH_USD_PER_REQUEST = 0.01;

export type PriceTable = Record<string, ModelPrice>;

const OPUS_5_5: ModelPrice = { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 };

export const DEFAULT_PRICE_TABLE: PriceTable = {
  "claude-opus-5-5": OPUS_5_5,
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
  "claude-fable-5-2": { input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10 },
};

/** 키 바로 뒤 글자가 숫자면 다른 모델(`claude-opus-5-50`)이라 접두어로 보지 않는다 */
function isPrefixOfModel(key: string, model: string): boolean {
  return model.startsWith(key) && !/\d/.test(model.charAt(key.length));
}

/** 같은 키 → 접두어가 가장 길게 맞는 키 → Opus 5.5 (비용을 낮게 잡지 않기 위해) */
function findPrice(model: string, table: PriceTable): ModelPrice {
  const exact = table[model];
  if (exact !== undefined) return exact;
  const prefix = Object.keys(table)
    .filter((key) => isPrefixOfModel(key, model))
    .sort((a, b) => b.length - a.length)[0];
  return prefix === undefined ? OPUS_5_5 : table[prefix];
}

export function estimateCostUsd(model: string, usage: TokenUsage, table: PriceTable = DEFAULT_PRICE_TABLE): number {
  const price = findPrice(model, table);
  return (
    (usage.input * price.input +
      usage.output * price.output +
      usage.cacheRead * price.cacheRead +
      usage.cacheWrite * price.cacheWrite) /
    1_000_000
  );
}

/** 모델마다 그 모델 가격으로 토큰 비용을 내고, 웹 검색 요청 비용을 더한다 */
export function estimateModelUsageCostUsd(usageByModel: UsageByModel, table: PriceTable = DEFAULT_PRICE_TABLE): number {
  let total = 0;
  for (const [model, usage] of Object.entries(usageByModel)) {
    total += estimateCostUsd(model, usage, table) + usage.webSearchRequests * WEB_SEARCH_USD_PER_REQUEST;
  }
  return total;
}
