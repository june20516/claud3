import type { Options } from "@anthropic-ai/claude-agent-sdk";
import { isRecord } from "../guards.js";
import type { Experience } from "../memory/experience.js";
import { OneShotQueryError, runStructuredQuery } from "../oneShot.js";
import type { OneShotQueryFn } from "../oneShot.js";
import type { PersonaProfile } from "../profile.js";
import { formatMemoryDate } from "../prompt.js";
import { sliceChars } from "../text.js";
import {
  PROPOSAL_BUDGET_USD,
  PROPOSAL_TIMEOUT_MS,
  STAGE_EVIDENCE_MAX,
  STAGE_PROPOSAL_MAX_FAILURES,
  STAGE_PROPOSAL_MEMORIES,
  STAGE_TEXT_MAX,
} from "../tuning.js";
import type { ApprovedStage, RelationshipFile, StageProposal } from "./ledger.js";

const PROPOSAL_MODEL = "claude-haiku-5-5";
/** 구조화 출력은 내부 도구 호출로 끝나므로 1턴으로는 모자랄 수 있다(기억 기록기와 같다). */
const PROPOSAL_MAX_TURNS = 3;

// ---- 단계 상태 도우미 (순수) ----

/** 그 단계 이하에서 가장 높은 확정. */
export function approvedFor(file: RelationshipFile, stage: number): ApprovedStage | undefined {
  return file.stages.approved
    .filter((item) => item.stage <= stage)
    .sort((a, b) => b.stage - a.stage)[0];
}

/** 시스템 append에 넣을 단계 서술. 0단계이거나 확정이 없으면 null. */
export function stageTextFor(file: RelationshipFile): string | null {
  const { stage } = file.snapshot;
  if (stage === 0) return null;
  return approvedFor(file, stage)?.text ?? null;
}

/**
 * 제안할 단계. 스냅샷 단계 그대로지만, 규칙의 단계 수가 줄어 그보다 높으면 단계 수까지만
 * (스냅샷 단계는 다음 갱신 때 줄어든 규칙으로 다시 정해진다).
 */
export function proposalTargetStage(file: RelationshipFile): number {
  return Math.min(file.snapshot.stage, file.snapshot.rules.stages.length);
}

function isApproved(file: RelationshipFile, stage: number): boolean {
  return approvedFor(file, stage)?.stage === stage;
}

/** 현재 단계 이하의 대기. 더 높은 단계 대기는 단계가 내려간 뒤 남은 낡은 것이다. */
export function hasFreshPending(file: RelationshipFile): boolean {
  const { pending } = file.stages;
  return pending !== null && pending.stage <= file.snapshot.stage;
}

/** 대상 단계가 확정되지 않았고, 현재 단계 이하 대기가 없고, 실패 한도도 남았을 때만 제안을 만든다. */
export function needsProposal(file: RelationshipFile): boolean {
  const target = proposalTargetStage(file);
  return (
    target > 0 &&
    !isApproved(file, target) &&
    !hasFreshPending(file) &&
    file.stages.proposalFailures < STAGE_PROPOSAL_MAX_FAILURES
  );
}

/**
 * 현재 단계 이하 대기가 없고 그 단계가 확정되지 않았을 때만 넣는다(낡은 높은 단계 대기는 바꾼다).
 * 아니면 같은 객체(다른 창이 먼저 넣었을 수 있다).
 */
export function withPending(file: RelationshipFile, proposal: StageProposal): RelationshipFile {
  if (hasFreshPending(file) || isApproved(file, proposal.stage)) return file;
  return { ...file, stages: { ...file.stages, pending: proposal, proposalFailures: 0 } };
}

export function replacePending(file: RelationshipFile, proposal: StageProposal): RelationshipFile {
  return { ...file, stages: { ...file.stages, pending: proposal, proposalFailures: 0 } };
}

/** 같은 단계 확정은 바꿔 넣고(단계 오름차순) 대기를 비운다. */
export function withApproved(file: RelationshipFile, proposal: StageProposal, now: Date): RelationshipFile {
  const approvedStage: ApprovedStage = {
    stage: proposal.stage,
    text: proposal.text,
    approvedAt: now.toISOString(),
    evidence: proposal.evidence,
  };
  const approved = [...file.stages.approved.filter((item) => item.stage !== proposal.stage), approvedStage].sort(
    (a, b) => a.stage - b.stage,
  );
  return { ...file, stages: { ...file.stages, approved, pending: null, proposalFailures: 0 } };
}

export function withProposalFailure(file: RelationshipFile): RelationshipFile {
  return { ...file, stages: { ...file.stages, proposalFailures: file.stages.proposalFailures + 1 } };
}

// ---- 제안 입력·프롬프트 ----

export interface StageProposalInput {
  profile: PersonaProfile;
  stage: number;
  previousText: string;
  memories: readonly Experience[];
  intimacy: number;
  trust: number;
  request: string | null;
}

/** since 이후 기억을 중요도 내림차순, 같으면 최근 순으로 최대 STAGE_PROPOSAL_MEMORIES개. */
export function selectProposalMemories(experiences: readonly Experience[], since: string | null): Experience[] {
  const sinceTime = since === null ? Number.NEGATIVE_INFINITY : Date.parse(since);
  return experiences
    .filter((item) => Date.parse(item.at) > sinceTime)
    .sort((a, b) => b.importance - a.importance || Date.parse(b.at) - Date.parse(a.at))
    .slice(0, STAGE_PROPOSAL_MEMORIES);
}

export function buildStageProposalInput(
  file: RelationshipFile,
  profile: PersonaProfile,
  experiences: readonly Experience[],
  stage: number,
  request: string | null,
): StageProposalInput {
  const previous = approvedFor(file, stage);
  return {
    profile,
    stage,
    previousText: previous?.text ?? profile.relationship,
    memories: selectProposalMemories(experiences, previous?.approvedAt ?? null),
    intimacy: file.snapshot.intimacy,
    trust: file.snapshot.trust,
    request,
  };
}

export function buildStageProposalPrompt(input: StageProposalInput): string {
  const { profile, memories } = input;
  const memoryLines =
    memories.length > 0
      ? memories.map((item) => `- ${formatMemoryDate(item.at)} ${item.summary} (${item.feeling})`)
      : ["- (없음)"];
  const lines = [
    `인격 "${profile.displayName}"과(와) 사용자 사이의 지금 관계를 서술해 주세요.`,
    "",
    `인격: ${profile.displayName} — ${profile.summary}`,
    `기본 관계: ${profile.relationship}`,
    `평소 태도: ${profile.directions.calm.normal.tendency}`,
    `현재 단계: ${input.stage}`,
    `친밀도 ${Math.floor(input.intimacy)}, 신뢰 ${Math.floor(input.trust)} (각 0~100)`,
    `이전 서술: ${input.previousText}`,
    "",
    "함께 쌓인 기억:",
    ...memoryLines,
  ];
  if (input.request !== null) lines.push("", `사용자 요청: ${input.request}`);
  lines.push(
    "",
    "지침:",
    `- ${profile.displayName}이(가) 사용자를 어떻게 대하는지, 둘 사이의 지금을 3인칭으로 두세 문장, ${STAGE_TEXT_MAX}자 이내로 쓴다.`,
    "- 위 기억 중 실제로 있었던 일을 근거로 삼는다. 없는 일을 지어내지 않는다.",
    "- 숫자를 쓰지 않는다.",
    `- evidence에는 근거 기억 요약 최대 ${STAGE_EVIDENCE_MAX}개를 적는다.`,
  );
  return lines.join("\n");
}

// ---- 출력 ----

export const STAGE_PROPOSAL_SCHEMA = {
  type: "object",
  properties: {
    text: { type: "string" },
    evidence: { type: "array", maxItems: STAGE_EVIDENCE_MAX, items: { type: "string" } },
  },
  required: ["text", "evidence"],
} as const;

export interface StageProposalDraft {
  text: string;
  evidence: string[];
}

export function parseStageProposal(output: unknown): StageProposalDraft | undefined {
  if (!isRecord(output) || typeof output.text !== "string") return undefined;
  const text = sliceChars(output.text.trim(), STAGE_TEXT_MAX).trimEnd();
  if (text === "") return undefined;
  const evidence = Array.isArray(output.evidence)
    ? output.evidence.filter((item): item is string => typeof item === "string" && item !== "").slice(0, STAGE_EVIDENCE_MAX)
    : [];
  return { text, evidence };
}

/** 실패하면 던진다. signal이 abort되면 호출을 중단한다. */
export type StageProposalModel = (input: StageProposalInput, signal?: AbortSignal) => Promise<StageProposalDraft>;

/**
 * 도구 없이, 사용자 설정과 격리한 Haiku 호출. PROPOSAL_TIMEOUT_MS가 지나거나 signal이 abort되면 중단한다.
 * 비용은 성공·실패 모두 알린다.
 */
export function createStageProposalModel(
  queryFn: OneShotQueryFn,
  env: Record<string, string | undefined>,
  onCost: (usd: number) => void,
): StageProposalModel {
  return async (input, signal) => {
    const abortController = new AbortController();
    const abort = () => abortController.abort();
    const timer = setTimeout(abort, PROPOSAL_TIMEOUT_MS);
    if (signal?.aborted) abort();
    signal?.addEventListener("abort", abort, { once: true });
    const options: Options = {
      model: PROPOSAL_MODEL,
      tools: [],
      settingSources: [],
      persistSession: false,
      maxTurns: PROPOSAL_MAX_TURNS,
      maxBudgetUsd: PROPOSAL_BUDGET_USD,
      env,
      abortController,
      outputFormat: { type: "json_schema", schema: STAGE_PROPOSAL_SCHEMA },
    };
    try {
      const result = await runStructuredQuery(queryFn, buildStageProposalPrompt(input), options);
      onCost(result.costUsd);
      const draft = parseStageProposal(result.output);
      if (draft === undefined) throw new Error("단계 서술 형식이 맞지 않습니다");
      return draft;
    } catch (error) {
      if (error instanceof OneShotQueryError) onCost(error.costUsd);
      throw error;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    }
  };
}
