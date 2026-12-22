// 세션 연결: 미리 연결하고, 실패했으면 첫 입력 때 같은 세션·옵션으로 다시 연결한다. Electron을 모른다.
import type { HarnessSession } from "../../harness/session.js";
import type { NewConversationOptions } from "./conversationHostTypes.js";

export const CONNECT_FAILED_MESSAGE = "연결하지 못했어요. 첫 메시지를 보낼 때 다시 연결합니다";
export const RECONNECT_FAILED_MESSAGE = "연결하지 못했어요. 메시지를 보내지 않았습니다";

export interface SessionConnectionDeps {
  /** 지금 대화의 세션. 대화를 열기 전이면 undefined */
  session(): HarnessSession | undefined;
  isClosed(): boolean;
  warn(text: string): void;
}

export interface SessionConnection {
  /** 미리 연결이 실패했다. 이때만 첫 입력이 다시 연결한다 */
  readonly failed: boolean;
  /** 지금 세션을 연 resume id와 옵션을 기억한다. 다시 연결할 때도 같은 세션·옵션으로 연다 */
  remember(resume: string | undefined, options: NewConversationOptions | undefined): void;
  /** 세션을 바꿨다: 새 세션의 열기 인자를 기억하고 실패 표시를 지운다 */
  replaced(resume: string | undefined, options: NewConversationOptions | undefined): void;
  /** 미리 연결. 실패하면 알리고 첫 입력에서 다시 연결한다 */
  connect(resume?: string): Promise<void>;
  /** 미리 연결이 실패했으면 다시 연결한다(겹쳐 불러도 한 번). 연결되어 있으면 true */
  ensureConnected(): Promise<boolean>;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createSessionConnection(deps: SessionConnectionDeps): SessionConnection {
  let failed = false;
  let resumeTarget: string | undefined;
  let newOptions: NewConversationOptions | undefined;
  let reconnecting: Promise<void> | undefined;

  function startWithOptions(session: HarnessSession, resume: string | undefined): Promise<void> {
    return newOptions === undefined ? session.start(resume) : session.start(resume, newOptions);
  }

  return {
    get failed() {
      return failed;
    },

    remember(resume, options) {
      resumeTarget = resume;
      newOptions = options;
    },

    replaced(resume, options) {
      resumeTarget = resume;
      newOptions = options;
      failed = false;
    },

    async connect(resume) {
      const session = deps.session();
      // 시작 질문 중 창이 닫혔으면 연결하지 않는다.
      if (session === undefined || deps.isClosed()) return;
      try {
        await startWithOptions(session, resume);
      } catch (error) {
        failed = true;
        deps.warn(`${CONNECT_FAILED_MESSAGE}: ${errorText(error)}`);
      }
    },

    async ensureConnected() {
      const session = deps.session();
      if (session === undefined) return false;
      if (!failed) return true;
      reconnecting ??= startWithOptions(session, resumeTarget).then(
        () => {
          failed = false;
        },
        (error: unknown) => deps.warn(`${RECONNECT_FAILED_MESSAGE}: ${errorText(error)}`),
      ).finally(() => {
        reconnecting = undefined;
      });
      await reconnecting;
      return !failed;
    },
  };
}
