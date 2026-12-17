import { ModelCallError } from "../../harness/model/client.js";
import type { ModelClient } from "../../harness/model/client.js";
import { isRecord } from "../guards.js";
import type { Experience } from "../memory/experience.js";
import type { PersonaProfile } from "../profile.js";
import { formatMemoryDate } from "../prompt.js";
import { PROPOSAL_MAX_TOKENS, PROPOSAL_MODEL } from "../relationship/proposal.js";
import { sliceChars } from "../text.js";
import {
  GROWTH_DRAFT_MEMORIES,
  GROWTH_EVIDENCE_MAX,
  GROWTH_NOTE_MAX,
  GROWTH_RECENT_HISTORY,
  PROPOSAL_TIMEOUT_MS,
} from "../tuning.js";
import { LIST_PATHS, TEXT_PATHS, describeItem, describeOp, pathLabel, readList, readText } from "./changes.js";
import type { GrowthFile } from "./ledger.js";
import type { GrowthRules } from "./rules.js";

const DAY_MS = 24 * 60 * 60 * 1000;

// ---- 조건 ----

function timeOf(at: string): number {
  return Date.parse(at);
}

/** lastCheckedAt 이후(null이면 전체) 기억의 중요도 합. */
export function draftWeight(file: GrowthFile, experiences: readonly Experience[]): number {
  const since = file.lastCheckedAt === null ? Number.NEGATIVE_INFINITY : timeOf(file.lastCheckedAt);
  return experiences.filter((item) => timeOf(item.at) > since).reduce((sum, item) => sum + item.importance, 0);
}

/** 초안이 없고, 새 기억이 충분하고, 마지막 결정 뒤 충분히 지났을 때만 초안을 만든다. */
export function shouldDraft(
  file: GrowthFile,
  rules: GrowthRules,
  experiences: readonly Experience[],
  now: Date,
): boolean {
  if (file.draft !== null) return false;
  if (draftWeight(file, experiences) < rules.minWeight) return false;
  if (file.lastDecisionAt === null) return true;
  return now.getTime() - timeOf(file.lastDecisionAt) >= rules.minDays * DAY_MS;
}

// ---- 입력 ----

/** since 이후 기억을 중요도 내림차순, 같으면 최근 순으로 최대 GROWTH_DRAFT_MEMORIES개. */
export function selectDraftMemories(experiences: readonly Experience[], since: string | null): Experience[] {
  const sinceTime = since === null ? Number.NEGATIVE_INFINITY : timeOf(since);
  return experiences
    .filter((item) => timeOf(item.at) > sinceTime)
    .sort((a, b) => b.importance - a.importance || timeOf(b.at) - timeOf(a.at))
    .slice(0, GROWTH_DRAFT_MEMORIES);
}

/**
 * 최근 승인(되돌린 묶음 제외)·거절·철회를 시각순으로 섞어 마지막 GROWTH_RECENT_HISTORY개를 오래된 것부터 낸다.
 * 이력의 approved 이벤트는 묶음에서 이미 세므로 쓰지 않는다.
 */
export function recentHistoryLines(file: GrowthFile): string[] {
  const entries = [
    ...file.changes
      .filter((change) => change.revertedAt === undefined)
      .map((change) => ({
        at: change.approvedAt,
        kind: "승인",
        content: `${change.message} — ${change.ops.map(describeOp).join(" / ")}`,
      })),
    ...file.history
      .filter((event) => event.kind === "declined" || event.kind === "withdrawn")
      .map((event) => ({
        at: event.at,
        kind: event.kind === "declined" ? "거절" : "철회",
        content: event.detail ?? "(내용 없음)",
      })),
  ];
  return entries
    .sort((a, b) => timeOf(a.at) - timeOf(b.at))
    .slice(-GROWTH_RECENT_HISTORY)
    .map((entry) => `${formatMemoryDate(entry.at)} ${entry.kind}: ${entry.content}`);
}

export interface GrowthDraftInput {
  profile: PersonaProfile;
  memories: readonly Experience[];
  stageText: string | null;
  recent: string[];
  maxOps: number;
}

// ---- 프롬프트 ----

function fieldLines(profile: PersonaProfile): string[] {
  return [
    ...TEXT_PATHS.map((path) => `- ${pathLabel(path)} (${path}): ${readText(profile, path)}`),
    ...LIST_PATHS.map((path) => {
      const items = readList(profile, path);
      const value = items.length > 0 ? items.map(describeItem).join(" / ") : "(없음)";
      return `- ${pathLabel(path)} (${path}): ${value}`;
    }),
  ];
}

export function buildGrowthDraftPrompt(input: GrowthDraftInput): string {
  const { profile, memories } = input;
  const memoryLines =
    memories.length > 0
      ? memories.map((item) => `- [${item.id}] ${formatMemoryDate(item.at)} ${item.summary} (${item.feeling})`)
      : ["- (없음)"];
  const recentLines = input.recent.length > 0 ? input.recent.map((line) => `- ${line}`) : ["- (없음)"];
  const lines = [
    `인격 "${profile.displayName}"이(가) 사용자와 함께한 경험으로 조금 달라졌는지 살펴 주세요.`,
    "",
    "바꿀 수 있는 필드(지금 값):",
    ...fieldLines(profile),
  ];
  if (input.stageText !== null) lines.push("", `지금의 관계: ${input.stageText}`);
  lines.push(
    "",
    "함께 쌓인 기억:",
    ...memoryLines,
    "",
    "최근 이력:",
    ...recentLines,
    "",
    "지침:",
    "- 바꿀 것이 없으면 change를 false로 하고 ops를 비운다.",
    "- 기억이 분명히 보여 주는 변화만 낸다. 추측하거나 지어내지 않는다.",
    "- 최근에 거절·철회된 방향은 다시 내지 않는다.",
    `- 연산은 최대 ${input.maxOps}개.`,
    `- note는 ${profile.displayName}의 시점에서 ${GROWTH_NOTE_MAX}자 이내로, 무엇이 왜 달라졌는지 쓴다.`,
    `- evidence에는 위 기억의 id만 최대 ${GROWTH_EVIDENCE_MAX}개 적는다.`,
    `- 허용 경로: ${[...TEXT_PATHS, ...LIST_PATHS].join(", ")}`,
    "- 연산 형식: `set`은 `after`만(소개·성향 문장 전체를 새 값으로), `add`/`remove`는 `item`(목록 항목 하나).",
  );
  return lines.join("\n");
}

// ---- 출력 ----

export const GROWTH_DRAFT_SCHEMA = {
  type: "object",
  properties: {
    change: { type: "boolean" },
    note: { type: "string" },
    ops: {
      type: "array",
      items: {
        type: "object",
        properties: {
          op: { type: "string", enum: ["set", "add", "remove"] },
          path: { type: "string" },
          after: { type: "string" },
          // 목록 항목: 문장, 반응, 예시 중 하나(경로에 맞는 형식인지는 검증 단계가 본다). 빈 schema는 API가 받지 않는다.
          item: {
            anyOf: [
              { type: "string" },
              {
                type: "object",
                properties: {
                  keywords: { type: "array", items: { type: "string" } },
                  stress: { type: "integer" },
                  dopamine: { type: "integer" },
                  note: { type: "string" },
                },
                required: ["keywords", "stress", "dopamine", "note"],
              },
              {
                type: "object",
                properties: { line: { type: "string" }, action: { type: "string" } },
                required: ["line", "action"],
              },
            ],
          },
        },
        required: ["op", "path"],
      },
    },
    evidence: { type: "array", maxItems: GROWTH_EVIDENCE_MAX, items: { type: "string" } },
  },
  required: ["change", "note", "ops", "evidence"],
} as const;

export interface GrowthDraftOutput {
  change: boolean;
  note: string;
  ops: unknown[];
  evidence: string[];
}

export function parseGrowthDraft(output: unknown): GrowthDraftOutput | undefined {
  if (!isRecord(output) || typeof output.change !== "boolean" || typeof output.note !== "string") return undefined;
  return {
    change: output.change,
    note: sliceChars(output.note.trim(), GROWTH_NOTE_MAX).trimEnd(),
    ops: Array.isArray(output.ops) ? output.ops : [],
    evidence: Array.isArray(output.evidence)
      ? output.evidence.filter((item): item is string => typeof item === "string").slice(0, GROWTH_EVIDENCE_MAX)
      : [],
  };
}

/** 실패하면 던진다. signal이 abort되면 호출을 중단한다. */
export type GrowthDraftModel = (input: GrowthDraftInput, signal?: AbortSignal) => Promise<GrowthDraftOutput>;

/**
 * Haiku 구조화 호출. PROPOSAL_TIMEOUT_MS가 지나거나 signal이 abort되면 중단한다.
 * 비용은 성공·실패 모두 알린다.
 */
export function createGrowthDraftModel(
  modelClient: ModelClient,
  onCost: (usd: number) => void,
): GrowthDraftModel {
  return async (input, signal) => {
    const abortController = new AbortController();
    const abort = () => abortController.abort();
    const timer = setTimeout(abort, PROPOSAL_TIMEOUT_MS);
    if (signal?.aborted) abort();
    signal?.addEventListener("abort", abort, { once: true });
    try {
      const result = await modelClient.structured({
        model: PROPOSAL_MODEL,
        prompt: buildGrowthDraftPrompt(input),
        schema: GROWTH_DRAFT_SCHEMA,
        maxTokens: PROPOSAL_MAX_TOKENS,
        purpose: "growthDraft",
        signal: abortController.signal,
      });
      onCost(result.costUsd);
      const draft = parseGrowthDraft(result.value);
      if (draft === undefined) throw new Error("성장 초안 형식이 맞지 않습니다");
      return draft;
    } catch (error) {
      if (error instanceof ModelCallError) onCost(error.costUsd);
      throw error;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    }
  };
}
