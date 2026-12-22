// 숨은 턴: 화면에 보이지 않는 앱의 턴. 그 턴의 내용 이벤트가 화면으로 가지 않게 거른다. Electron을 모른다.
import type { HarnessEvent } from "../../harness/events.js";

interface HiddenTurn {
  /** 세션이 그 턴의 입력을 실제로 보냈다 */
  started: boolean;
  /** 턴의 약속이 끝났다. turn_result가 오지 않았으면 다음 사람 턴이나 새 세션에서 숨김을 푼다 */
  settled: boolean;
}

export interface HiddenTurns {
  /** 숨은 턴의 내용 이벤트가 아니면 true(화면으로 보낸다) */
  shouldForward(event: HarnessEvent): boolean;
  /** run이 돌리는 턴을 숨긴다. run은 같은 틱에 부른다(숨김 표시를 세션 호출과 같은 틱에 건다) */
  hide<T>(run: () => Promise<T>): Promise<T>;
}

function startsNewTurn(event: HarnessEvent): boolean {
  return event.type === "session_start" || (event.type === "input" && event.source === "human");
}

export function createHiddenTurns(): HiddenTurns {
  let hidden: HiddenTurn | undefined;

  return {
    shouldForward(event) {
      if (hidden !== undefined) {
        if (event.type === "input" && event.source === "injected") hidden.started = true;
        else if (hidden.settled && startsNewTurn(event)) hidden = undefined;
      }
      // 세션이 닫힌 것은 턴의 내용이 아니다
      if (hidden === undefined || event.type === "session_closed") return true;
      // 숨은 턴의 마지막 이벤트다
      if (event.type === "turn_result") hidden = undefined;
      return false;
    },

    async hide(run) {
      const turn: HiddenTurn = { started: false, settled: false };
      hidden = turn;
      try {
        return await run();
      } finally {
        turn.settled = true;
        if (!turn.started && hidden === turn) hidden = undefined;
      }
    },
  };
}
