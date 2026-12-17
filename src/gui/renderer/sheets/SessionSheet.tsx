import { useEffect, useRef, useState } from "react";
import type { PersonaCard, SessionCard } from "../../shared/ipc.js";
import { t } from "../messages.js";

export interface SessionSheetProps {
  sessions: SessionCard[];
  personas: PersonaCard[];
  migrating: boolean;
  onOpen(id: string, inNewWindow: boolean): void;
  onClose(): void;
}

/** 제목 부분 일치(대소문자 무시)와 인격 필터 */
export function filterSessions(sessions: SessionCard[], query: string, persona?: string): SessionCard[] {
  const needle = query.trim().toLowerCase();
  return sessions.filter((s) =>
    (persona === undefined || s.persona === persona) && s.title.toLowerCase().includes(needle));
}

/** 시간 문구는 터미널 규칙이 화면 허용 목록에 없어 단순한 날짜로 보인다. */
export function formatDate(ms: number): string {
  return new Date(ms).toLocaleDateString("ko-KR");
}

export function SessionSheet({ sessions, personas, migrating, onOpen, onClose }: SessionSheetProps) {
  const [query, setQuery] = useState("");
  const [persona, setPersona] = useState<string | undefined>(undefined);
  const [index, setIndex] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { ref.current?.focus(); }, []);

  const shown = filterSessions(sessions, query, persona);
  const active = Math.min(index, Math.max(shown.length - 1, 0));
  const personaBusy = (name?: string): boolean =>
    name !== undefined && personas.some((p) => p.name === name && p.openInWindow !== undefined);

  const open = (session: SessionCard | undefined, inNewWindow: boolean): void => {
    if (session === undefined || !session.resumable) return;
    onOpen(session.sessionId, inNewWindow);
  };

  const onKeyDown = (event: React.KeyboardEvent): void => {
    if (event.key === "Escape") { onClose(); return; }
    if (event.key === "ArrowDown") { event.preventDefault(); setIndex(Math.min(active + 1, shown.length - 1)); return; }
    if (event.key === "ArrowUp") { event.preventDefault(); setIndex(Math.max(active - 1, 0)); return; }
    if (event.key === "Enter") {
      event.preventDefault();
      const target = shown[active];
      // 그 세션 인격이 다른 창에서 열려 있으면 새 창으로 열 수 없어 열기와 같다
      open(target, event.metaKey && !personaBusy(target?.persona));
    }
  };

  return (
    <div className="sheet" role="dialog" aria-label={t("sessionSheetTitle")} data-testid="session-sheet" tabIndex={-1} ref={ref} onKeyDown={onKeyDown}>
      <h2>{t("sessionSheetTitle")}</h2>
      {migrating && <p className="sheet-note">{t("migrating")}</p>}
      <div className="sheet-filters">
        <input type="search" placeholder={t("sessionSearch")} value={query} onChange={(e) => { setQuery(e.target.value); setIndex(0); }} />
        <select aria-label={t("sessionAllPersonas")} value={persona ?? ""} onChange={(e) => { setPersona(e.target.value === "" ? undefined : e.target.value); setIndex(0); }}>
          <option value="">{t("sessionAllPersonas")}</option>
          {personas.map((p) => <option key={p.name} value={p.name}>{p.displayName}</option>)}
        </select>
      </div>
      {shown.length === 0 && <p className="sheet-note">{t("sessionNone")}</p>}
      <ul className="sheet-list">
        {shown.map((s, i) => (
          <li key={s.sessionId}>
            <button type="button" aria-disabled={!s.resumable} title={s.reason}
              className={`sheet-item${i === active ? " selected" : ""}${s.resumable ? "" : " dimmed"}`}
              onClick={() => open(s, false)}>
              <span className="sheet-name">{s.title}</span>
              <span className="sheet-summary">{formatDate(s.lastModified)}</span>
              {s.openInWindow !== undefined && <span className="sheet-badge">{t("busyElsewhere")}</span>}
              {!s.resumable && s.reason !== undefined && <span className="sheet-reason">{s.reason}</span>}
            </button>
          </li>
        ))}
      </ul>
      <div className="sheet-actions"><button type="button" onClick={onClose}>{t("sheetClose")}</button></div>
    </div>
  );
}
