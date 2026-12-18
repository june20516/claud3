import type { CommandContext } from "../commands.js";
import type { PermissionPrompter, UserQuestionPrompter } from "../harness/prompts.js";
import type { HarnessSession } from "../harness/session.js";
import type { PersonaRuntime } from "../persona/runtime.js";
import type { UsageSnapshot } from "../usageStore.js";
import type { WorkspaceInfo } from "../workspaceInfo.js";
import type { NoticeSource } from "./notices.js";

/** 화면이 공통으로 받는 실행 옵션. print는 화면이 직접 제공한다. */
export interface UiRunOptions {
  /** print·pickSession·askQuestions·commandSignal은 화면이 직접 제공한다. */
  commandContext: Omit<CommandContext, "print" | "pickSession" | "askQuestions" | "commandSignal">;
  /** 시작하자마자 실행할 명령 (값 없는 --resume이면 "/resume"). */
  startupCommand?: string;
  /** --resume <id>. 화면이 이벤트를 구독한 뒤 이 기록으로 세션을 시작한다. */
  resume?: string;
  /** 상태 줄에 보일 현재 디렉터리와 git 브랜치. 시작할 때와 턴이 끝날 때마다 다시 읽는다. */
  readWorkspace?: () => Promise<WorkspaceInfo>;
  /** 턴 기록(앱 코어가 `turn_result`마다 남김)이 끝난 뒤의 누적 사용량. 화면은 더하지 않고 읽기만 한다. */
  usageAfterTurn: () => Promise<UsageSnapshot>;
  /** main이 보내는 한 줄 알림(예: 이전 대화 옮기기 경고 요약). 화면이 구독해 보인다. */
  notices?: NoticeSource;
  /** --persona로 켠 인격. 화면이 구독해 캐릭터 패널을 그린다. */
  persona?: Pick<PersonaRuntime, "snapshot" | "subscribe">;
  /**
   * 연결 전에 묻는 시작 질문(첫 실행 가져오기·처음 여는 프로젝트). 화면은 이것이 끝난 뒤 세션을 열고 시작 명령을 낸다.
   * 그동안 입력은 받지 않는다(plain: 프롬프트를 띄우지 않음, Ink: 입력창 대신 질문 창).
   */
  beforeStart?: (io: StartupIo) => Promise<void>;
}

/** 시작 질문이 쓰는 화면 기능 */
export interface StartupIo {
  ask: UserQuestionPrompter;
  print: (text: string) => void;
  signal: AbortSignal;
}

export interface ChatUi {
  prompter: PermissionPrompter;
  /** 하네스 `ask_user` 도구의 질문에 답을 받는다. */
  asker: UserQuestionPrompter;
  run(session: HarnessSession, options: UiRunOptions): Promise<void>;
}
