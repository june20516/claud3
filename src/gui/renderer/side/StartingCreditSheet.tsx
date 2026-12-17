import { useEffect, useRef, useState } from "react";

import { t } from "../messages.js";
import { isComposing } from "../sheets/keys.js";

export type SaveCreditResult = { ok: true } | { ok: false; message: string };

export interface StartingCreditSheetProps {
  /** 시작 잔액을 저장한다. 실패면 이유를 돌려주거나 던진다 */
  onSave(usd: number): Promise<SaveCreditResult>;
  /** 저장에 성공한 뒤 */
  onSaved(): void;
  onCancel(): void;
}

/** 입력 글을 금액으로. 비었거나 숫자가 아니거나 0 미만이면 undefined */
function parseCredit(text: string): number | undefined {
  const trimmed = text.trim();
  if (trimmed === "") return undefined;
  const value = Number(trimmed);
  return Number.isFinite(value) && value >= 0 ? value : undefined;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 시작 잔액 바꾸기: 금액을 넣으면 오늘부터 다시 센다. 저장 실패면 닫지 않고 이유를 보인다 */
export function StartingCreditSheet({ onSave, onSaved, onCancel }: StartingCreditSheetProps) {
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | undefined>(undefined);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.focus(); }, []);

  const amount = parseCredit(text);
  const invalid = text.trim() !== "" && amount === undefined;

  const save = async (): Promise<void> => {
    if (amount === undefined || saving) return;
    setSaving(true);
    setFailure(undefined);
    try {
      const result = await onSave(amount);
      if (result.ok) {
        onSaved();
        return;
      }
      setFailure(result.message);
    } catch (error) {
      setFailure(errorText(error));
    }
    setSaving(false);
  };

  return (
    <div className="sheet credit-sheet" role="dialog" aria-label={t("creditChange")}
      onKeyDown={(event) => { if (!isComposing(event) && event.key === "Escape") onCancel(); }}>
      <label className="credit-field">
        <span>{t("creditAmount")}</span>
        <input ref={input} type="text" inputMode="decimal" value={text} aria-invalid={invalid}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => { if (!isComposing(event) && event.key === "Enter") void save(); }} />
      </label>
      <p className="sheet-note">{t("creditRestart")}</p>
      {invalid && <p className="side-notice">{t("creditInvalid")}</p>}
      {failure !== undefined && <p className="side-notice">{t("creditSaveFailed", { reason: failure })}</p>}
      <div className="sheet-actions">
        <button type="button" className="primary" disabled={amount === undefined || saving} onClick={() => void save()}>{t("creditSave")}</button>
        <button type="button" onClick={onCancel}>{t("creditCancel")}</button>
      </div>
    </div>
  );
}
