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

/** 시작 잔액 상한(달러) */
export const CREDIT_MAX_USD = 1_000_000;

/** 받는 모양: 0 이상의 십진수, 소수 둘째 자리까지(지수·16진수·부호·쉼표는 받지 않는다) */
const CREDIT_PATTERN = /^\d+(\.\d{1,2})?$/;

type ParsedCredit = { kind: "empty" } | { kind: "invalid" } | { kind: "tooLarge" } | { kind: "ok"; usd: number };

/** 입력 글을 금액으로 읽는다. 앞뒤 공백은 무시한다 */
function parseCredit(text: string): ParsedCredit {
  const trimmed = text.trim();
  if (trimmed === "") return { kind: "empty" };
  if (!CREDIT_PATTERN.test(trimmed)) return { kind: "invalid" };
  const usd = Number(trimmed);
  return usd > CREDIT_MAX_USD ? { kind: "tooLarge" } : { kind: "ok", usd };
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

  const parsed = parseCredit(text);
  const amount = parsed.kind === "ok" ? parsed.usd : undefined;
  const invalid = parsed.kind === "invalid" || parsed.kind === "tooLarge";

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
      {parsed.kind === "invalid" && <p className="side-notice">{t("creditInvalid")}</p>}
      {parsed.kind === "tooLarge" && <p className="side-notice">{t("creditTooLarge")}</p>}
      {failure !== undefined && <p className="side-notice">{t("creditSaveFailed", { reason: failure })}</p>}
      <div className="sheet-actions">
        <button type="button" className="primary" disabled={amount === undefined || saving} onClick={() => void save()}>{t("creditSave")}</button>
        <button type="button" onClick={onCancel}>{t("creditCancel")}</button>
      </div>
    </div>
  );
}
