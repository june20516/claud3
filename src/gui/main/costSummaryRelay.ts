// 비용 요약 알림: 이 창 세션의 호출 기록 알림을 모아 cost:summary를 보낸다. Electron을 모른다.
import type { MainToRenderer } from "../shared/ipc.js";
import type { ConversationHostDeps } from "./conversationHostTypes.js";

export const COST_SUMMARY_FAILED_MESSAGE = "비용 요약을 읽지 못했습니다";
/** 호출 기록 알림을 모아 비용 요약을 보내는 간격. 첫 알림부터 이만큼 뒤에 한 번 보낸다 */
export const COST_SUMMARY_DELAY_MS = 1000;

export interface CostSummaryRelayDeps {
  cost: ConversationHostDeps["cost"];
  /** 지금 세션 id. 세션을 바꾸면 따라 바뀐다 */
  sessionId(): string | undefined;
  /** 닫힌 호스트는 보내지 않는다 */
  isClosed(): boolean;
  post(message: MainToRenderer): void;
  warn(text: string): void;
}

export interface CostSummaryRelay {
  /** 지금 세션의 비용 요약을 바로 보낸다. 읽기 실패는 경고 한 번 */
  send(): Promise<void>;
  /** 모으던 타이머를 지우고 알림 구독을 끊는다 */
  close(): void;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createCostSummaryRelay(deps: CostSummaryRelayDeps): CostSummaryRelay {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let warned = false;

  async function send(): Promise<void> {
    if (deps.isClosed()) return;
    try {
      const cost = await deps.cost.brief(deps.sessionId());
      deps.post({ channel: "cost:summary", cost });
    } catch (error) {
      if (warned) return;
      warned = true;
      deps.warn(`${COST_SUMMARY_FAILED_MESSAGE}: ${errorText(error)}`);
    }
  }

  // 이 창 세션의 줄과 세션 밖 줄(오늘·잔액이 바뀐다)만 모아, 첫 알림부터 1초 뒤 한 번 보낸다
  const unsubscribe = deps.cost.subscribe((call) => {
    if (deps.isClosed()) return;
    if (call.sessionId !== undefined && call.sessionId !== deps.sessionId()) return;
    timer ??= setTimeout(() => {
      timer = undefined;
      void send();
    }, COST_SUMMARY_DELAY_MS);
  });

  return {
    send,
    close() {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      unsubscribe();
    },
  };
}
