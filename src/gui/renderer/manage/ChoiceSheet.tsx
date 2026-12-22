import { useEffect, useRef } from "react";

import { t } from "../messages.js";

export interface SheetChoice {
  label: string;
  onClick(): void;
  /** 되돌리기 어려운 선택(버리기·덮어쓰기)은 빨간 버튼 */
  danger?: boolean;
  /** 주 버튼 */
  primary?: boolean;
}

export interface ChoiceSheetProps {
  text: string;
  choices: SheetChoice[];
  onCancel(): void;
  /** 처리하는 동안 버튼을 막는다 */
  busy?: boolean;
}

/** 선택지가 여럿인 확인 시트. 끝에 취소가 붙고, 실수로 Enter를 눌러도 취소가 되게 취소에 포커스를 둔다 */
export function ChoiceSheet({ text, choices, onCancel, busy = false }: ChoiceSheetProps) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { cancelRef.current?.focus(); }, []);
  const className = (choice: SheetChoice): string | undefined => {
    if (choice.danger === true) return "danger";
    return choice.primary === true ? "primary" : undefined;
  };
  return (
    <div className="overlay">
      <div className="sheet" role="alertdialog" aria-label={text}
        onKeyDown={(event) => { if (event.key === "Escape") onCancel(); }}>
        <p>{text}</p>
        <div className="sheet-actions">
          {choices.map((choice) => (
            <button key={choice.label} type="button" className={className(choice)} disabled={busy}
              onClick={choice.onClick}>
              {choice.label}
            </button>
          ))}
          <button type="button" ref={cancelRef} disabled={busy} onClick={onCancel}>{t("manageCancel")}</button>
        </div>
      </div>
    </div>
  );
}
