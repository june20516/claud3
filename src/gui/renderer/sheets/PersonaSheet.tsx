import { useEffect, useRef } from "react";
import type { PersonaCard } from "../../shared/ipc.js";
import { t } from "../messages.js";
import { personaColorStyle } from "../personaColor.js";
import { isComposing } from "./keys.js";

export interface PersonaSheetProps {
  mode: "here" | "newWindow";
  current: string;
  personas: PersonaCard[];
  onPick(name: string): void;
  onCreate(): void;
  onClose(): void;
}

/** 시트를 열 때 미리 고를 인격. here는 지금 인격, newWindow는 열려 있지 않은 첫 인격(목록은 최근 사용순). */
export function defaultPick(mode: "here" | "newWindow", current: string, personas: PersonaCard[]): string | undefined {
  if (mode === "here") return current;
  return personas.find((p) => p.openInWindow === undefined)?.name;
}

export function PersonaSheet({ mode, current, personas, onPick, onCreate, onClose }: PersonaSheetProps) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { ref.current?.focus(); }, []);
  const preselected = defaultPick(mode, current, personas);
  const allBusy = mode === "newWindow" && preselected === undefined;

  return (
    <div className="sheet" role="dialog" aria-label={t("personaSheetTitle")} data-testid="persona-sheet" tabIndex={-1} ref={ref}
      onKeyDown={(e) => { if (!isComposing(e) && e.key === "Escape") onClose(); }}>
      <h2>{t("personaSheetTitle")}</h2>
      {allBusy && <p className="sheet-note">{t("allPersonasBusy")}</p>}
      <ul className="sheet-list">
        {personas.map((p) => (
          <li key={p.name}>
            <button type="button" className={`sheet-item${p.name === preselected ? " selected" : ""}`} onClick={() => onPick(p.name)}>
              <span className="sheet-face" style={personaColorStyle(p.color)}>{p.face}</span>
              <span className="sheet-name">{p.displayName}</span>
              <span className="sheet-summary">{p.summary}</span>
              {p.openInWindow !== undefined && <span className="sheet-badge">{t("busyElsewhere")}</span>}
            </button>
          </li>
        ))}
      </ul>
      <div className="sheet-actions">
        <button type="button" onClick={onCreate}>{t("createPersona")}</button>
        <button type="button" onClick={onClose}>{t("sheetClose")}</button>
      </div>
    </div>
  );
}
