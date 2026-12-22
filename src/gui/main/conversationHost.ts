// 대화 호스트: 창 하나의 대화(openConversation)와 화면(IPC 메시지)을 잇는다. Electron을 모른다.
// 화면으로는 post로 메시지를 보내고, 화면의 호출은 메서드로 받는다(IPC 핸들러는 창 쪽이 건다).
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type { Conversation, openConversation } from "../../app/conversation.js";
import type { AppServices } from "../../app/services.js";
import { BUSY_MESSAGE, parseInput, runCommand, startSession } from "../../commands.js";
import type { CarryOver } from "../../harness/carryOver.js";
import type { HarnessEvent, PermissionMode } from "../../harness/events.js";
import type { PermissionDecision, UserQuestionAnswers } from "../../harness/prompts.js";
import type { InjectedTag, InputImage, ModelOption } from "../../harness/runner.js";
import { NOT_CONNECTED_MESSAGE, type HarnessSession } from "../../harness/session.js";
import { createActionLineTracker } from "../../persona/actions.js";
import { personaColor, personaDisplay, type PersonaDisplay } from "../../persona/display.js";
import { faceFor } from "../../persona/face.js";
import { readMood } from "../../persona/mood.js";
import { resolvePermissionMode } from "../../userConfig.js";
import type { WorkspaceInfo } from "../../workspaceInfo.js";
import type { UsageCall } from "../../usageLog.js";
import type { CarryState, CostBrief, MainToRenderer, ResentInput, ScreenPhase, WindowState } from "../shared/ipc.js";
import type { AttachmentStore } from "./attachments.js";
import { runPersonaCreate, standalonePersonaCreator, type PersonaCreator } from "./personaCreate.js";
import { createRequestBridge } from "./requestBridge.js";

export interface ConversationHostDeps {
  windowId: number;
  cwd: string;
  persona: string;
  services: AppServices;
  post(message: MainToRenderer): void;
  /** 테스트 주입 */
  open: typeof openConversation;
  /** 화면이 보낸 첨부 id를 그림 파일로 바꾼다 */
  attachments: Pick<AttachmentStore, "resolve">;
  readWorkspace(): Promise<WorkspaceInfo>;
  /** 파일 접근의 루트와 같은 프로젝트 루트(findProjectRoot). 화면의 파일 트리·상대 경로 기준 */
  projectRoot(): Promise<string>;
  showThinking(): boolean;
  /** 창의 이어가기 흐름 상태. 화면을 다시 불러오면 실패 시트·진행 표시를 다시 그리게 보낸다 */
  carryState(): CarryState;
  /** 세션을 바꾸는 명령·시트 동작은 창 쪽이 처리한다 */
  actions: {
    newConversation(persona: string, inNewWindow: boolean): Promise<void>;
    openSession(id: string, inNewWindow: boolean): Promise<void>;
    openSessionSheet(): void;
  };
  /** 테스트 주입. 대화가 없을 때(열지 못함) `/persona-create`가 쓰는 생성 흐름. 없으면 공용 기능으로 만든다 */
  createPersona?: PersonaCreator;
  /** 비용 요약(main의 프로세스 하나짜리 비용 읽기)과 호출 기록 알림 구독(`onUsageCall`) */
  cost: {
    brief(sessionId: string | undefined): Promise<CostBrief>;
    subscribe(listener: (call: UsageCall) => void): () => void;
  };
  /** 권한·질문 요청 id. main이 들고 넘겨 같은 창에서 호스트를 바꿔도 id가 이어진다(화면은 같은 id를 버린다) */
  nextRequestId(): number;
}

/** 새 대화를 열 때 함께 주는 것. carryOver는 resume과 함께 줄 수 없다 */
export interface NewConversationOptions {
  carryOver?: CarryOver;
}

export interface InjectedTurnOptions {
  tag: InjectedTag;
  blockTools: boolean;
  /** 참이면 이 턴의 이벤트를 화면에 보내지 않는다(비용·인격 표시는 그대로) */
  hidden: boolean;
}

export interface ConversationHost {
  /** 열기 → 시작 질문(phase "startup") → 세션 미리 연결 → phase "empty"|"chat" */
  start(resume?: string, options?: NewConversationOptions): Promise<void>;
  /**
   * 화면이 다시 구독했다: 상태·인격·설정·이어가기 상태·기다리던 요청을 다시 보내고,
   * 기록이 있으면 history를, 이어받은 글이 있으면 그 뒤에 carry_over를 다시 보낸다
   */
  ready(): void;
  send(text: string, files: string[], imageIds: string[]): void;
  /** 앱이 넣는 턴 하나를 돌려 응답 글을 받는다(세션의 `runInjectedTurn`) */
  runInjectedTurn(text: string, options: InjectedTurnOptions): Promise<string>;
  /** 세션의 `recordHandoffOut` */
  recordHandoffOut(entry: Parameters<HarnessSession["recordHandoffOut"]>[0]): Promise<void>;
  runCommand(line: string): Promise<void>;
  answerPermission(id: number, decision: PermissionDecision): void;
  answerQuestion(id: number, answers: UserQuestionAnswers | undefined): void;
  /** 같은 인격으로 새 대화(resume 없음)나 그 세션을 연다. 옮겼으면 true */
  replaceSession(resume?: string, options?: NewConversationOptions): Promise<boolean>;
  /** 턴을 멈춘다. 실패는 세션이 error 이벤트로 알린다 */
  interrupt(): Promise<void>;
  /** `/compact [지시]` 명령과 같다(턴 중 문구·실패 문구를 그대로 쓴다) */
  compact(instruction?: string): Promise<void>;
  /** 실패는 warn 알림 */
  setMode(mode: PermissionMode): Promise<void>;
  setModel(model: string): Promise<void>;
  /** 대화를 열기 전이면 빈 목록 */
  listModels(): Promise<ModelOption[]>;
  /** 지금 세션의 비용 요약을 바로 보낸다(시작 잔액을 바꿨을 때 등). 읽기 실패는 경고 한 번 */
  postCostSummary(): Promise<void>;
  /** 남은 권한 요청은 "deny", 질문은 undefined로 끝내고 대화를 닫는다 */
  close(): Promise<void>;
  readonly sessionId: string | undefined;
  /** 지금 세션에 기록 파일이 있는지(창 관리자에 세션을 등록할지 판단) */
  readonly hasRecord: boolean;
  readonly persona: string;
  /** 인격 표시 이름. 인격을 열기 전이면 undefined */
  readonly displayName: string | undefined;
  readonly busy: boolean;
  /** 대화를 열지 못했다(phase "error"). main이 보고 인격 잠금을 놓는다 */
  readonly openFailed: boolean;
}

export const CONNECT_FAILED_MESSAGE = "연결하지 못했어요. 첫 메시지를 보낼 때 다시 연결합니다";
export const RECONNECT_FAILED_MESSAGE = "연결하지 못했어요. 메시지를 보내지 않았습니다";
export const COST_SUMMARY_FAILED_MESSAGE = "비용 요약을 읽지 못했습니다";
/** 호출 기록 알림을 모아 비용 요약을 보내는 간격. 첫 알림부터 이만큼 뒤에 한 번 보낸다 */
export const COST_SUMMARY_DELAY_MS = 1000;
export const HISTORY_RELOAD_FAILED_MESSAGE = "이전 대화를 다시 읽지 못했어요";
export const UNKNOWN_ATTACHMENT_MESSAGE = "알 수 없는 첨부를 뺐어요";
/** 대기 중인 관계 단계 제안이 있으면 시작 뒤 돌리는 명령(터미널 시작 명령과 같다) */
const RELATIONSHIP_REVIEW_COMMAND = "/relationship review";

/** 화면에 보이지 않는 앱의 턴 */
interface HiddenTurn {
  /** 세션이 그 턴의 입력을 실제로 보냈다 */
  started: boolean;
  /** 턴의 약속이 끝났다. turn_result가 오지 않았으면 다음 사람 턴이나 새 세션에서 숨김을 푼다 */
  settled: boolean;
}

function startsNewTurn(event: HarnessEvent): boolean {
  return event.type === "session_start" || (event.type === "input" && event.source === "human");
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createConversationHost(deps: ConversationHostDeps): ConversationHost {
  const { services, cwd, post } = deps;
  const initialMode: PermissionMode = resolvePermissionMode(undefined, services.userConfig);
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
  /** 미리 연결이 실패했는지. 이때만 첫 send가 다시 연결한다 */
  let connectFailed = false;
  /** 입력을 보낸 적이 있는지. 미리 연결 중 보낸 입력이 있으면 시작 뒤 phase를 chat으로 둔다 */
  let sentInput = false;
  /** 지금 세션을 연 resume id. 미리 연결이 실패한 뒤 다시 연결할 때도 같은 세션으로 연다 */
  let resumeTarget: string | undefined;
  /** 지금 세션을 새로 열며 준 것. 다시 연결할 때도 함께 준다 */
  let newOptions: NewConversationOptions | undefined;
  let hiddenTurn: HiddenTurn | undefined;
  let reconnecting: Promise<void> | undefined;
  let unsubscribePersona: (() => void) | undefined;
  let closed = false;
  /** 교체가 진행되는 동안 사용자가 보낸 말. 교체가 끝나 reset을 보낼 때 새 대화에 남도록 함께 싣는다 */
  let sentWhileReplacing: ResentInput[] | undefined;
  let replacing = 0;
  let costTimer: ReturnType<typeof setTimeout> | undefined;
  let costWarned = false;

  const prompter = requests.prompter;
  const askerFor = requests.askerFor;

  // 닫힌 호스트의 늦은 알림이 같은 창의 새 호스트 화면에 섞이지 않게 한다
  const postOpen = (message: MainToRenderer): void => {
    if (!closed) post(message);
  };
  const print = (text: string): void => postOpen({ channel: "command:print", text });
  const warn = (text: string): void => postOpen({ channel: "notice", text, level: "warn" });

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

  async function postCostSummary(): Promise<void> {
    if (closed) return;
    try {
      const cost = await deps.cost.brief(conversation?.session.sessionId);
      postOpen({ channel: "cost:summary", cost });
    } catch (error) {
      if (costWarned) return;
      costWarned = true;
      warn(`${COST_SUMMARY_FAILED_MESSAGE}: ${errorText(error)}`);
    }
  }

  // 이 창 세션의 줄과 세션 밖 줄(오늘·잔액이 바뀐다)만 모아, 첫 알림부터 1초 뒤 한 번 보낸다
  const unsubscribeUsage = deps.cost.subscribe((call) => {
    if (closed) return;
    if (call.sessionId !== undefined && call.sessionId !== conversation?.session.sessionId) return;
    costTimer ??= setTimeout(() => {
      costTimer = undefined;
      void postCostSummary();
    }, COST_SUMMARY_DELAY_MS);
  });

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
    if (hiddenTurn !== undefined) {
      if (event.type === "input" && event.source === "injected") hiddenTurn.started = true;
      else if (hiddenTurn.settled && startsNewTurn(event)) hiddenTurn = undefined;
    }
    // 세션이 닫힌 것은 턴의 내용이 아니다
    if (hiddenTurn === undefined || event.type === "session_closed") {
      noteCreated(event);
      post({ channel: "session:event", event });
      return true;
    }
    // 숨은 턴의 마지막 이벤트다
    if (event.type === "turn_result") hiddenTurn = undefined;
    return false;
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

  function startSessionWithOptions(session: HarnessSession, resume: string | undefined): Promise<void> {
    return newOptions === undefined ? session.start(resume) : session.start(resume, newOptions);
  }

  /** 미리 연결. 실패하면 알리고 첫 send에서 다시 연결한다 */
  async function connect(resume?: string): Promise<void> {
    const session = conversation?.session;
    // 시작 질문 중 창이 닫혔으면 연결하지 않는다.
    if (session === undefined || closed) return;
    try {
      await startSessionWithOptions(session, resume);
    } catch (error) {
      connectFailed = true;
      warn(`${CONNECT_FAILED_MESSAGE}: ${errorText(error)}`);
    }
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

  /** 미리 연결이 실패했으면 다시 연결한다(겹쳐 불러도 한 번). 연결되어 있으면 true */
  async function ensureConnected(): Promise<boolean> {
    const session = conversation?.session;
    if (session === undefined) return false;
    if (!connectFailed) return true;
    reconnecting ??= startSessionWithOptions(session, resumeTarget).then(
      () => {
        connectFailed = false;
      },
      (error: unknown) => warn(`${RECONNECT_FAILED_MESSAGE}: ${errorText(error)}`),
    ).finally(() => {
      reconnecting = undefined;
    });
    await reconnecting;
    return !connectFailed;
  }

  async function reconnectThenDeliver(message: string, images: InputImage[]): Promise<void> {
    if (await ensureConnected()) deliver(message, images);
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
    sentWhileReplacing?.push(
      images.length === 0 ? { text } : { text, images: images.map((image) => image.path), imageIds: knownIds },
    );
    const message = files.length === 0 ? text : `${text}\n\n${files.join("\n")}`;
    // 미리 연결 중이면 바로 보낸다(세션이 연결 전 입력을 보관한다). 다시 start를 부르면 resume 연결을 덮는다.
    if (connectFailed) void reconnectThenDeliver(message, images);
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

  async function runHostCommand(line: string): Promise<void> {
    const parsed = parseInput(line);
    if (parsed.kind === "prompt") {
      send(parsed.text, [], []);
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
    if (closed) return;
    if (parsed.name === "persona-create") {
      await createPersonaCommand(parsed.argument);
      return;
    }
    if (conversation === undefined) return;
    await runCommand(parsed, {
      ...conversation.commandContext,
      print,
      askQuestions: askerFor("command"),
      commandSignal: closing.signal,
    });
    if (!closed) postState();
  }

  /**
   * 대화가 열렸든 못 열렸든(오류 화면) 같은 처리로 인격을 만든다. 이름이 없으면 질문으로 묻고,
   * 흐름이 다 끝난 뒤에 끝난다(화면이 그 뒤 인격 목록을 다시 읽는다)
   */
  async function createPersonaCommand(argument: string): Promise<void> {
    if (conversation?.session.isBusy === true) {
      print(BUSY_MESSAGE);
      return;
    }
    const create =
      conversation?.commandContext.createPersona ?? deps.createPersona ?? standalonePersonaCreator(services);
    try {
      await runPersonaCreate(argument, { ask: askerFor("command"), print, signal: closing.signal }, create);
    } finally {
      // 흐름이 던져도 상태를 다시 보낸다
      if (!closed) postState();
    }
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
      resumeTarget = resume;
      newOptions = options;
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
      post({ channel: "settings:changed", settings: { showThinking: deps.showThinking() } });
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
      if (connectFailed && !(await ensureConnected())) throw new Error(NOT_CONNECTED_MESSAGE);
      const session = conversation?.session;
      if (session === undefined || closed) throw new Error(NOT_CONNECTED_MESSAGE);
      if (!hidden) return session.runInjectedTurn(text, { tag, blockTools });
      // 거절될 호출이 진행 중인 턴을 숨기지 않게 먼저 본다
      if (session.isBusy) throw new Error(BUSY_MESSAGE);
      const turn: HiddenTurn = { started: false, settled: false };
      hiddenTurn = turn;
      try {
        return await session.runInjectedTurn(text, { tag, blockTools });
      } finally {
        turn.settled = true;
        if (!turn.started && hiddenTurn === turn) hiddenTurn = undefined;
      }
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
      const sent = sentWhileReplacing ?? [];
      sentWhileReplacing = sent;
      replacing += 1;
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
        // 겹친 교체가 모두 끝났을 때만 모으기를 끝낸다
        replacing -= 1;
        if (replacing === 0) sentWhileReplacing = undefined;
      }
      if (replaced) {
        resumeTarget = resume;
        newOptions = options;
        connectFailed = false;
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
      if (costTimer !== undefined) clearTimeout(costTimer);
      costTimer = undefined;
      unsubscribeUsage();
      closing.abort();
      unsubscribePersona?.();
      requests.close();
      await conversation?.close();
    },
  };
}
