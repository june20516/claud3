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

export const DEFAULT_PRICE_TABLE: PriceTable = {
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
  "claude-fable-5-2": { input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10 },
};

/** 기본 가격표의 복사본에 사용자가 고친 가격을 덮은 새 표 */
export function resolvePriceTable(overrides: Record<string, ModelPrice> = {}): PriceTable {
  const entries = Object.entries({ ...DEFAULT_PRICE_TABLE, ...overrides });
  return Object.fromEntries(entries.map(([model, price]) => [model, { ...price }]));
}

/** 키 바로 뒤 글자가 숫자면 다른 모델(`claude-opus-5-50`)이라 접두어로 보지 않는다 */
function isPrefixOfModel(key: string, model: string): boolean {
  return model.startsWith(key) && !/\d/.test(model.charAt(key.length));
}

/** 어림으로 값을 냈을 때의 이유. 같은 이름·접두어는 어림이 아니다 */
export type CostApprox = "family" | "maxPrice" | "noResponse";

export interface CostEstimate {
  usd: number;
  approx?: CostApprox;
}

const MODEL_FAMILIES = ["opus", "sonnet", "haiku", "fable", "mythos"];

/** 이름에서 가장 앞에 나온 계열(소문자 비교) */
function familyOf(model: string): string | undefined {
  const lower = model.toLowerCase();
  let found: { family: string; index: number } | undefined;
  for (const family of MODEL_FAMILIES) {
    const index = lower.indexOf(family);
    if (index >= 0 && (found === undefined || index < found.index)) found = { family, index };
  }
  return found?.family;
}

/** 가격표 전체에서 칸마다 가장 비싼 단가 */
function maxPrice(table: PriceTable): ModelPrice {
  const prices = Object.values(table);
  const maxOf = (field: keyof ModelPrice) => Math.max(0, ...prices.map((price) => price[field]));
  return { input: maxOf("input"), output: maxOf("output"), cacheRead: maxOf("cacheRead"), cacheWrite: maxOf("cacheWrite") };
}

/** 같은 키 → 접두어가 가장 길게 맞는 키 → 같은 계열에서 입력 단가가 가장 비싼 항목 → 칸별 최댓값 */
function findPrice(model: string, table: PriceTable): { price: ModelPrice; approx?: CostApprox } {
  const exact = table[model];
  if (exact !== undefined) return { price: exact };
  const prefix = Object.keys(table)
    .filter((key) => isPrefixOfModel(key, model))
    .sort((a, b) => b.length - a.length)[0];
  if (prefix !== undefined) return { price: table[prefix] };

  const family = familyOf(model);
  if (family !== undefined) {
    const sameFamily = Object.entries(table)
      .filter(([key]) => key.toLowerCase().includes(family))
      .map(([, price]) => price)
      .sort((a, b) => b.input - a.input)[0];
    if (sameFamily !== undefined) return { price: sameFamily, approx: "family" };
  }
  return { price: maxPrice(table), approx: "maxPrice" };
}

export function estimateCost(model: string, usage: TokenUsage, table: PriceTable = DEFAULT_PRICE_TABLE): CostEstimate {
  const { price, approx } = findPrice(model, table);
  const usd =
    (usage.input * price.input +
      usage.output * price.output +
      usage.cacheRead * price.cacheRead +
      usage.cacheWrite * price.cacheWrite) /
    1_000_000;
  return approx === undefined ? { usd } : { usd, approx };
}

export function estimateCostUsd(model: string, usage: TokenUsage, table: PriceTable = DEFAULT_PRICE_TABLE): number {
  return estimateCost(model, usage, table).usd;
}

/** 모델마다 그 모델 가격으로 토큰 비용을 내고, 웹 검색 요청 비용을 더한다. 어림 이유는 maxPrice가 family보다 우선 */
export function estimateModelUsageCostByModel(
  usageByModel: UsageByModel,
  table: PriceTable = DEFAULT_PRICE_TABLE,
): CostEstimate & { byModel: Record<string, number> } {
  let usd = 0;
  let approx: CostApprox | undefined;
  const byModel: Record<string, number> = {};
  for (const [model, usage] of Object.entries(usageByModel)) {
    const cost = estimateCost(model, usage, table);
    byModel[model] = cost.usd + usage.webSearchRequests * WEB_SEARCH_USD_PER_REQUEST;
    usd += byModel[model];
    if (cost.approx === "maxPrice" || (cost.approx === "family" && approx === undefined)) approx = cost.approx;
  }
  return approx === undefined ? { usd, byModel } : { usd, approx, byModel };
}

export function estimateModelUsageCost(usageByModel: UsageByModel, table: PriceTable = DEFAULT_PRICE_TABLE): CostEstimate {
  const { byModel: _byModel, ...estimate } = estimateModelUsageCostByModel(usageByModel, table);
  return estimate;
}

export function estimateModelUsageCostUsd(usageByModel: UsageByModel, table: PriceTable = DEFAULT_PRICE_TABLE): number {
  return estimateModelUsageCost(usageByModel, table).usd;
}
