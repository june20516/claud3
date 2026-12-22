import { useEffect, useRef, useState } from "react";
import type { PersonaCard } from "../../shared/ipc.js";
import { t } from "../messages.js";
import { personaColorStyle } from "../personaColor.js";
import { isComposing } from "./keys.js";

export type PersonaSheetMode = "here" | "newWindow" | "continueWith";

export interface PersonaSheetProps {
  mode: PersonaSheetMode;
  /** here는 지금 인격, continueWith는 목록에서 뺄 그 세션의 인격 */
  current: string;
  personas: PersonaCard[];
  /** 다른 창과 이 창을 가른다(이 창이 쓰는 인격에는 "다른 창에서 대화 중"을 붙이지 않는다) */
  windowId?: number;
  /** here 모드의 이어받기 토글. 이어받을 기록이 없으면 enabled가 거짓 */
  carry?: { enabled: boolean };
  onPick(name: string, carry: boolean): void;
  onCreate(): void;
  onClose(): void;
}

/** 시트를 열 때 미리 고를 인격. here는 지금 인격, 그 밖은 열려 있지 않은 첫 인격(목록은 최근 사용순). */
export function defaultPick(mode: PersonaSheetMode, current: string, personas: PersonaCard[]): string | undefined {
  if (mode === "here") return current;
  return personas.find((p) => p.openInWindow === undefined && (mode === "newWindow" || p.name !== current))?.name;
}

export function PersonaSheet({ mode, current, personas, windowId, carry, onPick, onCreate, onClose }: PersonaSheetProps) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { ref.current?.focus(); }, []);
  const [carryOn, setCarryOn] = useState(false);
  const continuing = mode === "continueWith";
  const shown = continuing ? personas.filter((p) => p.name !== current) : personas;
  // 새 창으로 열 때는 이 창의 인격도 쓸 수 없다
  const elsewhere = (p: PersonaCard): boolean =>
    p.openInWindow !== undefined && (mode === "newWindow" || p.openInWindow !== windowId);
  const preselected = defaultPick(mode, current, personas);
  const nothingToContinue = continuing && shown.length === 0;
  const allBusy =
    (mode === "newWindow" && preselected === undefined) || (continuing && shown.length > 0 && shown.every(elsewhere));

  return (
    <div className="sheet" role="dialog" aria-label={t("personaSheetTitle")} data-testid="persona-sheet" tabIndex={-1} ref={ref}
      onKeyDown={(e) => { if (!isComposing(e) && e.key === "Escape") onClose(); }}>
      <h2>{t("personaSheetTitle")}</h2>
      {allBusy && <p className="sheet-note">{t("allPersonasBusy")}</p>}
      {nothingToContinue && <p className="sheet-note">{t("continueWithEmpty")}</p>}
      {mode === "here" && carry !== undefined && (
        <label className="sheet-toggle">
          <input type="checkbox" checked={carryOn} disabled={!carry.enabled} onChange={(e) => setCarryOn(e.target.checked)} />
          {t("carryToggle")}
        </label>
      )}
      <ul className="sheet-list">
        {shown.map((p) => (
          <li key={p.name}>
            <button type="button" className={`sheet-item${p.name === preselected ? " selected" : ""}`}
              disabled={continuing && elsewhere(p)} onClick={() => onPick(p.name, carryOn && carry?.enabled === true)}>
              <span className="sheet-face" style={personaColorStyle(p.color)}>{p.face}</span>
              <span className="sheet-name">{p.displayName}</span>
              <span className="sheet-summary">{p.summary}</span>
              {elsewhere(p) && <span className="sheet-badge">{t("busyElsewhere")}</span>}
            </button>
          </li>
        ))}
      </ul>
      <div className="sheet-actions">
        {!continuing && <button type="button" onClick={onCreate}>{t("createPersona")}</button>}
        <button type="button" onClick={onClose}>{t("sheetClose")}</button>
      </div>
    </div>
  );
}
