import { useEffect, useRef, useState } from "react";

import type { PersonaPurpose } from "../../../harness/model/client.js";
import type { CostApprox } from "../../../harness/pricing.js";
import type { AppApi, CostDetail, CostRow, CostSyncState, ManageSection, PeriodCost } from "../../shared/ipc.js";
import { formatApproxUsd, formatBalance, formatUsd, isFullyConfirmed } from "../chat/StatusBar.js";
import { t } from "../messages.js";
import { StartingCreditSheet } from "./StartingCreditSheet.js";

export interface CostTabProps {
  api: Pick<AppApi, "costDetail" | "setStartingCredit" | "openManage">;
  /** 바뀔 때마다 집계를 다시 부른다(cost:summary·conversation:reset을 받을 때 늘림) */
  refreshKey: number;
}

const APPROX_TITLE = {
  family: "costApproxFamily",
  maxPrice: "costApproxMaxPrice",
  noResponse: "costApproxNoResponse",
} as const satisfies Record<CostApprox, string>;

const PURPOSE_NAME = {
  toneJudge: "costPurposeToneJudge",
  reactionJudge: "costPurposeReactionJudge",
  memoryRecord: "costPurposeMemoryRecord",
  stageProposal: "costPurposeStageProposal",
  growthDraft: "costPurposeGrowthDraft",
  conditionSheet: "costPurposeConditionSheet",
  personaGenerate: "costPurposePersonaGenerate",
} as const satisfies Record<PersonaPurpose, string>;

/** 토큰 수 문구. 터미널 formatTokenCount(src/ui/plain.ts)와 같은 모양이지만 화면은 그 모듈을 가져올 수 없어 따로 둔다 */
export function formatTokens(count: number): string {
  if (count < 1_000) return String(count);
  return count < 100_000 ? `${(count / 1_000).toFixed(1)}k` : `${Math.round(count / 1_000)}k`;
}

/** 시작 금액: 정수면 "$100", 아니면 "$20.50" */
function plainUsd(usd: number): string {
  return Number.isInteger(usd) ? `$${usd}` : `$${usd.toFixed(2)}`;
}

/** "2026-12-01" → "12월 1일부터"(영어는 "since 12/1"). 없으면 "시작 날짜 모름" */
function sinceLabel(startedOn: string | undefined): string {
  const match = startedOn === undefined ? null : /^\d{4}-(\d{2})-(\d{2})$/.exec(startedOn);
  if (match === null) return t("costSinceUnknown");
  return t("costSince", { month: Number(match[1]), day: Number(match[2]) });
}

/** ISO 시각 → 지역 시각 "HH:MM" */
function timeLabel(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

/** 확정 기준 시각: 오늘이면 "HH:MM", 아니면 "12/17 HH:MM" */
function confirmedUntilLabel(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime()) || date.toDateString() === new Date().toDateString()) return timeLabel(iso);
  return `${date.getMonth() + 1}/${date.getDate()} ${timeLabel(iso)}`;
}

/** 오늘·이번 달 금액: 모두 확정이면 "$X", 섞였으면 "확정 $X (…까지) + ≈ $Y", 확정이 없으면 "≈ $Y" */
function periodAmount(period: PeriodCost): string {
  if (isFullyConfirmed(period)) return formatUsd(period.usd);
  const { confirmedUsd, confirmedUntil, estimatedUsd } = period;
  if (confirmedUsd === undefined || confirmedUntil === undefined || estimatedUsd === undefined) {
    return formatApproxUsd(period.usd);
  }
  return t("costConfirmedPlus", {
    confirmed: formatUsd(confirmedUsd),
    until: confirmedUntilLabel(confirmedUntil),
    estimated: formatApproxUsd(estimatedUsd),
  });
}

/** 동기화가 정상이 아닐 때의 안내와 "설정"이 여는 관리 창 화면. 실패 이유는 비용 설정 화면에 있다 */
const SYNC_NOTICE = {
  disabled: { message: "costSyncNeedsAdmin", section: "settings:keys" },
  needsKeyChoice: { message: "syncNeedsKey", section: "settings:keys" },
  failed: { message: "costSyncFailed", section: "settings:cost" },
} as const satisfies Record<Exclude<CostSyncState, "ok">, { message: string; section: ManageSection }>;

function SyncNotice({ state, onOpen }: { state: CostSyncState; onOpen(section: ManageSection): void }) {
  if (state === "ok") return null;
  const { message, section } = SYNC_NOTICE[state];
  return (
    <p className="cost-dim">
      <span>{t(message)}</span>{" "}
      <button type="button" className="cost-settings" onClick={() => onOpen(section)}>{t("costOpenSettings")}</button>
    </p>
  );
}

function approxTitle(approx: CostApprox | undefined): { title?: string } {
  return approx === undefined ? {} : { title: t(APPROX_TITLE[approx]) };
}

function purposeName(purpose: string): string {
  return purpose in PURPOSE_NAME ? t(PURPOSE_NAME[purpose as PersonaPurpose]) : purpose;
}

/** 턴 줄 하나와 그 아래 인격 호출 묶음. 모델이 여럿이거나 인격 호출이 있으면 펼칠 수 있다 */
function TurnRow({ row }: { row: CostRow }) {
  const [modelsOpen, setModelsOpen] = useState(false);
  const [personaOpen, setPersonaOpen] = useState(false);
  const sent = row.models.reduce((sum, m) => sum + m.sent, 0);
  const received = row.models.reduce((sum, m) => sum + m.received, 0);
  const single = row.models.length === 1 ? row.models[0] : undefined;

  return (
    <li>
      <div className="side-row cost-turn" data-testid="cost-turn" {...approxTitle(row.approx)}>
        <span className="side-row-meta">{timeLabel(row.at)}</span>
        {row.models.length === 0 ? (
          <span className="cost-model">-</span>
        ) : single !== undefined ? (
          <span className="cost-model">{single.model}</span>
        ) : (
          <button type="button" className="cost-toggle" aria-expanded={modelsOpen} onClick={() => setModelsOpen((open) => !open)}>
            <span className="tree-twisty" aria-hidden="true">{modelsOpen ? "⌄" : "›"}</span>
            {t("costModels", { count: row.models.length })}
          </button>
        )}
        <span className="side-row-meta">{t("costSent", { count: formatTokens(sent) })}</span>
        <span className="side-row-meta">{t("costReceived", { count: formatTokens(received) })}</span>
        <span className="cost-usd">{formatApproxUsd(row.usd)}</span>
      </div>
      {row.models.length > 1 && modelsOpen && row.models.map((m) => (
        <div key={m.model} className="side-row cost-sub" {...approxTitle(m.approx)}>
          <span className="cost-model">{m.model}</span>
          <span className="side-row-meta">{t("costSent", { count: formatTokens(m.sent) })}</span>
          <span className="side-row-meta">{t("costReceived", { count: formatTokens(m.received) })}</span>
          <span className="cost-usd">{formatApproxUsd(m.usd)}</span>
        </div>
      ))}
      {row.persona !== undefined && (
        <>
          <button type="button" className="side-row cost-persona" aria-expanded={personaOpen} onClick={() => setPersonaOpen((open) => !open)}>
            <span className="tree-twisty" aria-hidden="true">{personaOpen ? "⌄" : "›"}</span>
            {t("costPersonaGroup", { count: row.persona.count, amount: formatApproxUsd(row.persona.usd) })}
          </button>
          {personaOpen && row.persona.byPurpose.map((p) => (
            <div key={p.purpose} className="side-row cost-sub">
              {t("costPurposeCount", { name: purposeName(p.purpose), count: p.count, amount: formatApproxUsd(p.usd) })}
            </div>
          ))}
        </>
      )}
    </li>
  );
}

/** 비용 탭: 이 세션·오늘·이번 달, 잔액과 시작 잔액 바꾸기, 턴별 목록. 열릴 때와 refreshKey가 바뀔 때 집계를 부른다 */
export function CostTab({ api, refreshKey }: CostTabProps) {
  const [detail, setDetail] = useState<CostDetail | undefined>(undefined);
  const [loadFailed, setLoadFailed] = useState(false);
  const [editing, setEditing] = useState(false);
  const [openFailed, setOpenFailed] = useState(false);
  const openSettings = (section: ManageSection): void => {
    setOpenFailed(false);
    api.openManage(section).catch(() => setOpenFailed(true));
  };
  /** 마지막 요청 번호. 늦게 온 옛 응답이 새 응답을 덮지 않게 */
  const requestId = useRef(0);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    const id = ++requestId.current;
    api.costDetail().then(
      (next) => {
        if (id !== requestId.current) return;
        setDetail(next);
        setLoadFailed(false);
      },
      () => { if (id === requestId.current) setLoadFailed(true); },
    );
  }, [api, refreshKey, reloadKey]);

  return (
    <div className="side-cost">
      {loadFailed && <p className="side-notice">{t("costLoadFailed")}</p>}
      {detail === undefined ? (
        loadFailed ? null : <p className="side-empty">{t("costLoading")}</p>
      ) : (
        <>
          {detail.readFailed && <p className="side-notice">{t("costReadFailed")}</p>}
          <section className="side-section cost-totals">
            <p className="cost-total">{t("costSession", { amount: formatApproxUsd(detail.sessionUsd) })}</p>
            <p className="cost-total">{t("costToday", { amount: periodAmount(detail.today) })}</p>
            <p className="cost-total">{t("costMonth", { amount: periodAmount(detail.month) })}</p>
            <SyncNotice state={detail.syncState} onOpen={openSettings} />
            {openFailed && <p className="side-notice">{t("costSettingsOpenFailed")}</p>}
          </section>
          <section className="side-section">
            <h3 className="side-section-title">{t("costBalanceTitle")}</h3>
            <p className="cost-total">
              {t("costRemaining", {
                amount: formatBalance(detail.remainingUsd, detail.remainingConfirmed),
                start: plainUsd(detail.startingCreditUsd),
                since: sinceLabel(detail.startedOn),
              })}
            </p>
            {editing ? (
              <StartingCreditSheet
                onSave={(usd) => api.setStartingCredit(usd)}
                onSaved={() => { setEditing(false); setReloadKey((key) => key + 1); }}
                onCancel={() => setEditing(false)} />
            ) : (
              <button type="button" className="cost-change" onClick={() => setEditing(true)}>{t("creditChange")}</button>
            )}
          </section>
          <section className="side-section" data-testid="cost-turns">
            <h3 className="side-section-title">{t("costTurnsTitle")}</h3>
            {detail.rows.length === 0 ? (
              <p className="side-empty">{t("sideEmpty")}</p>
            ) : (
              <ul className="side-list">
                {detail.rows.map((row, index) => <TurnRow key={`${row.at}-${index}`} row={row} />)}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}
