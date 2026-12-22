import { useEffect } from "react";

import type { AppApi } from "../../shared/ipc.js";

/** 관리 창 자리(spec 3c-1). 화면은 다음 단계에서 채운다. 준비되면 main이 설정·관리 상태를 보낸다 */
export function ManageWindow({ api }: { api: AppApi }) {
  useEffect(() => {
    api.ready().catch(() => undefined);
  }, [api]);
  return <div className="manage-window" />;
}
