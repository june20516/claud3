import { useEffect } from "react";

import type { AppApi } from "../../shared/ipc.js";
import { setLanguage, useLanguage } from "../messages.js";

/** 관리 창 자리(spec 3c-1). 화면은 다음 단계에서 채운다. 준비되면 main이 설정·관리 상태를 보낸다 */
export function ManageWindow({ api }: { api: AppApi }) {
  useLanguage();

  // ready()에 main이 바로 답하므로 구독을 먼저 건다
  useEffect(() => {
    const unsubscribe = api.on((message) => {
      if (message.channel === "settings:changed") setLanguage(message.settings.language);
    });
    api.ready().catch(() => undefined);
    return unsubscribe;
  }, [api]);
  return <div className="manage-window" />;
}
