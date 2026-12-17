// `/persona-create`를 대화 없이도 돌리는 main 처리(D12). Electron을 모른다.
// 대화 호스트(대화가 열렸든 못 열렸든)와 시작 창이 같은 처리를 쓴다. 흐름이 다 끝난 뒤에 resolve한다
// (화면은 끝난 뒤 인격 목록을 다시 읽어 새 인격을 찾는다).
import { join } from "node:path";
import { personaCreator } from "../../app/personaCreator.js";
import type { AppServices } from "../../app/services.js";
import { parseInput } from "../../commands.js";
import type { UserQuestionAnswers } from "../../harness/prompts.js";
import type { PersonaCreateIo } from "../../persona/create.js";
import type { MainToRenderer } from "../shared/ipc.js";
import { createRequestBridge } from "./requestBridge.js";

/** 이름을 받아 인격 만들기 흐름을 끝까지 돌린다 */
export type PersonaCreator = (name: string, io: PersonaCreateIo) => Promise<void>;

export const PERSONA_NAME_HEADER = "이름";
export const PERSONA_NAME_QUESTION = "새 인격의 이름을 정해 주세요 (소문자·숫자·_·- 1~32자)";
/** `src/persona/create.ts`의 취소 문구와 같다 */
export const PERSONA_CREATE_CANCELLED = "인격 만들기를 취소했습니다";
export const START_NOT_READY_MESSAGE = "아직 시작하는 중이에요. 잠시 뒤 다시 해 주세요";

/** 이름이 없으면(화면 버튼은 이름 없이 부른다) 질문 카드로 먼저 묻고 만든다 */
export async function runPersonaCreate(argument: string, io: PersonaCreateIo, create: PersonaCreator): Promise<void> {
  let name = argument.trim();
  if (name === "") {
    const answers = await io.ask({
      questions: [{ question: PERSONA_NAME_QUESTION, header: PERSONA_NAME_HEADER, options: [], multiSelect: false }],
      signal: io.signal,
    });
    name = answers?.[PERSONA_NAME_QUESTION]?.trim() ?? "";
    if (name === "") {
      io.print(PERSONA_CREATE_CANCELLED);
      return;
    }
  }
  await create(name, io);
}

/** 대화 없이 공용 기능만으로 만드는 인격 만들기(조사 실행기·ModelClient는 공용 기능의 것) */
export function standalonePersonaCreator(services: AppServices, warn: (message: string) => void): PersonaCreator {
  // 조사 실행기는 만들 때마다 새로 연다(대화가 없으니 묶어 둘 대화가 없다)
  return (name, io) =>
    personaCreator({
      runner: services.researchRunner(),
      modelClient: services.modelClientFor(() => undefined),
      recordResearch: (models, usd) =>
        services.recordCall({ at: new Date().toISOString(), kind: "personaResearch", models, usd }),
      personasDir: join(services.configDir, "personas"),
    })(name, io);
}

export interface StartCommandsDeps {
  post(message: MainToRenderer): void;
  /** 아직 시작 중이면 undefined */
  services(): AppServices | undefined;
  /** 흐름이 끝난 뒤(만들었든 취소했든) 부른다. 시작 창 화면(인격 유무)을 다시 정한다 */
  onCreated(): Promise<void>;
  /** 테스트 주입. 없으면 standalonePersonaCreator */
  createPersona?: PersonaCreator;
}

export interface StartCommands {
  /** `/persona-create [이름]`만 돌린다. 진행 중이면 그 흐름이 끝날 때 함께 끝난다 */
  runCommand(line: string): Promise<void>;
  answerQuestion(id: number, answers: UserQuestionAnswers | undefined): void;
  /** 화면이 다시 구독했다: 기다리던 질문을 다시 보낸다 */
  ready(): void;
  /** 창을 닫음: 흐름을 멈추고 남은 질문을 끝낸다 */
  close(): void;
}

/** 대화 호스트가 없는 시작 창의 명령 처리 */
export function createStartCommands(deps: StartCommandsDeps): StartCommands {
  const bridge = createRequestBridge(deps.post);
  const closing = new AbortController();
  let running: Promise<void> | undefined;

  const print = (text: string): void => deps.post({ channel: "command:print", text });
  const warn = (text: string): void => deps.post({ channel: "notice", text, level: "warn" });

  async function run(argument: string, services: AppServices): Promise<void> {
    const create = deps.createPersona ?? standalonePersonaCreator(services, warn);
    try {
      await runPersonaCreate(argument, { ask: bridge.askerFor("command"), print, signal: closing.signal }, create);
    } catch (error) {
      warn(error instanceof Error ? error.message : String(error));
    }
    if (!closing.signal.aborted) await deps.onCreated();
  }

  return {
    runCommand(line) {
      const parsed = parseInput(line);
      if (parsed.kind !== "command" || parsed.name !== "persona-create") return Promise.resolve();
      if (running !== undefined) return running;
      const services = deps.services();
      if (services === undefined) {
        deps.post({ channel: "notice", text: START_NOT_READY_MESSAGE, level: "info" });
        return Promise.resolve();
      }
      running = run(parsed.argument, services).finally(() => {
        running = undefined;
      });
      return running;
    },
    answerQuestion: (id, answers) => bridge.answerQuestion(id, answers),
    ready: () => bridge.resend(),
    close() {
      closing.abort();
      bridge.close();
    },
  };
}
