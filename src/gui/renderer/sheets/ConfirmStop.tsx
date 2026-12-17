import { useEffect, useRef } from "react";
import { t } from "../messages.js";

export interface ConfirmStopProps { onConfirm(): void; onCancel(): void }

export function ConfirmStop({ onConfirm, onCancel }: ConfirmStopProps) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  // 응답을 멈추는 동작이라 실수로 Enter를 눌러도 취소가 되게 취소에 포커스를 둔다
  useEffect(() => { cancelRef.current?.focus(); }, []);
  return (
    <div className="sheet confirm-stop" role="alertdialog" aria-label={t("confirmStopTitle")}
      onKeyDown={(e) => { if (e.key === "Escape") onCancel(); }}>
      <p>{t("confirmStopTitle")}</p>
      <div className="sheet-actions">
        <button type="button" onClick={onConfirm}>{t("confirmStopOk")}</button>
        <button type="button" ref={cancelRef} onClick={onCancel}>{t("confirmStopCancel")}</button>
      </div>
    </div>
  );
}
