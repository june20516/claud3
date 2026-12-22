import { useEffect, useRef } from "react";

import { t } from "../messages.js";

export interface ConfirmSheetProps {
  text: string;
  confirmLabel: string;
  onConfirm(): void;
  onCancel(): void;
}

/** 되돌리기 어려운 동작 앞의 확인 시트. 실수로 Enter를 눌러도 취소가 되게 취소에 포커스를 둔다 */
export function ConfirmSheet({ text, confirmLabel, onConfirm, onCancel }: ConfirmSheetProps) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { cancelRef.current?.focus(); }, []);
  return (
    <div className="overlay">
      <div className="sheet" role="alertdialog" aria-label={text}
        onKeyDown={(event) => { if (event.key === "Escape") onCancel(); }}>
        <p>{text}</p>
        <div className="sheet-actions">
          <button type="button" className="danger" onClick={onConfirm}>{confirmLabel}</button>
          <button type="button" ref={cancelRef} onClick={onCancel}>{t("manageCancel")}</button>
        </div>
      </div>
    </div>
  );
}
