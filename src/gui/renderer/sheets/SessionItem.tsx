import { useState } from "react";

import type { SessionCard } from "../../shared/ipc.js";
import { dateLocale, t } from "../messages.js";

/** 시간 문구는 터미널 규칙이 화면 허용 목록에 없어 단순한 날짜로 보인다. */
export function formatDate(ms: number): string {
  return new Date(ms).toLocaleDateString(dateLocale());
}

export interface SessionItemProps {
  session: SessionCard;
  selected?: boolean;
  onOpen(): void;
  /** 있으면 "⋯" 메뉴를 둔다 */
  onContinueWith?(): void;
}

/** 세션 목록 한 줄. 이어갈 수 없으면 흐리게 이유를 보이고 열지 않는다. */
export function SessionItem({ session, selected = false, onOpen, onContinueWith }: SessionItemProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const item = (
    <button type="button" aria-disabled={!session.resumable} title={session.reason}
      className={`sheet-item${selected ? " selected" : ""}${session.resumable ? "" : " dimmed"}`}
      onClick={() => { if (session.resumable) onOpen(); }}>
      <span className="sheet-name">{session.title}</span>
      <span className="sheet-summary">{formatDate(session.lastModified)}</span>
      {session.openInWindow !== undefined && <span className="sheet-badge">{t("busyElsewhere")}</span>}
      {!session.resumable && session.reason !== undefined && <span className="sheet-reason">{session.reason}</span>}
    </button>
  );
  if (onContinueWith === undefined) return item;
  return (
    <>
      <div className="session-row">
        {item}
        <button type="button" className="session-more" aria-label={t("sessionMore")} aria-expanded={menuOpen}
          onClick={() => setMenuOpen(!menuOpen)}>⋯</button>
      </div>
      {menuOpen && (
        <div className="session-menu">
          <button type="button" onClick={onContinueWith}>{t("continueWithPersona")}</button>
        </div>
      )}
    </>
  );
}
