// 호스트의 명령 처리: 화면 입력줄의 슬래시 명령을 돌린다. 세션을 바꾸는 명령은 창 쪽에 넘긴다. Electron을 모른다.
import type { Conversation } from "../../app/conversation.js";
import type { AppServices } from "../../app/services.js";
import { BUSY_MESSAGE, parseInput, runCommand } from "../../commands.js";
import type { ConversationHostDeps } from "./conversationHostTypes.js";
import { runPersonaCreate, standalonePersonaCreator, type PersonaCreator } from "./personaCreate.js";
import type { RequestBridge } from "./requestBridge.js";

export interface HostCommandDeps {
  persona: string;
  services: AppServices;
  actions: ConversationHostDeps["actions"];
  /** 테스트 주입. 대화가 없을 때 `/persona-create`가 쓰는 생성 흐름 */
  createPersona: PersonaCreator | undefined;
  conversation(): Conversation | undefined;
  isClosed(): boolean;
  /** 명령이 아닌 입력은 그대로 보낸다 */
  sendPrompt(text: string): void;
  print(text: string): void;
  askerFor: RequestBridge["askerFor"];
  /** 창을 닫으면 abort된다 */
  signal: AbortSignal;
  postState(): void;
}

/** 입력줄 하나를 돌리는 함수를 만든다 */
export function createHostCommands(deps: HostCommandDeps): (line: string) => Promise<void> {
  /**
   * 대화가 열렸든 못 열렸든(오류 화면) 같은 처리로 인격을 만든다. 이름이 없으면 질문으로 묻고,
   * 흐름이 다 끝난 뒤에 끝난다(화면이 그 뒤 인격 목록을 다시 읽는다)
   */
  async function createPersonaCommand(argument: string): Promise<void> {
    const conversation = deps.conversation();
    if (conversation?.session.isBusy === true) {
      deps.print(BUSY_MESSAGE);
      return;
    }
    const create =
      conversation?.commandContext.createPersona ?? deps.createPersona ?? standalonePersonaCreator(deps.services);
    try {
      await runPersonaCreate(argument, { ask: deps.askerFor("command"), print: deps.print, signal: deps.signal }, create);
    } finally {
      // 흐름이 던져도 상태를 다시 보낸다
      if (!deps.isClosed()) deps.postState();
    }
  }

  return async function runHostCommand(line: string): Promise<void> {
    const parsed = parseInput(line);
    if (parsed.kind === "prompt") {
      deps.sendPrompt(parsed.text);
      return;
    }
    // 세션을 바꾸는 명령은 창 쪽이 처리한다(인격 잠금·다른 창에 열린 세션).
    if (parsed.name === "clear") {
      await deps.actions.newConversation(deps.persona, false);
      return;
    }
    if (parsed.name === "resume") {
      if (parsed.argument === "") deps.actions.openSessionSheet();
      else await deps.actions.openSession(parsed.argument, false);
      return;
    }
    if (deps.isClosed()) return;
    if (parsed.name === "persona-create") {
      await createPersonaCommand(parsed.argument);
      return;
    }
    const conversation = deps.conversation();
    if (conversation === undefined) return;
    await runCommand(parsed, {
      ...conversation.commandContext,
      print: deps.print,
      askQuestions: deps.askerFor("command"),
      commandSignal: deps.signal,
    });
    if (!deps.isClosed()) deps.postState();
  };
}
