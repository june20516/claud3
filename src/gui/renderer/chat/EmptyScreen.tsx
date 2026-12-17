import type { SessionCard } from "../../shared/ipc.js";
import { t } from "../messages.js";
import { formatDate } from "../sheets/SessionSheet.js";

/** 빈 화면에 보이는 최근 세션 수 */
const RECENT_LIMIT = 8;

export interface EmptyScreenProps {
  sessions: SessionCard[];
  migrating: boolean;
  onOpen(id: string): void;
  onShowAll(): void;
  onNewConversation(): void;
  onCreatePersona(): void;
}

export function EmptyScreen({ sessions, migrating, onOpen, onShowAll, onNewConversation, onCreatePersona }: EmptyScreenProps) {
  const recent = sessions.slice(0, RECENT_LIMIT);
  return (
    <div className="empty-screen" data-testid="empty-screen">
      {migrating && <p className="sheet-note">{t("migrating")}</p>}
      {recent.length === 0 ? <p>{t("firstConversation")}</p> : (
        <ul className="sheet-list">
          {recent.map((s) => (
            <li key={s.sessionId}>
              <button type="button" className={`sheet-item${s.resumable ? "" : " dimmed"}`} aria-disabled={!s.resumable} title={s.reason}
                onClick={() => { if (s.resumable) onOpen(s.sessionId); }}>
                <span className="sheet-name">{s.title}</span>
                <span className="sheet-summary">{formatDate(s.lastModified)}</span>
                {s.openInWindow !== undefined && <span className="sheet-badge">{t("busyElsewhere")}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="sheet-actions">
        {sessions.length > RECENT_LIMIT && <button type="button" onClick={onShowAll}>{t("showAllSessions")}</button>}
        <button type="button" onClick={onNewConversation}>{t("newConversation")}</button>
        <button type="button" onClick={onCreatePersona}>{t("createPersona")}</button>
      </div>
    </div>
  );
}
