// 대화 호스트: 창 하나의 대화(openConversation)와 화면(IPC 메시지)을 잇는다. Electron을 모른다.
// 화면으로는 post로 메시지를 보내고, 화면의 호출은 메서드로 받는다(IPC 핸들러는 창 쪽이 건다).
import type { Conversation, openConversation } from "../../app/conversation.js";
import type { AppServices } from "../../app/services.js";
import { parseInput, runCommand, startSession } from "../../commands.js";
import type { HarnessEvent, PermissionMode } from "../../harness/events.js";
import type {
  PermissionDecision,
  PermissionPrompter,
  UserQuestionAnswers,
  UserQuestionPrompter,
} from "../../harness/prompts.js";
import type { ModelOption } from "../../harness/runner.js";
import { createActionLineTracker } from "../../persona/actions.js";
import { personaColor, personaDisplay, type PersonaDisplay } from "../../persona/display.js";
import { faceFor } from "../../persona/face.js";
import { readMood } from "../../persona/mood.js";
import { addUsage } from "../../usageStore.js";
import { resolvePermissionMode } from "../../userConfig.js";
import type { WorkspaceInfo } from "../../workspaceInfo.js";
import type {
  MainToRenderer,
  PermissionCardRequest,
  QuestionCardRequest,
  QuestionSource,
  ScreenPhase,
  WindowState,
} from "../shared/ipc.js";

export interface ConversationHostDeps {
  windowId: number;
  cwd: string;
  persona: string;
  services: AppServices;
  post(message: MainToRenderer): void;
  /** 테스트 주입 */
  open: typeof openConversation;
  readWorkspace(): Promise<WorkspaceInfo>;
  showThinking(): boolean;
  /** 세션을 바꾸는 명령·시트 동작은 창 쪽이 처리한다 */
  actions: {
    newConversation(persona: string, inNewWindow: boolean): Promise<void>;
    openSession(id: string, inNewWindow: boolean): Promise<void>;
    openSessionSheet(): void;
  };
}

export interface ConversationHost {
  /** 열기 → 시작 질문(phase "startup") → 세션 미리 연결 → phase "empty"|"chat" */
  start(resume?: string): Promise<void>;
  /** 화면이 다시 구독했다: 상태·인격·설정·기다리던 요청을 다시 보내고, 기록이 있으면 history를 다시 보낸다 */
  ready(): void;
  send(text: string, files: string[]): void;
  runCommand(line: string): Promise<void>;
  answerPermission(id: number, decision: PermissionDecision): void;
  answerQuestion(id: number, answers: UserQuestionAnswers | undefined): void;
  /** 같은 인격으로 새 대화(resume 없음)나 그 세션을 연다. 옮겼으면 true */
  replaceSession(resume?: string): Promise<boolean>;
  /** 턴을 멈춘다. 실패는 세션이 error 이벤트로 알린다 */
  interrupt(): Promise<void>;
  /** `/compact [지시]` 명령과 같다(턴 중 문구·실패 문구를 그대로 쓴다) */
  compact(instruction?: string): Promise<void>;
  /** 실패는 warn 알림 */
  setMode(mode: PermissionMode): Promise<void>;
  setModel(model: string): Promise<void>;
  /** 대화를 열기 전이면 빈 목록 */
  listModels(): Promise<ModelOption[]>;
  /** 남은 권한 요청은 "deny", 질문은 undefined로 끝내고 대화를 닫는다 */
  close(): Promise<void>;
  readonly sessionId: string | undefined;
  /** 지금 세션에 기록 파일이 있는지(창 관리자에 세션을 등록할지 판단) */
  readonly hasRecord: boolean;
  readonly persona: string;
  readonly busy: boolean;
}

export const CONNECT_FAILED_MESSAGE = "연결하지 못했어요. 첫 메시지를 보낼 때 다시 연결합니다";
export const RECONNECT_FAILED_MESSAGE = "연결하지 못했어요. 메시지를 보내지 않았습니다";
export const USAGE_RECORD_FAILED_MESSAGE = "사용량을 기록하지 못했습니다";
export const HISTORY_RELOAD_FAILED_MESSAGE = "이전 대화를 다시 읽지 못했어요";

interface PendingRequest<Card, Answer> {
  card: Card;
  settle(answer: Answer): void;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createConversationHost(deps: ConversationHostDeps): ConversationHost {
  const { services, cwd, post } = deps;
  const initialMode: PermissionMode = resolvePermissionMode(undefined, services.userConfig);
  // 창을 닫으면 시작 질문·명령의 중단 신호가 abort된다.
  const closing = new AbortController();
  const permissions = new Map<number, PendingRequest<PermissionCardRequest, PermissionDecision>>();
  const questions = new Map<number, PendingRequest<QuestionCardRequest, UserQuestionAnswers | undefined>>();
  let tracker = createActionLineTracker();

  let nextRequestId = 0;
  let conversation: Conversation | undefined;
  let phase: ScreenPhase = "loading";
  let errorMessage: string | undefined;
  let workspace: WorkspaceInfo | undefined;
  let totalCostUsd = 0;
  let latestAction: string | undefined;
  let lastModel: string | undefined;
  /** 시작 질문이 끝났는지. 그 전의 입력은 받지 않는다(화면도 입력창을 막는다) */
  let startupDone = false;
  /** 미리 연결이 실패했는지. 이때만 첫 send가 다시 연결한다 */
  let connectFailed = false;
  /** 입력을 보낸 적이 있는지. 미리 연결 중 보낸 입력이 있으면 시작 뒤 phase를 chat으로 둔다 */
  let sentInput = false;
  /** 지금 세션을 연 resume id. 미리 연결이 실패한 뒤 다시 연결할 때도 같은 세션으로 연다 */
  let resumeTarget: string | undefined;
  let reconnecting: Promise<void> | undefined;
  let unsubscribePersona: (() => void) | undefined;
  let closed = false;

  /** 요청에 창 안 id를 붙여 보내고 답을 기다린다. signal이 abort되면 취소를 알리고 fallback으로 끝낸다 */
  function waitForAnswer<Card, Answer>(
    pending: Map<number, PendingRequest<Card, Answer>>,
    card: Card,
    signal: AbortSignal | undefined,
    fallback: Answer,
    send: (id: number, card: Card) => void,
  ): Promise<Answer> {
    if (closed || signal?.aborted === true) return Promise.resolve(fallback);
    const id = ++nextRequestId;
    return new Promise((resolve) => {
      const onAbort = (): void => {
        if (!pending.has(id)) return;
        pending.delete(id);
        post({ channel: "request:cancel", id });
        resolve(fallback);
      };
      pending.set(id, {
        card,
        settle: (answer) => {
          signal?.removeEventListener("abort", onAbort);
          pending.delete(id);
          resolve(answer);
        },
      });
      signal?.addEventListener("abort", onAbort, { once: true });
      send(id, card);
    });
  }

  const postPermission = (id: number, request: PermissionCardRequest): void =>
    post({ channel: "permission:request", id, request });
  const postQuestion = (id: number, request: QuestionCardRequest): void =>
    post({ channel: "question:request", id, request });

  // signal은 IPC로 복제할 수 없으므로 카드에서 뺀다.
  const prompter: PermissionPrompter = ({ signal, ...card }) =>
    waitForAnswer(permissions, card, signal, "deny", postPermission);

  const askerFor =
    (source: QuestionSource): UserQuestionPrompter =>
    ({ signal, ...rest }) =>
      waitForAnswer(questions, { ...rest, source }, signal, undefined, postQuestion);

  const print = (text: string): void => post({ channel: "command:print", text });
  const warn = (text: string): void => post({ channel: "notice", text, level: "warn" });

  function display(): PersonaDisplay {
    const persona = conversation?.persona;
    if (persona !== undefined) return personaDisplay(persona.snapshot(), latestAction);
    // 대화를 열기 전·열지 못했을 때는 이름만으로 보인다.
    const fallback: PersonaDisplay = {
      name: deps.persona,
      displayName: deps.persona,
      summary: "",
      color: personaColor(deps.persona),
      face: faceFor(readMood(0, 0)),
    };
    if (latestAction !== undefined) fallback.latestAction = latestAction;
    return fallback;
  }

  function windowState(): WindowState {
    const session = conversation?.session;
    const state: WindowState = {
      windowId: deps.windowId,
      cwd,
      cwdLabel: workspace?.directory ?? cwd,
      persona: display(),
      mode: session?.currentPermissionMode ?? initialMode,
      sessionCostUsd: session?.totalCostUsd ?? 0,
      totalCostUsd,
      phase,
      migrating: services.migration.inProgress(),
      busy: session?.isBusy ?? false,
    };
    if (workspace?.branch !== undefined) state.branch = workspace.branch;
    const model = session?.currentModel;
    if (model !== undefined) state.model = model;
    if (errorMessage !== undefined) state.errorMessage = errorMessage;
    return state;
  }

  const postState = (): void => {
    lastModel = conversation?.session.currentModel;
    post({ channel: "window:state", state: windowState() });
  };
  const postPersona = (): void => post({ channel: "persona:display", display: display() });

  function setPhase(next: ScreenPhase): void {
    phase = next;
    postState();
  }

  async function refreshWorkspace(): Promise<void> {
    try {
      workspace = await deps.readWorkspace();
    } catch {
      // 상태 줄 정보일 뿐이라 읽지 못하면 이전 값을 둔다.
    }
  }

  function noteAction(action: string | undefined): void {
    if (action === undefined || action === latestAction) return;
    latestAction = action;
    postPersona();
  }

  /** 턴 비용을 누적 사용량에 더하고 브랜치를 다시 읽은 뒤 상태를 보낸다 */
  async function afterTurn(costUsd: number): Promise<void> {
    try {
      // 기록 응답 순서가 바뀌어도 누적 비용이 옛 값으로 되돌아가지 않게 더 클 때만 바꾼다.
      totalCostUsd = Math.max(totalCostUsd, (await addUsage(costUsd, services.configDir)).spentUsd);
    } catch (error) {
      warn(`${USAGE_RECORD_FAILED_MESSAGE}: ${errorText(error)}`);
    }
    await refreshWorkspace();
    if (!closed) postState();
  }

  function handleEvent(event: HarnessEvent): void {
    if (closed) return;
    post({ channel: "session:event", event });
    switch (event.type) {
      case "text_delta":
        // 서브에이전트 글은 인격의 말이 아니다.
        if (event.agentId === undefined) noteAction(tracker.push(event.text));
        break;
      case "turn_result":
        noteAction(tracker.end());
        postState();
        void afterTurn(event.costUsd);
        return;
      case "permission_mode":
        postState();
        return;
      default:
        break;
    }
    // 실행기가 보고한 모델(model_reported)은 이벤트로 오지 않으므로 바뀌었으면 상태를 보낸다.
    if (conversation?.session.currentModel !== lastModel) postState();
  }

  /** 미리 연결. 실패하면 알리고 첫 send에서 다시 연결한다 */
  async function connect(resume?: string): Promise<void> {
    const session = conversation?.session;
    // 시작 질문 중 창이 닫혔으면 연결하지 않는다.
    if (session === undefined || closed) return;
    try {
      await session.start(resume);
    } catch (error) {
      connectFailed = true;
      warn(`${CONNECT_FAILED_MESSAGE}: ${errorText(error)}`);
    }
  }

  function deliver(message: string): void {
    const session = conversation?.session;
    if (session === undefined || closed) return;
    session.send(message);
    sentInput = true;
    if (phase !== "chat") setPhase("chat");
    else postState();
  }

  async function reconnectThenDeliver(message: string): Promise<void> {
    const session = conversation?.session;
    if (session === undefined) return;
    reconnecting ??= session.start(resumeTarget).then(
      () => {
        connectFailed = false;
      },
      (error: unknown) => warn(`${RECONNECT_FAILED_MESSAGE}: ${errorText(error)}`),
    ).finally(() => {
      reconnecting = undefined;
    });
    await reconnecting;
    if (!connectFailed) deliver(message);
  }

  /** 첨부 경로는 메시지 끝에 줄마다 붙인다. 미리 연결이 실패했으면 다시 연결한 뒤 보낸다 */
  function send(text: string, files: string[]): void {
    if (conversation === undefined || closed || !startupDone) return;
    if (text.trim() === "" && files.length === 0) return;
    const message = files.length === 0 ? text : `${text}\n\n${files.join("\n")}`;
    // 미리 연결 중이면 바로 보낸다(세션이 연결 전 입력을 보관한다). 다시 start를 부르면 resume 연결을 덮는다.
    if (connectFailed) void reconnectThenDeliver(message);
    else deliver(message);
  }

  async function resendHistory(): Promise<void> {
    const session = conversation?.session;
    if (session === undefined || !session.hasRecord) return;
    try {
      const record = await services.records.open(session.sessionId, cwd);
      if (record !== undefined && !closed) post({ channel: "session:event", event: { type: "history", entries: record.entries } });
    } catch (error) {
      warn(`${HISTORY_RELOAD_FAILED_MESSAGE}: ${errorText(error)}`);
    }
  }

  async function runHostCommand(line: string): Promise<void> {
    const parsed = parseInput(line);
    if (parsed.kind === "prompt") {
      send(parsed.text, []);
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
    if (conversation === undefined || closed) return;
    await runCommand(parsed, {
      ...conversation.commandContext,
      print,
      askQuestions: askerFor("command"),
      commandSignal: closing.signal,
    });
    if (!closed) postState();
  }

  return {
    get sessionId() {
      return conversation?.session.sessionId;
    },
    get hasRecord() {
      return conversation?.session.hasRecord ?? false;
    },
    get persona() {
      return deps.persona;
    },
    get busy() {
      return conversation?.session.isBusy ?? false;
    },

    async start(resume) {
      resumeTarget = resume;
      postState();
      const result = await deps.open(services, {
        cwd,
        persona: deps.persona,
        prompter,
        asker: askerFor("ask_user"),
        initialMode,
        interactive: true,
      });
      if (!result.ok) {
        errorMessage = result.message;
        setPhase("error");
        return;
      }
      if (closed) {
        await result.conversation.close();
        return;
      }
      conversation = result.conversation;
      const opened = conversation;
      // openConversation은 성장 질문 창을 묶지 않는다. 성장 도구도 같은 질문 카드를 쓴다.
      opened.bindGrowthAsker(askerFor("ask_user"));
      opened.session.onEvent(handleEvent);
      unsubscribePersona = opened.persona?.subscribe(() => postPersona());
      // 옮기기가 끝나면 상태 줄의 "옮기는 중"을 지운다.
      void services.migration.done.then(() => {
        if (!closed) postState();
      });
      try {
        totalCostUsd = (await opened.commandContext.readUsage()).spentUsd;
      } catch {
        // 누적 비용은 첫 턴 뒤에 다시 읽는다.
      }
      await refreshWorkspace();
      if (closed) return;
      postPersona();
      setPhase("startup");
      await startSession({ start: connect }, resume, {
        migration: services.migration,
        print,
        beforeStart: async () => {
          try {
            await opened.beforeStart({ ask: askerFor("startup"), print, signal: closing.signal });
          } finally {
            startupDone = true;
          }
        },
      });
      if (closed) return;
      setPhase(opened.session.hasRecord || sentInput ? "chat" : "empty");
    },

    ready() {
      postState();
      postPersona();
      post({ channel: "settings:changed", settings: { showThinking: deps.showThinking() } });
      // 기다리던 요청을 id 순서대로 다시 보낸다.
      const resend: [number, () => void][] = [
        ...[...permissions].map(([id, { card }]): [number, () => void] => [id, () => postPermission(id, card)]),
        ...[...questions].map(([id, { card }]): [number, () => void] => [id, () => postQuestion(id, card)]),
      ];
      for (const [, send] of resend.sort(([a], [b]) => a - b)) send();
      void resendHistory();
    },

    send,

    runCommand: runHostCommand,

    async interrupt() {
      await conversation?.session.interrupt();
    },

    async compact(instruction) {
      await runHostCommand(instruction === undefined || instruction === "" ? "/compact" : `/compact ${instruction}`);
    },

    async setMode(mode) {
      const session = conversation?.session;
      if (session === undefined || closed) return;
      try {
        await session.setPermissionMode(mode);
      } catch (error) {
        warn(errorText(error));
      }
    },

    async setModel(model) {
      const session = conversation?.session;
      if (session === undefined || closed) return;
      try {
        await session.setModel(model);
      } catch (error) {
        warn(errorText(error));
        return;
      }
      postState();
    },

    async listModels() {
      const session = conversation?.session;
      if (session === undefined || closed) return [];
      return session.listModels();
    },

    answerPermission(id, decision) {
      permissions.get(id)?.settle(decision);
    },

    answerQuestion(id, answers) {
      questions.get(id)?.settle(answers);
    },

    async replaceSession(resume) {
      const session = conversation?.session;
      if (session === undefined || closed) return false;
      // 옮기는 중인 기록을 열지 않게 옮기기가 끝난 뒤 연다.
      if (resume !== undefined) await services.migration.done;
      let replaced: boolean;
      try {
        replaced = await session.replace(resume);
      } catch (error) {
        warn(errorText(error));
        return false;
      }
      if (replaced) {
        resumeTarget = resume;
        connectFailed = false;
        sentInput = false;
        // 새 대화의 행동 줄은 처음부터 읽는다.
        tracker = createActionLineTracker();
        latestAction = undefined;
        postPersona();
        setPhase(session.hasRecord ? "chat" : "empty");
      }
      return replaced;
    },

    async close() {
      if (closed) return;
      closed = true;
      closing.abort();
      unsubscribePersona?.();
      for (const { settle } of [...permissions.values()]) settle("deny");
      for (const { settle } of [...questions.values()]) settle(undefined);
      await conversation?.close();
    },
  };
}
