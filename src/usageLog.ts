import { appendFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { UsageByModel } from "./harness/events.js";
import type { CostApprox } from "./harness/pricing.js";
import type { PersonaPurpose } from "./harness/model/client.js";
import { addUsage } from "./usageStore.js";

export type UsageKind = "turn" | "persona" | "personaResearch" | "rulebookMerge";

export interface UsageCall {
  at: string;
  sessionId?: string;
  kind: UsageKind;
  purpose?: PersonaPurpose;
  models: UsageByModel;
  usd: number;
  /** 기록할 때의 가격표로 낸 모델별 금액(웹 검색 포함). 옛 줄에는 없다 */
  modelUsd?: Record<string, number>;
  approx?: CostApprox;
}

const KINDS: readonly string[] = ["turn", "persona", "personaResearch", "rulebookMerge"];
const PURPOSES: readonly string[] = [
  "toneJudge",
  "reactionJudge",
  "memoryRecord",
  "stageProposal",
  "growthDraft",
  "conditionSheet",
  "personaGenerate",
];
const APPROXES: readonly string[] = ["family", "maxPrice", "noResponse"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function parseModels(value: unknown): UsageByModel | undefined {
  if (!isRecord(value)) return undefined;
  const models: UsageByModel = {};
  for (const [model, usage] of Object.entries(value)) {
    if (!isRecord(usage)) return undefined;
    const { input, cacheRead, cacheWrite, output, webSearchRequests } = usage;
    if (
      !isNumber(input) ||
      !isNumber(cacheRead) ||
      !isNumber(cacheWrite) ||
      !isNumber(output) ||
      !isNumber(webSearchRequests)
    ) {
      return undefined;
    }
    models[model] = { input, cacheRead, cacheWrite, output, webSearchRequests };
  }
  return models;
}

/** 숫자가 아닌 값의 키는 버린다. 남는 것이 없으면 undefined */
function parseModelUsd(value: unknown): Record<string, number> | undefined {
  if (!isRecord(value)) return undefined;
  const entries = Object.entries(value).filter((entry): entry is [string, number] => isNumber(entry[1]));
  return entries.length === 0 ? undefined : Object.fromEntries(entries);
}

function parseCall(value: unknown): UsageCall | undefined {
  if (!isRecord(value)) return undefined;
  const { at, sessionId, kind, purpose, models, usd, approx } = value;
  if (typeof at !== "string" || typeof kind !== "string" || !KINDS.includes(kind) || !isNumber(usd)) {
    return undefined;
  }
  const parsedModels = parseModels(models);
  if (!parsedModels) return undefined;
  const call: UsageCall = { at, kind: kind as UsageKind, models: parsedModels, usd };
  const modelUsd = parseModelUsd(value.modelUsd);
  if (modelUsd) call.modelUsd = modelUsd;
  if (sessionId !== undefined) {
    if (typeof sessionId !== "string") return undefined;
    call.sessionId = sessionId;
  }
  if (purpose !== undefined) {
    if (typeof purpose !== "string" || !PURPOSES.includes(purpose)) return undefined;
    call.purpose = purpose as PersonaPurpose;
  }
  if (approx !== undefined) {
    if (typeof approx !== "string" || !APPROXES.includes(approx)) return undefined;
    call.approx = approx as CostApprox;
  }
  return call;
}

/** `<dir>/usage/YYYY-MM.jsonl` (로컬 달) */
export function usageLogPath(dir: string, date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  return join(dir, "usage", `${date.getFullYear()}-${month}.jsonl`);
}

/** 줄을 하나씩 이어 붙이는 쓰기는 한 줄로 세워 섞이지 않게 한다. */
let appendQueue: Promise<unknown> = Promise.resolve();

export function appendUsageCall(call: UsageCall, dir: string): Promise<void> {
  const write = async (): Promise<void> => {
    const at = new Date(call.at);
    const path = usageLogPath(dir, Number.isNaN(at.getTime()) ? new Date() : at);
    await mkdir(join(dir, "usage"), { recursive: true });
    await appendFile(path, `${JSON.stringify(call)}\n`, "utf8");
  };
  const run = appendQueue.then(write, write);
  appendQueue = run.catch(() => undefined);
  return run;
}

/**
 * 줄 단위로 읽는다. `consumed`는 끝까지 읽은 완전한 줄의 바이트 수다.
 * `\n`으로 끝나지 않은 마지막 줄은 쓰는 중으로 보고 넣지 않으며 경고하지 않는다.
 */
export function parseUsageLines(
  text: string,
  onBroken: () => void,
): { calls: UsageCall[]; consumed: number } {
  const calls: UsageCall[] = [];
  const lastNewline = text.lastIndexOf("\n");
  if (lastNewline < 0) return { calls, consumed: 0 };
  const complete = text.slice(0, lastNewline + 1);
  for (const line of complete.split("\n")) {
    if (line.trim() === "") continue;
    let parsed: UsageCall | undefined;
    try {
      parsed = parseCall(JSON.parse(line) as unknown);
    } catch {
      parsed = undefined;
    }
    if (parsed) {
      calls.push(parsed);
    } else {
      onBroken();
    }
  }
  return { calls, consumed: Buffer.byteLength(complete) };
}

const listeners = new Set<(call: UsageCall) => void>();

/** 같은 프로세스에서 기록된 줄을 알린다. 돌려주는 함수로 구독을 끊는다. */
export function onUsageCall(listener: (call: UsageCall) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

let logWarned = false;

export function resetUsageLogWarningForTest(): void {
  logWarned = false;
}

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 호출 한 건을 로그에 쓰고 누적에도 더한다. 둘은 따로 시도하고 실패는 각각 경고한다. */
export async function recordCall(
  call: UsageCall,
  dir: string,
  onWarning: (message: string) => void,
): Promise<void> {
  try {
    await appendUsageCall(call, dir);
    for (const listener of [...listeners]) {
      try {
        listener(call);
      } catch {
        // 구독자 예외가 기록을 막지 않게 한다.
      }
    }
  } catch (error) {
    if (!logWarned) {
      logWarned = true;
      onWarning(`비용 기록을 쓰지 못했습니다: ${reason(error)}`);
    }
  }
  try {
    await addUsage(call.usd, dir);
  } catch (error) {
    onWarning(`사용량을 기록하지 못했습니다: ${reason(error)}`);
  }
}
