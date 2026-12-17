import { useEffect, useRef, useState } from "react";
import { t } from "../messages.js";
import { isComposing } from "./keys.js";

export interface CompactPopoverProps { busy: boolean; onCompact(instruction?: string): void; onClose(): void }

export function CompactPopover({ busy, onCompact, onClose }: CompactPopoverProps) {
  const [text, setText] = useState("");
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { ref.current?.focus(); }, []);
  const run = (): void => {
    const trimmed = text.trim();
    onCompact(trimmed === "" ? undefined : trimmed);
  };
  return (
    <div className="popover" role="dialog" tabIndex={-1} ref={ref} aria-label={t("compactTitle")} onKeyDown={(e) => { if (!isComposing(e) && e.key === "Escape") onClose(); }}>
      <input type="text" placeholder={t("compactInstruction")} value={text} disabled={busy} onChange={(e) => setText(e.target.value)} />
      {busy && <p className="sheet-note">{t("compactBusy")}</p>}
      <button type="button" className="primary" disabled={busy} onClick={run}>{t("compactRun")}</button>
    </div>
  );
}
