import { t } from "../messages.js";

export interface ConfirmStopProps { onConfirm(): void; onCancel(): void }

export function ConfirmStop({ onConfirm, onCancel }: ConfirmStopProps) {
  return (
    <div className="sheet confirm-stop" role="alertdialog" aria-label={t("confirmStopTitle")}>
      <p>{t("confirmStopTitle")}</p>
      <div className="sheet-actions">
        <button type="button" onClick={onConfirm}>{t("confirmStopOk")}</button>
        <button type="button" onClick={onCancel}>{t("confirmStopCancel")}</button>
      </div>
    </div>
  );
}
