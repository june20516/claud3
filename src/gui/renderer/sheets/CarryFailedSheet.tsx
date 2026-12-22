import { useEffect, useRef } from "react";

import type { CarryChoice } from "../../shared/ipc.js";
import { t } from "../messages.js";
import { focusUnlessTyping } from "./keys.js";

export interface CarryFailedSheetProps {
  kind: "summary" | "handoff";
  onChoose(choice: CarryChoice): void;
}

/** 요약·인수인계 글을 받지 못했을 때의 선택. Esc는 지금 세션을 두는 취소다 */
export function CarryFailedSheet({ kind, onChoose }: CarryFailedSheetProps) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  // 실수로 Enter를 눌러도 지금 세션이 그대로이게 취소에 포커스를 둔다(입력창에 쓰는 중이면 두지 않는다)
  useEffect(() => { focusUnlessTyping(cancelRef.current); }, []);
  const title = t(kind === "summary" ? "carryFailedSummary" : "carryFailedHandoff");
  return (
    <div className="sheet" role="alertdialog" aria-label={title}
      onKeyDown={(e) => { if (e.key === "Escape") onChoose("cancel"); }}>
      <p>{title}</p>
      <div className="sheet-actions">
        <button type="button" className="primary" onClick={() => onChoose("retry")}>{t("carryRetry")}</button>
        <button type="button" onClick={() => onChoose("fresh")}>{t(kind === "summary" ? "carryFreshSummary" : "carryFreshHandoff")}</button>
        <button type="button" ref={cancelRef} onClick={() => onChoose("cancel")}>{t("carryCancel")}</button>
      </div>
    </div>
  );
}
