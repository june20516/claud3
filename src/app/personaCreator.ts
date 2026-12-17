// 인격 만들기 흐름(createPersona)에 넘길 의존성 묶음. 대화(conversation.ts)와 대화 없는 GUI 창이 함께 쓴다.
import type { ModelClient } from "../harness/model/client.js";
import type { Runner } from "../harness/runner.js";
import { createPersona, type PersonaCreateIo } from "../persona/create.js";

export interface PersonaCreatorDeps {
  /** 조사 단계 실행기 */
  runner: Runner;
  modelClient: ModelClient;
  onCost: (usd: number) => void;
  personasDir: string;
}

/** 이름을 받아 인격 만들기 흐름을 끝까지 돌리는 함수 */
export function personaCreator(deps: PersonaCreatorDeps): (name: string, io: PersonaCreateIo) => Promise<void> {
  return (name, io) =>
    createPersona(name, io, {
      runner: deps.runner,
      modelClient: deps.modelClient,
      onCost: deps.onCost,
      clock: () => new Date(),
      dir: deps.personasDir,
    });
}
