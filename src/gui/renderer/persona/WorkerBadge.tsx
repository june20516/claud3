import { t } from "../messages.js";
import type { SideOpenRequest } from "../side/layout.js";

export interface WorkerBadgeProps {
  /** 진행 중인 서브에이전트 수 */
  count: number;
  onOpenSide(request: SideOpenRequest): void;
}

/** 떠 있는 초상화에 붙는 "서브에이전트 N명 일하는 중" 배지. 누르면 작업 탭. 초상화의 끌기·누르기로 넘어가지 않게 이벤트를 막는다 */
export function WorkerBadge({ count, onOpenSide }: WorkerBadgeProps) {
  if (count <= 0) return null;
  return (
    <button type="button" className="worker-badge" data-testid="worker-badge"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => { event.stopPropagation(); onOpenSide({ tab: "work" }); }}
      onDoubleClick={(event) => event.stopPropagation()}>
      {t("workerBadge", { count })}
    </button>
  );
}
