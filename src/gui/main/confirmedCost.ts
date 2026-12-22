import type { UsageCall } from "../../usageLog.js";
import type { PeriodCost } from "../shared/ipc.js";
import type { ConfirmedFile } from "./costSync.js";

export type { PeriodCost };

const HOUR_MS = 60 * 60 * 1000;

function floorHour(ms: number): number {
  return Math.floor(ms / HOUR_MS) * HOUR_MS;
}

/**
 * 기간 `[from, to)`의 금액(spec D8·D23). 확정 묶음은 기간 안이자 받은 범위(`coveredFrom`) 안에 통째로
 * 들어 있고 끝이 기준 시각(`refreshedAt`을 UTC 정각으로 내린 값) 이하인 시간 묶음이다. 그 밖의 호출 기록은 추정으로 센다.
 * 그래서 기간 경계가 정각이 아니면 걸친 묶음은 확정에서 빠지고 그 시간의 호출이 추정에 들어가며,
 * 확정 묶음에 행이 없으면 0으로 보고 그 시간의 호출을 더하지 않는다.
 * 확정이 없거나 기준 시각이 기간·받은 범위 시작 앞이면 `usd`만 낸다.
 */
export function periodCost(params: { from: Date; to: Date; calls: UsageCall[]; confirmed?: ConfirmedFile }): PeriodCost {
  const from = params.from.getTime();
  const to = params.to.getTime();
  const inPeriod = (ms: number) => ms >= from && ms < to;
  const callsInPeriod = params.calls.filter((call) => inPeriod(new Date(call.at).getTime()));

  const refreshed = params.confirmed ? Date.parse(params.confirmed.refreshedAt) : Number.NaN;
  const coveredFrom = params.confirmed ? Date.parse(params.confirmed.coveredFrom) : Number.NaN;
  const cutoff = floorHour(refreshed);
  const confirmedFrom = Math.max(from, coveredFrom);
  if (!params.confirmed || Number.isNaN(refreshed) || Number.isNaN(coveredFrom) || cutoff <= confirmedFrom) {
    return { usd: sumUsd(callsInPeriod) };
  }

  const confirmedUntil = Math.min(cutoff, to);
  const isConfirmedHour = (hourStart: number) => hourStart >= confirmedFrom && hourStart + HOUR_MS <= confirmedUntil;

  let confirmedUsd = 0;
  for (const [hour, usd] of Object.entries(params.confirmed.hours)) {
    if (isConfirmedHour(Date.parse(hour))) confirmedUsd += usd;
  }
  const estimatedUsd = sumUsd(callsInPeriod.filter((call) => !isConfirmedHour(floorHour(new Date(call.at).getTime()))));
  return {
    usd: confirmedUsd + estimatedUsd,
    confirmedUsd,
    confirmedUntil: new Date(cutoff).toISOString(),
    estimatedUsd,
  };
}

function sumUsd(calls: UsageCall[]): number {
  return calls.reduce((total, call) => total + call.usd, 0);
}
