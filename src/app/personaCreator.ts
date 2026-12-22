// 인격 만들기 흐름(createPersona)에 넘길 의존성 묶음. 대화(conversation.ts)와 대화 없는 GUI 창이 함께 쓴다.
import type { ModelClient } from "../harness/model/client.js";
import type { UsageByModel } from "../harness/events.js";
import type { PriceTable } from "../harness/pricing.js";
import type { Runner } from "../harness/runner.js";
import { createPersona, type PersonaCreateIo } from "../persona/create.js";
import type { UsageCall } from "../usageLog.js";

export interface PersonaCreatorDeps {
  /** 조사 단계 실행기 */
  runner: Runner;
  modelClient: ModelClient;
  /** 조사 세션 사용량 기록(모델 호출은 `modelClient`가 기록한다) */
  recordResearch: (models: UsageByModel, usd: number) => void;
  personasDir: string;
  /** 조사 비용 추정 가격표. 없으면 기본 가격표 */
  priceTable?: () => PriceTable;
}

/**
 * 조사 보고 한 건을 기록 줄로 만든다. 모델이 하나면 그 모델의 금액이 전체 금액이다.
 * 여럿이면 모델별 금액을 모르므로 `modelUsd`를 넣지 않는다(같은 전체 금액이 모델마다 잡히지 않게, 읽는 쪽이 가격표로 어림)
 */
export function researchUsageCall(models: UsageByModel, usd: number): UsageCall {
  const call: UsageCall = { at: new Date().toISOString(), kind: "personaResearch", models, usd };
  const names = Object.keys(models);
  if (names.length === 1) call.modelUsd = { [names[0]]: usd };
  return call;
}

/** 이름을 받아 인격 만들기 흐름을 끝까지 돌리는 함수 */
export function personaCreator(deps: PersonaCreatorDeps): (name: string, io: PersonaCreateIo) => Promise<void> {
  return (name, io) =>
    createPersona(name, io, {
      runner: deps.runner,
      modelClient: deps.modelClient,
      onResearchCost: deps.recordResearch,
      clock: () => new Date(),
      dir: deps.personasDir,
      ...(deps.priceTable === undefined ? {} : { priceTable: deps.priceTable }),
    });
}
