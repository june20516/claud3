import type { TokenUsage } from "../events.js";

/** 인격이 부르는 구조화 호출의 목적. 비용 기록에서 갈래를 나눈다 */
export type PersonaPurpose =
  | "toneJudge"
  | "reactionJudge"
  | "memoryRecord"
  | "stageProposal"
  | "growthDraft"
  | "conditionSheet"
  | "personaGenerate";

export interface StructuredRequest {
  model: string;
  system?: string;
  prompt: string;
  schema: Record<string, unknown>;
  maxTokens: number;
  signal?: AbortSignal;
}

export interface StructuredResult {
  value: unknown;
  usage: TokenUsage;
  costUsd: number;
}

/** 짧은 구조화 호출(대상 판단, 기억 기록 등)을 위한 모델 호출 인터페이스 */
export interface ModelClient {
  structured(request: StructuredRequest): Promise<StructuredResult>;
}

/** 모델 호출이 결과를 못 냈을 때. 실패한 호출도 비용이 들므로 함께 담는다. */
export class ModelCallError extends Error {
  constructor(
    /** API의 `stop_reason`(`refusal`, `max_tokens`), `invalid_json`, `no_text` */
    readonly reason: string,
    readonly costUsd: number,
  ) {
    super(`모델 호출 실패: ${reason}`);
    this.name = "ModelCallError";
  }
}
