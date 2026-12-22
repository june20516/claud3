// 대화 호스트의 계약 타입: 호스트가 받는 의존성과 창 쪽이 부르는 메서드. Electron을 모른다.
import type { openConversation } from "../../app/conversation.js";
import type { AppServices } from "../../app/services.js";
import type { CarryOver } from "../../harness/carryOver.js";
import type { PermissionMode } from "../../harness/events.js";
import type { PermissionDecision, UserQuestionAnswers } from "../../harness/prompts.js";
import type { InjectedTag, ModelOption } from "../../harness/runner.js";
import type { HarnessSession } from "../../harness/session.js";
import type { UsageCall } from "../../usageLog.js";
import type { WorkspaceInfo } from "../../workspaceInfo.js";
import type { CarryState, CostBrief, MainToRenderer } from "../shared/ipc.js";
import type { AttachmentStore } from "./attachments.js";
import type { PersonaCreator } from "./personaCreate.js";
import type { UiSettings } from "./uiSettings.js";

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
  /** 화면 설정(혼잣말·언어·단축키). main이 저장된 설정으로 만든다(`uiSettings`) */
  settings(): UiSettings;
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
