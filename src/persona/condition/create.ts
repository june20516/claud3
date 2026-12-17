import { access } from "node:fs/promises";
import { ModelCallError } from "../../harness/model/client.js";
import type { ModelClient } from "../../harness/model/client.js";
import { askOne, errorReason, linkedAbortController } from "../create.js";
import type { PersonaCreateIo } from "../create.js";
import { isRecord } from "../guards.js";
import type { PersonaProfile } from "../profile.js";
import { DIRECTIONS, isValidPersonaName } from "../profile.js";
import { DIRECTION_LABELS } from "../prompt.js";
import { loadProfile, personasDir } from "../store.js";
import { SHEET_TIMEOUT_MS } from "../tuning.js";
import { CONDITION_SHEET_PART_SCHEMAS, validateConditionSheetDraft } from "./sheet.js";
import type { ConditionSheet, ConditionSheetDraft, WeekdayKey } from "./sheet.js";
import { conditionSheetPath, deleteConditionState, saveConditionSheet } from "./store.js";

export interface ConditionCreateDeps {
  modelClient: ModelClient;
  onCost: (usd: number) => void;
  clock: () => Date;
  /** 인격 디렉터리. 기본값은 personasDir(). */
  dir?: string;
  /** 시트를 저장하고 상태 파일을 지운 뒤 부르고 끝날 때까지 기다린다(지금 켜진 인격이면 런타임에 반영). */
  onSaved?: (sheet: ConditionSheet) => Promise<void>;
}

const SHEET_MODEL = "claude-haiku-5-5";
/** 시트 초안 한 번의 출력 토큰 한도 */
const SHEET_MAX_TOKENS = 4096;
/** 첫 생성과 검증 실패 뒤 다시 요청 한 번. */
const GENERATION_ATTEMPTS = 2;
const CANCELLED = "컨디션 시트 만들기를 취소했어요";
const TIMEOUT_REASON = `시간 초과(${SHEET_TIMEOUT_MS / 1000}초)`;
const SAVE = "저장";
const REGENERATE = "다시 만들기";
const CANCEL = "취소";
const OVERWRITE = "덮어쓰기";
const WEEKDAY_NAMES = ["일", "월", "화", "수", "목", "금", "토"] as const;

const RULES = [
  "성격에 맞는 하루 리듬(daily)과 계절 선호(seasons)를 정하고, 인격다운 드문 사건(rareEvents)을 1~3개 만든다.",
  "효과는 범위 안에서 작게 쓴다. baseline은 축마다 −40~40, stressGain·dopamineGain은 0.5~2.",
  "효과마다 baseline·stressGain·dopamineGain 세 값을 항상 모두 쓴다. 영향 없는 값은 baseline 0, 배율 1로 쓴다.",
  "dailyChance는 0~0.2, overworkFactor는 0~5, durationDays는 1~7일 [최소, 최대]다.",
  "연휴 날짜는 만들지 말고 holidays(eve·day·after)에 효과만 쓴다. 필요 없는 항목은 비운다.",
  "daily의 시간은 HH:MM이고 start와 end가 같으면 안 된다. weekdays의 키는 0(일)~6(토)이다.",
];

export function buildSheetPrompt(profile: PersonaProfile, request?: string): string {
  const { workHours } = profile;
  const lines = [
    "아래 인격의 하루 컨디션 시트를 JSON으로 만들어라. 컨디션은 기분의 기준점과 증가 배율을 바꾸는 배경 요인이다.",
    `이름: ${profile.name} (${profile.displayName})`,
    `소개: ${profile.summary}`,
    `관계: ${profile.relationship}`,
    `민감도: stress ${profile.sensitivity.stress}, dopamine ${profile.sensitivity.dopamine} (1~5)`,
    `업무 시간: ${workHours === null ? "없음" : `${workHours.start}~${workHours.end}, 요일 ${workHours.days.join(",")}`}`,
    `평소 성향: ${profile.directions.calm.normal.tendency}`,
    ...DIRECTIONS.map((direction) => `${DIRECTION_LABELS[direction]}(${direction}) 성향: ${profile.directions[direction].normal.tendency}`),
    "작성 지침:",
    ...RULES.map((rule) => `- ${rule}`),
  ];
  if (request !== undefined) {
    lines.push(`사용자 요청: ${request}`);
  }
  return lines.join("\n");
}

function holidayText(holidays: ConditionSheetDraft["holidays"]): string | undefined {
  const parts = [holidays.eve && "전날", holidays.day && "당일", holidays.after && "다음 날"].filter(Boolean);
  return parts.length === 0 ? undefined : parts.join("·");
}

/** 사람이 읽는 요약. 항목이 있는 것만 한 줄씩 낸다. */
export function summarizeSheet(sheet: ConditionSheetDraft): string {
  const weekdays = WEEKDAY_NAMES.filter((_, day) => sheet.weekdays[String(day) as WeekdayKey] !== undefined);
  const holidays = holidayText(sheet.holidays);
  const lines = [
    sheet.daily.length > 0 && `시간대: ${sheet.daily.map(({ start, end }) => `${start}~${end}`).join(", ")}`,
    weekdays.length > 0 && `요일: ${weekdays.join("·")}`,
    sheet.seasons.length > 0 && `계절: ${sheet.seasons.map(({ months }) => `${months.join("·")}월`).join(", ")}`,
    holidays !== undefined && `연휴: ${holidays}`,
    ...sheet.rareEvents.map((event) => {
      const [min, max] = event.durationDays;
      const days = min === max ? `${min}일` : `${min}~${max}일`;
      return `- ${event.label}: 하루 ${Math.round(event.dailyChance * 100)}%, ${days}, 무리하면 최대 ${1 + event.overworkFactor}배`;
    }),
  ];
  return lines.filter((line): line is string => typeof line === "string").join("\n");
}

type DraftResult = { ok: true; draft: ConditionSheetDraft } | { ok: false; reason: string };

/** 부분 호출이 SHEET_TIMEOUT_MS를 넘겨 끊긴 경우(사용자 취소·일반 실패와 구분해 시간 초과 문구를 내려고 따로 둔다) */
class SheetTimeoutError extends Error {}

/** 시트 부분 하나를 묻는다. 시간 제한은 호출마다 따로 적용하고, 사용자 취소(signal)는 그대로 잇는다. */
async function askPart(
  deps: ConditionCreateDeps,
  part: (typeof CONDITION_SHEET_PART_SCHEMAS)[number],
  base: string,
  signal: AbortSignal,
): Promise<unknown> {
  const abortController = linkedAbortController(signal);
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    abortController.abort();
  }, SHEET_TIMEOUT_MS);
  try {
    const { value, costUsd } = await deps.modelClient.structured({
      model: SHEET_MODEL,
      prompt: `${base}\n이번에는 ${part.label} 만든다.`,
      schema: part.schema,
      maxTokens: SHEET_MAX_TOKENS,
      purpose: "conditionSheet",
      signal: abortController.signal,
    });
    deps.onCost(costUsd);
    return value;
  } catch (error) {
    throw timedOut ? new SheetTimeoutError() : error;
  } finally {
    clearTimeout(timer);
  }
}

/** Haiku로 초안을 만든다. 검증에 실패하면 한 번 더 요청한다. 비용은 호출마다 기록한다. */
async function generateDraft(prompt: string, deps: ConditionCreateDeps, signal: AbortSignal): Promise<DraftResult> {
  let reason = "";
  for (let attempt = 0; attempt < GENERATION_ATTEMPTS; attempt += 1) {
    try {
      // API가 한 schema로는 받지 않아(문법 크기 제한) 부분마다 따로 묻고 필드를 합친다.
      const base = reason === "" ? prompt : `${prompt}\n이전 출력의 문제: ${reason}`;
      const merged: Record<string, unknown> = {};
      for (const part of CONDITION_SHEET_PART_SCHEMAS) {
        const value = await askPart(deps, part, base, signal);
        if (isRecord(value)) Object.assign(merged, value);
      }
      const validation = validateConditionSheetDraft(merged);
      if (validation.ok) {
        return { ok: true, draft: validation.value };
      }
      reason = validation.issues[0] ?? "형식이 올바르지 않습니다";
    } catch (error) {
      if (error instanceof ModelCallError) {
        deps.onCost(error.costUsd);
      }
      return { ok: false, reason: error instanceof SheetTimeoutError ? TIMEOUT_REASON : errorReason(error) };
    }
  }
  return { ok: false, reason };
}

async function fileExists(file: string): Promise<boolean> {
  return access(file).then(
    () => true,
    () => false,
  );
}

/** spec 4.9: 인격 읽기 → 초안 생성·검증 → 요약 → 저장·다시 만들기·취소 → 덮어쓰기 확인 → 저장. */
export async function createConditionSheet(name: string, io: PersonaCreateIo, deps: ConditionCreateDeps): Promise<void> {
  const dir = deps.dir ?? personasDir();
  const loaded = isValidPersonaName(name) ? await loadProfile(name, dir) : undefined;
  if (loaded === undefined || (!loaded.ok && loaded.reason === "missing")) {
    io.print(`인격 "${name}"을 찾을 수 없어요.`);
    return;
  }
  if (!loaded.ok) {
    io.print(`인격 "${name}"을 읽지 못했어요: ${loaded.issues[0]?.message ?? "형식이 올바르지 않습니다"}`);
    return;
  }
  const cancel = (): void => io.print(CANCELLED);

  let request: string | undefined;
  for (;;) {
    const result = await generateDraft(buildSheetPrompt(loaded.profile, request), deps, io.signal);
    if (io.signal.aborted) {
      cancel();
      return;
    }
    if (!result.ok) {
      io.print(`시트 초안을 만들지 못했어요: ${result.reason}`);
      return;
    }
    io.print(`컨디션 시트 초안\n${summarizeSheet(result.draft)}`);
    const choice = await askOne(io, "컨디션 시트", "이 시트를 저장할까요?", [SAVE, REGENERATE, CANCEL]);
    if (choice === undefined || choice === CANCEL || io.signal.aborted) {
      cancel();
      return;
    }
    if (choice !== SAVE) {
      // 고른 label이 아닌 답은 다시 만들기 요청 문구다. 공백뿐이면 요청 없이 다시 만든다.
      request = choice === REGENERATE || choice.trim() === "" ? undefined : choice.trim();
      continue;
    }
    const file = conditionSheetPath(name, dir);
    if (await fileExists(file)) {
      const overwrite = await askOne(io, "덮어쓰기", "이미 있는 시트를 덮어쓸까요?", [OVERWRITE, CANCEL]);
      if (overwrite !== OVERWRITE) {
        cancel();
        return;
      }
    }
    const sheet: ConditionSheet = { version: 1, persona: name, createdAt: deps.clock().toISOString(), ...result.draft };
    const savedPath = await saveConditionSheet(sheet, dir);
    try {
      await deleteConditionState(name, dir);
    } catch (error) {
      io.print(`컨디션 상태 파일을 지우지 못했어요: ${errorReason(error)}`);
    }
    // 런타임은 진행 중인 hook 뒤에 시트를 바꾸고 초기 상태를 저장하므로, 지운 뒤 옛 상태가 다시 쓰여도 덮인다.
    try {
      await deps.onSaved?.(sheet);
    } catch (error) {
      io.print(`런타임 반영 실패: ${errorReason(error)}`);
    }
    io.print(`컨디션 시트를 저장했어요: ${savedPath}`);
    return;
  }
}
