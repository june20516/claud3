import { askOne, errorReason } from "../create.js";
import type { PersonaCreateIo } from "../create.js";
import type { Experience } from "../memory/experience.js";
import type { PersonaProfile } from "../profile.js";
import type { StageProposal } from "./ledger.js";
import { hasFreshPending } from "./proposal.js";
import { NO_PENDING_MESSAGE, formatRecomputePreview, formatRelationshipReport, relationshipDisabledMessage } from "./report.js";
import type { RelationshipTracker, RewriteResult } from "./tracker.js";

export interface PersonaRelationship {
  report(): string;
  review(io: PersonaCreateIo): Promise<void>;
  recompute(io: PersonaCreateIo): Promise<void>;
  hasPendingProposal(): boolean;
}

export interface RelationshipCommandsDeps {
  tracker: RelationshipTracker;
  profile: PersonaProfile;
  experiences: () => readonly Experience[];
}

const HEADER = "관계";
const APPROVE = "승인";
const REWRITE = "다시 쓰기";
const LATER = "나중에";
const RECOMPUTE = "다시 계산";
const CANCEL = "취소";
const LEFT_AS_IS_MESSAGE = "제안은 그대로 두었어요. /relationship review로 다시 볼 수 있어요.";
const REWRITTEN_LEFT_MESSAGE = "새로 쓴 제안을 대기로 두었어요. /relationship review로 다시 볼 수 있어요.";
const PENDING_CHANGED_MESSAGE = "다른 창에서 제안이 바뀌었어요.";

/** 중단(aborted)은 반복을 멈추는 것으로 끝나므로 문구가 없다. */
function rewriteFailureMessage(result: Exclude<RewriteResult, { ok: true } | { kind: "aborted" }>): string {
  if (result.kind === "noPending") return NO_PENDING_MESSAGE;
  if (result.kind === "changed") return PENDING_CHANGED_MESSAGE;
  return `서술을 다시 쓰지 못했어요: ${result.reason}`;
}

function proposalText(proposal: StageProposal): string {
  const lines = [`${proposal.stage}단계 제안`, proposal.text];
  if (proposal.evidence.length > 0) {
    lines.push("근거", ...proposal.evidence.map((item) => `- ${item}`));
  }
  return lines.join("\n");
}

/** 고른 label이 아닌 답은 다시 쓰기 요청이다. 공백뿐이면 요청 없음. */
function rewriteRequest(answer: string): string | null {
  if (answer === REWRITE) return null;
  const trimmed = answer.trim();
  return trimmed === "" ? null : trimmed;
}

export function createRelationshipCommands(deps: RelationshipCommandsDeps): PersonaRelationship {
  const { tracker, profile } = deps;

  /** 현재 단계보다 높은 낡은 대기를 승인하면 그 단계에 올라야 주입된다. */
  function approvedMessage(proposal: StageProposal): string {
    if (proposal.stage > tracker.snapshot().stage) return `승인했어요. ${proposal.stage}단계에 오르면 반영돼요.`;
    return "승인했어요. 다음 세션부터 반영돼요.";
  }

  /** 제안 하나를 보여 주고 승인·다시 쓰기·나중에를 반복해 묻는다. */
  async function reviewProposal(first: StageProposal, io: PersonaCreateIo): Promise<void> {
    let proposal = first;
    let rewroteOnce = false;
    while (!io.signal.aborted) {
      io.print(proposalText(proposal));
      const answer = await askOne(io, HEADER, `${profile.displayName}와의 사이가 달라진 것 같아요. 이제 이런 사이로 지낼까요?`, [
        APPROVE,
        REWRITE,
        LATER,
      ]);
      if (answer === undefined || answer === LATER) break;
      if (answer === APPROVE) {
        const result = await tracker.approve(proposal);
        io.print(result.ok ? approvedMessage(proposal) : `승인을 저장하지 못했어요: ${result.reason}`);
        return;
      }
      const rewritten = await tracker.rewrite(rewriteRequest(answer), io.signal);
      if (!rewritten.ok && rewritten.kind === "aborted") break;
      if (!rewritten.ok) {
        io.print(rewriteFailureMessage(rewritten));
        return;
      }
      proposal = rewritten.proposal;
      rewroteOnce = true;
    }
    io.print(rewroteOnce && io.signal.aborted ? REWRITTEN_LEFT_MESSAGE : LEFT_AS_IS_MESSAGE);
  }

  async function review(io: PersonaCreateIo): Promise<void> {
    const pending = tracker.current().stages.pending;
    if (pending === null) {
      io.print(NO_PENDING_MESSAGE);
      return;
    }
    try {
      await reviewProposal(pending, io);
    } catch (error) {
      io.print(`제안을 처리하지 못했어요: ${errorReason(error)}`);
    }
  }

  async function recompute(io: PersonaCreateIo): Promise<void> {
    try {
      const { before, after } = tracker.previewRecompute();
      io.print(formatRecomputePreview(before, after));
      const answer = await askOne(io, HEADER, "처음부터 다시 계산할까요?", [RECOMPUTE, CANCEL]);
      if (answer !== RECOMPUTE) {
        io.print("다시 계산을 취소했어요.");
        return;
      }
      const result = await tracker.recompute();
      io.print(result.ok ? `다시 계산했어요: ${result.detail}` : `다시 계산을 저장하지 못했어요: ${result.reason}`);
    } catch (error) {
      io.print(`다시 계산하지 못했어요: ${errorReason(error)}`);
    }
  }

  return {
    report: () => formatRelationshipReport({ file: tracker.current(), experiences: deps.experiences() }),
    review,
    recompute,
    hasPendingProposal: () => hasFreshPending(tracker.current()),
  };
}

export function disabledRelationshipCommands(reason: string): PersonaRelationship {
  const message = relationshipDisabledMessage(reason);
  return {
    report: () => message,
    review: async (io) => io.print(message),
    recompute: async (io) => io.print(message),
    hasPendingProposal: () => false,
  };
}
