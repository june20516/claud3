import type { TokenUsage } from "../harness/events.js";
import { ModelCallError } from "../harness/model/client.js";
import type { ModelClient, StructuredRequest } from "../harness/model/client.js";
import { estimateCost } from "../harness/pricing.js";
import type { CostEstimate } from "../harness/pricing.js";
import type { UsageCall } from "../usageLog.js";

export interface RecordingContext {
  sessionId: () => string | undefined;
  record: (call: UsageCall) => void;
  now?: () => Date;
}

/** 응답 전에 끊긴 호출의 입력 토큰 어림: system·prompt·schema 글자 수(코드 포인트) 합. 글자 하나를 토큰 하나로 본다 */
function noResponseUsage(request: StructuredRequest): TokenUsage {
  const chars = (text: string): number => [...text].length;
  const input = chars(request.system ?? "") + chars(request.prompt) + chars(JSON.stringify(request.schema));
  return { input, cacheRead: 0, cacheWrite: 0, output: request.maxTokens };
}

/** 응답 전에 끊긴 짧은 호출의 금액 어림. 입력은 글자 수 합, 출력은 `maxTokens`, 캐시 0 */
export function noResponseEstimate(request: StructuredRequest): CostEstimate {
  return { usd: estimateCost(request.model, noResponseUsage(request)).usd, approx: "noResponse" };
}

/** 모든 구조화 호출을 성공·실패와 관계없이 한 줄씩 기록하고, 결과나 예외는 그대로 넘기는 래퍼 */
export function createRecordingModelClient(inner: ModelClient, ctx: RecordingContext): ModelClient {
  const emit = (request: StructuredRequest, usage: TokenUsage, estimate: CostEstimate): void => {
    const call: UsageCall = {
      at: (ctx.now ?? (() => new Date()))().toISOString(),
      kind: request.purpose === "rulebookMerge" ? "rulebookMerge" : "persona",
      models: { [request.model]: { ...usage, webSearchRequests: 0 } },
      usd: estimate.usd,
    };
    const sessionId = ctx.sessionId();
    if (sessionId !== undefined) call.sessionId = sessionId;
    if (request.purpose !== "rulebookMerge") call.purpose = request.purpose;
    if (estimate.approx !== undefined) call.approx = estimate.approx;
    try {
      ctx.record(call);
    } catch {
      // 기록 실패가 모델 호출 결과를 바꾸지 않게 한다.
    }
  };

  return {
    async structured(request) {
      try {
        const result = await inner.structured(request);
        emit(request, result.usage, estimateCost(request.model, result.usage));
        return result;
      } catch (error) {
        if (error instanceof ModelCallError) {
          emit(request, error.usage ?? { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 }, { usd: error.costUsd });
        } else {
          emit(request, noResponseUsage(request), noResponseEstimate(request));
        }
        throw error;
      }
    },
  };
}
