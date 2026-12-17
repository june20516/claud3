import { useState } from "react";
import { t } from "../messages.js";

export interface CompactPopoverProps { busy: boolean; onCompact(instruction?: string): void; onClose(): void }

export function CompactPopover({ busy, onCompact, onClose }: CompactPopoverProps) {
  const [text, setText] = useState("");
  const run = (): void => {
    const trimmed = text.trim();
    onCompact(trimmed === "" ? undefined : trimmed);
  };
  return (
    <div className="popover" role="dialog" aria-label={t("compactTitle")} onKeyDown={(e) => { if (e.key === "Escape") onClose(); }}>
      <input type="text" placeholder={t("compactInstruction")} value={text} disabled={busy} onChange={(e) => setText(e.target.value)} />
      {busy && <p className="sheet-note">{t("compactBusy")}</p>}
      <button type="button" disabled={busy} onClick={run}>{t("compactRun")}</button>
    </div>
  );
}
