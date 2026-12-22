// 대화 호스트: 창 하나의 대화(openConversation)와 화면(IPC 메시지)을 잇는다. Electron을 모른다.
// 화면으로는 post로 메시지를 보내고, 화면의 호출은 메서드로 받는다(IPC 핸들러는 창 쪽이 건다).
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type { Conversation, openConversation } from "../../app/conversation.js";
import { BUSY_MESSAGE, startSession } from "../../commands.js";
import type { HarnessEvent, PermissionMode } from "../../harness/events.js";
import type { PermissionDecision, UserQuestionAnswers } from "../../harness/prompts.js";
import type { InputImage } from "../../harness/runner.js";
import { NOT_CONNECTED_MESSAGE, type HarnessSession } from "../../harness/session.js";
import { createActionLineTracker } from "../../persona/actions.js";
import { personaColor, personaDisplay, type PersonaDisplay } from "../../persona/display.js";
import { faceFor } from "../../persona/face.js";
import { readMood } from "../../persona/mood.js";
import { resolvePermissionMode } from "../../userConfig.js";
import type { WorkspaceInfo } from "../../workspaceInfo.js";
import type { MainToRenderer, ScreenPhase, WindowState } from "../shared/ipc.js";
import { effectiveShortcuts } from "../shared/shortcuts.js";
import type { ConversationHost, ConversationHostDeps } from "./conversationHostTypes.js";
import { createCostSummaryRelay } from "./costSummaryRelay.js";
import { createHiddenTurns } from "./hiddenTurn.js";
import { createHostCommands } from "./hostCommands.js";
import { createRequestBridge } from "./requestBridge.js";
import { createResentInputs } from "./resentInputs.js";
import { createSessionConnection } from "./sessionConnection.js";

export type { ConversationHost, ConversationHostDeps, InjectedTurnOptions, NewConversationOptions } from "./conversationHostTypes.js";
export { COST_SUMMARY_DELAY_MS, COST_SUMMARY_FAILED_MESSAGE } from "./costSummaryRelay.js";
export { CONNECT_FAILED_MESSAGE, RECONNECT_FAILED_MESSAGE } from "./sessionConnection.js";

export const HISTORY_RELOAD_FAILED_MESSAGE = "이전 대화를 다시 읽지 못했어요";
export const UNKNOWN_ATTACHMENT_MESSAGE = "알 수 없는 첨부를 뺐어요";
/** 대기 중인 관계 단계 제안이 있으면 시작 뒤 돌리는 명령(터미널 시작 명령과 같다) */
const RELATIONSHIP_REVIEW_COMMAND = "/relationship review";

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createConversationHost(deps: ConversationHostDeps): ConversationHost {
  const { services, cwd, post } = deps;
  const initialMode: PermissionMode = resolvePermissionMode(undefined, services.userConfig());
  // 창을 닫으면 시작 질문·명령의 중단 신호가 abort된다.
  const closing = new AbortController();
  const requests = createRequestBridge(post, () => deps.nextRequestId());
  let tracker = createActionLineTracker();

  let conversation: Conversation | undefined;
  let phase: ScreenPhase = "loading";
  let errorMessage: string | undefined;
  let workspace: WorkspaceInfo | undefined;
  let projectRoot: string | undefined;
  let latestAction: string | undefined;
  let lastModel: string | undefined;
  /** 시작 질문이 끝났는지. 그 전의 입력은 받지 않는다(화면도 입력창을 막는다) */
  let startupDone = false;
  /** 입력을 보낸 적이 있는지. 미리 연결 중 보낸 입력이 있으면 시작 뒤 phase를 chat으로 둔다 */
  let sentInput = false;
  const hiddenTurns = createHiddenTurns();
  let unsubscribePersona: (() => void) | undefined;
  let closed = false;
  /** 교체가 진행되는 동안 사용자가 보낸 말. 교체가 끝나 reset을 보낼 때 새 대화에 남도록 함께 싣는다 */
  const resentInputs = createResentInputs();

  const prompter = requests.prompter;
  const askerFor = requests.askerFor;

  // 닫힌 호스트의 늦은 알림이 같은 창의 새 호스트 화면에 섞이지 않게 한다
  const postOpen = (message: MainToRenderer): void => {
    if (!closed) post(message);
  };
  const print = (text: string): void => postOpen({ channel: "command:print", text });
  const warn = (text: string): void => postOpen({ channel: "notice", text, level: "warn" });
  const connection = createSessionConnection({ session: () => conversation?.session, isClosed: () => closed, warn });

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
      ...(projectRoot === undefined ? {} : { projectRoot }),
      persona: display(),
      mode: session?.currentPermissionMode ?? initialMode,
      phase,
      migrating: services.migration.inProgress(),
      busy: session?.isBusy ?? false,
      hasRecord: session?.hasRecord ?? false,
    };
    if (workspace?.branch !== undefined) state.branch = workspace.branch;
    const model = session?.currentModel;
    if (model !== undefined) state.model = model;
    if (errorMessage !== undefined) state.errorMessage = errorMessage;
    return state;
  }

  const postState = (): void => {
    lastModel = conversation?.session.currentModel;
    postOpen({ channel: "window:state", state: windowState() });
  };
  const postPersona = (): void => postOpen({ channel: "persona:display", display: display() });

  function setPhase(next: ScreenPhase): void {
    phase = next;
    postState();
  }

  /** 한 번만 읽는다. 읽지 못하면 비워 두고 화면이 cwd로 대체한다 */
  async function readProjectRoot(): Promise<void> {
    try {
      projectRoot = await deps.projectRoot();
    } catch {
      projectRoot = undefined;
    }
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

  const costSummary = createCostSummaryRelay({
    cost: deps.cost,
    sessionId: () => conversation?.session.sessionId,
    isClosed: () => closed,
    post: postOpen,
    warn,
  });
  const postCostSummary = costSummary.send;

  /** 앱 코어의 턴 기록이 끝난 뒤 비용 요약을 보내고, 브랜치를 다시 읽어 상태를 보낸다 */
  // 같은 턴의 기록 알림(1초 타이머)과 여기서 한 번 더 보낼 수 있다. 값이 같아 의도한 중복이다
  async function afterTurn(): Promise<void> {
    const opened = conversation;
    await Promise.all([
      opened?.usageAfterTurn().then(postCostSummary, () => undefined),
      refreshWorkspace(),
    ]);
    if (!closed) postState();
  }

  /** 새 파일을 만드는 Write면 그 tool_start보다 먼저 tool:created를 보낸다(동기 확인이라 순서가 지켜진다) */
  function noteCreated(event: HarnessEvent): void {
    if (event.type !== "tool_start" || event.name !== "Write") return;
    const filePath = event.input.file_path;
    if (typeof filePath !== "string" || filePath === "") return;
    if (!existsSync(resolve(cwd, filePath))) post({ channel: "tool:created", toolUseId: event.toolUseId });
  }

  /** 숨은 턴의 내용 이벤트가 아니면 화면으로 보낸다. 보냈으면 true */
  function forward(event: HarnessEvent): boolean {
    if (!hiddenTurns.shouldForward(event)) return false;
    noteCreated(event);
    post({ channel: "session:event", event });
    return true;
  }

  function handleEvent(event: HarnessEvent): void {
    if (closed) return;
    const shown = forward(event);
    switch (event.type) {
      case "text_delta":
        // 서브에이전트 글과 숨은 턴의 글은 화면에 보인 인격의 말이 아니다.
        if (event.agentId === undefined && shown) noteAction(tracker.push(event.text));
        break;
      case "turn_result":
        noteAction(tracker.end());
        postState();
        void afterTurn();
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

  function deliver(message: string, images: InputImage[]): void {
    const session = conversation?.session;
    if (session === undefined || closed) return;
    if (images.length === 0) session.send(message);
    else session.send(message, images);
    sentInput = true;
    if (phase !== "chat") setPhase("chat");
    else postState();
  }

  async function reconnectThenDeliver(message: string, images: InputImage[]): Promise<void> {
    if (await connection.ensureConnected()) deliver(message, images);
  }

  /** 아는 그림과 그 id만 돌려준다. 모르는 id가 있으면 한 번 경고한다 */
  function resolveImages(imageIds: string[]): { images: InputImage[]; knownIds: string[] } {
    const images: InputImage[] = [];
    const knownIds: string[] = [];
    for (const id of imageIds) {
      const image = deps.attachments.resolve(id);
      if (image === undefined) continue;
      images.push(image);
      knownIds.push(id);
    }
    if (knownIds.length < imageIds.length) warn(UNKNOWN_ATTACHMENT_MESSAGE);
    return { images, knownIds };
  }

  /** 첨부 파일 경로는 메시지 끝에 줄마다 붙이고 그림은 따로 싣는다. 미리 연결이 실패했으면 다시 연결한 뒤 보낸다 */
  function send(text: string, files: string[], imageIds: string[]): void {
    if (conversation === undefined || closed || !startupDone) return;
    const { images, knownIds } = resolveImages(imageIds);
    if (text.trim() === "" && files.length === 0 && images.length === 0) return;
    resentInputs.note(
      images.length === 0 ? { text } : { text, images: images.map((image) => image.path), imageIds: knownIds },
    );
    const message = files.length === 0 ? text : `${text}\n\n${files.join("\n")}`;
    // 미리 연결 중이면 바로 보낸다(세션이 연결 전 입력을 보관한다). 다시 start를 부르면 resume 연결을 덮는다.
    if (connection.failed) void reconnectThenDeliver(message, images);
    else deliver(message, images);
  }

  async function resendHistory(session: HarnessSession): Promise<void> {
    if (!session.hasRecord) return;
    try {
      const record = await services.records.open(session.sessionId, cwd);
      if (record !== undefined && !closed) post({ channel: "session:event", event: { type: "history", entries: record.entries } });
    } catch (error) {
      warn(`${HISTORY_RELOAD_FAILED_MESSAGE}: ${errorText(error)}`);
    }
  }

  /** history가 대화를 갈아 끼우므로 이어받은 글 카드는 그 뒤에 보낸다 */
  async function resendConversation(): Promise<void> {
    const session = conversation?.session;
    if (session === undefined) return;
    await resendHistory(session);
    const carryOver = session.currentCarryOver;
    if (carryOver !== undefined && !closed) post({ channel: "session:event", event: { type: "carry_over", carryOver } });
  }

  const runHostCommand = createHostCommands({
    persona: deps.persona,
    services,
    actions: deps.actions,
    createPersona: deps.createPersona,
    conversation: () => conversation,
    isClosed: () => closed,
    sendPrompt: (text) => send(text, [], []),
    print,
    askerFor,
    signal: closing.signal,
    postState,
  });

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
    get displayName() {
      return conversation?.persona?.snapshot().profile.displayName;
    },
    get busy() {
      return conversation?.session.isBusy ?? false;
    },
    get openFailed() {
      return phase === "error";
    },

    async start(resume, options) {
      connection.remember(resume, options);
      // 같은 창에서 인격을 바꿨으면 화면에 옛 대화가 남아 있다. 빈 대화로 시작한다(resume이면 history가 뒤따른다)
      post({ channel: "conversation:reset" });
      postState();
      let result: Awaited<ReturnType<typeof deps.open>>;
      try {
        result = await deps.open(services, {
          cwd,
          persona: deps.persona,
          prompter,
          asker: askerFor("ask_user"),
          initialMode,
          interactive: true,
          // GUI는 생각 요약을 받아 설정(showThinking)에 따라 혼잣말로 보인다
          thinkingSummary: true,
        });
      } catch (error) {
        // 던져도 열기 실패로 다룬다: 화면이 실패를 알고 인격 잠금도 풀린다
        result = { ok: false, message: errorText(error) };
      }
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
      await Promise.all([refreshWorkspace(), readProjectRoot()]);
      if (closed) return;
      postPersona();
      setPhase("startup");
      await startSession({ start: connection.connect }, resume, {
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
      // conversation:reset으로 화면이 비용 요약을 비웠다. 세션 id가 정해졌으니 그 세션 합계를 다시 보낸다
      void postCostSummary();
      // 이어받은 글 카드가 있으면 빈 화면이 아니다
      setPhase(opened.session.hasRecord || sentInput || options?.carryOver !== undefined ? "chat" : "empty");
      // 터미널 chooseStartupCommand와 같다: 답할 사람이 있고(GUI는 늘) 대기 제안이 있으면 검토를 띄운다.
      // 터미널의 시작 /resume 고르기에 해당하는 것은 GUI에 없다(resume id로 여는 것은 미루지 않는다).
      if (opened.pendingProposal) void runHostCommand(RELATIONSHIP_REVIEW_COMMAND).catch((error: unknown) => warn(errorText(error)));
    },

    ready() {
      postState();
      postPersona();
      // 언어와 저장된 단축키는 아직 잇지 않아 기본값을 보낸다
      post({
        channel: "settings:changed",
        settings: { showThinking: deps.showThinking(), language: "ko", shortcuts: effectiveShortcuts() },
      });
      post({ channel: "carry:state", state: deps.carryState() });
      // 기다리던 요청을 id 순서대로 다시 보낸다.
      requests.resend();
      void resendConversation();
      void postCostSummary();
    },

    send,

    async runInjectedTurn(text, { tag, blockTools, hidden }) {
      // 새 호스트의 미리 연결이 실패했으면 사람의 첫 입력처럼 다시 연결한 뒤 돌린다
      // (연결되어 있으면 기다리지 않는다: 숨은 턴 표시를 세션 호출과 같은 틱에 건다)
      if (connection.failed && !(await connection.ensureConnected())) throw new Error(NOT_CONNECTED_MESSAGE);
      const session = conversation?.session;
      if (session === undefined || closed) throw new Error(NOT_CONNECTED_MESSAGE);
      if (!hidden) return session.runInjectedTurn(text, { tag, blockTools });
      // 거절될 호출이 진행 중인 턴을 숨기지 않게 먼저 본다
      if (session.isBusy) throw new Error(BUSY_MESSAGE);
      return hiddenTurns.hide(() => session.runInjectedTurn(text, { tag, blockTools }));
    },

    async recordHandoffOut(entry) {
      await conversation?.session.recordHandoffOut(entry);
    },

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

    answerPermission(id: number, decision: PermissionDecision) {
      requests.answerPermission(id, decision);
    },

    answerQuestion(id: number, answers: UserQuestionAnswers | undefined) {
      requests.answerQuestion(id, answers);
    },

    async replaceSession(resume, options) {
      const session = conversation?.session;
      if (session === undefined || closed) return false;
      // 옮기는 중인 기록을 열지 않게 옮기기가 끝난 뒤 연다. 기다리는 동안은 옛 세션이 말을 받으므로 모으지 않는다.
      if (resume !== undefined) await services.migration.done;
      if (closed) return false;
      // 겹친 교체가 이미 모으는 말이 있으면 이어받는다(같은 배열 공유)
      const sent = resentInputs.begin();
      const carried = options?.carryOver !== undefined;
      // 새 세션의 carry_over 카드가 지워지지 않게 교체 전에 비운다. 턴 중이면 거절되므로 비우지 않는다
      if (carried && !session.isBusy) postOpen({ channel: "conversation:reset" });
      let replaced: boolean;
      try {
        replaced = await (options === undefined ? session.replace(resume) : session.replace(resume, options));
      } catch (error) {
        warn(errorText(error));
        return false;
      } finally {
        resentInputs.end();
      }
      if (replaced) {
        connection.replaced(resume, options);
        sentInput = sent.length > 0;
        // 새 대화의 행동 줄은 처음부터 읽는다.
        tracker = createActionLineTracker();
        latestAction = undefined;
        postPersona();
        // 빈 새 대화면 화면의 옛 대화를 비운다. 기록이 있는 세션은 history가 갈아 끼운다
        // carryOver면 이미 비웠고, 교체 중 보낸 말도 비운 뒤에 그려져 다시 보낼 것이 없다
        if (!carried) {
          if (!session.hasRecord) postOpen({ channel: "conversation:reset" });
          // 교체 중 보낸 말은 비우기·history가 끝난 뒤 새 대화에 다시 그린다
          if (sent.length > 0) postOpen({ channel: "conversation:resent", items: sent });
        }
        setPhase(session.hasRecord || sentInput || carried ? "chat" : "empty");
        // 세션이 바뀌어 이 세션 합계도 바뀐다
        void postCostSummary();
      }
      return replaced;
    },

    postCostSummary,

    async close() {
      if (closed) return;
      closed = true;
      costSummary.close();
      closing.abort();
      unsubscribePersona?.();
      requests.close();
      await conversation?.close();
    },
  };
}
