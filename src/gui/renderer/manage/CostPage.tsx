import { useId, useState } from "react";

import type { AppApi, CostSyncErrorCode, CostSyncStatus, ManageSection, ManageState } from "../../shared/ipc.js";
import { t, type MessageKey } from "../messages.js";
import { StartingCreditSheet } from "../side/StartingCreditSheet.js";
import { formatTimestamp, formatUsd, sinceDateKey } from "./format.js";
import { PriceTable } from "./PriceTable.js";

const SYNC_ERRORS: Record<CostSyncErrorCode, MessageKey> = {
  auth: "syncErrorAuth",
  network: "syncErrorNetwork",
  format: "syncErrorFormat",
  write: "syncErrorWrite",
};

/** 동기화 상태 배지. 아직 한 번도 돌지 않았으면 없음 */
function syncBadge(sync: CostSyncStatus): MessageKey | undefined {
  switch (sync.state) {
    case "disabled":
      return "syncDisabled";
    case "needsKeyChoice":
      return "syncNeedsKey";
    case "running":
      return "syncRunning";
    case "idle":
      if (sync.lastError !== undefined) return "syncFailed";
      return sync.syncedAt === undefined ? undefined : "syncOk";
  }
}

interface SyncCardProps {
  api: AppApi;
  sync: CostSyncStatus;
  onNavigate(section: ManageSection): void;
}

/** 확정 금액 동기화 카드. Admin 키가 없으면 흐린 글·점선 상자·비활성 버튼(spec D12) */
function SyncCard({ api, sync, onNavigate }: SyncCardProps) {
  const titleId = useId();
  const [syncing, setSyncing] = useState(false);
  const [failed, setFailed] = useState(false);
  const inactive = sync.state === "disabled" || sync.state === "needsKeyChoice";
  const badge = syncBadge(sync);
  const idle = sync.state === "idle" || sync.state === "running" ? sync : undefined;

  const syncNow = async (): Promise<void> => {
    setSyncing(true);
    setFailed(false);
    try {
      await api.syncCost();
    } catch {
      setFailed(true);
    } finally {
      setSyncing(false);
    }
  };

  return (
    <section className={`manage-card${inactive ? " inactive" : ""}`} aria-labelledby={titleId}>
      <div className="manage-row">
        <div className="manage-row-text">
          <div className="manage-row-title">
            <span id={titleId}>{t("syncTitle")}</span>
            {badge !== undefined && (
              <span className={`manage-pill${badge === "syncFailed" ? " bad" : badge === "syncOk" ? " on" : ""}`}>{t(badge)}</span>
            )}
          </div>
          {inactive && (
            <button type="button" className="manage-link" onClick={() => onNavigate("settings:keys")}>
              {sync.state === "disabled" ? t("syncNeedsAdmin") : t("syncNeedsKeyDesc")}
            </button>
          )}
          {idle?.lastError !== undefined && <div className="manage-error">{t(SYNC_ERRORS[idle.lastError])}</div>}
          {failed && <div className="manage-error">{t("manageFailed")}</div>}
        </div>
        <button type="button" disabled={inactive || syncing || sync.state === "running"} onClick={() => void syncNow()}>
          {t("syncNow")}
        </button>
      </div>
      <div className="manage-sync-grid">
        <div>{t("syncLast")}<div className="manage-mono">{idle?.syncedAt === undefined ? "—" : formatTimestamp(idle.syncedAt)}</div></div>
        <div>{t("syncRefreshed")}<div className="manage-mono">{idle?.refreshedAt === undefined ? "—" : formatTimestamp(idle.refreshedAt)}</div></div>
        <div>{t("syncAuto")}<div>{t("syncAutoValue")}</div></div>
      </div>
    </section>
  );
}

export interface CostPageProps {
  api: AppApi;
  state: ManageState;
  onNavigate(section: ManageSection): void;
}

/** 설정 › 비용(spec 5.3): 시작 잔액·가격표·확정 금액 동기화 */
export function CostPage({ api, state, onNavigate }: CostPageProps) {
  const [changingCredit, setChangingCredit] = useState(false);
  const { usd, startedOn } = state.startingCredit;
  const since = startedOn === undefined ? undefined : sinceDateKey(startedOn);

  return (
    <div className="manage-page wide">
      <header className="manage-page-head">
        <h1>{t("costPageTitle")}</h1>
        <p>{t("costPageDesc")}</p>
      </header>

      <section className="manage-card">
        <div className="manage-row">
          <div className="manage-row-text">
            <div className="manage-row-title">{t("creditTitle")}</div>
            <div className="manage-row-desc">{t("creditDesc")}</div>
          </div>
          <div className="manage-mono">
            {formatUsd(usd)}
            {since !== undefined && <span className="manage-muted"> · {since}</span>}
          </div>
          <button type="button" onClick={() => setChangingCredit(true)}>{t("manageChange")}</button>
        </div>
      </section>

      <PriceTable api={api} prices={state.prices} />
      <SyncCard api={api} sync={state.sync} onNavigate={onNavigate} />

      {changingCredit && (
        <div className="overlay">
          <StartingCreditSheet
            onSave={(amount) => api.setStartingCredit(amount)}
            onSaved={() => setChangingCredit(false)}
            onCancel={() => setChangingCredit(false)} />
        </div>
      )}
    </div>
  );
}
