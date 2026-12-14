import type { Experience } from "../memory/experience.js";
import type { PersonaProfile } from "../profile.js";
import { advanceSnapshot, applyRulesChange, formatValueChange, recomputeFile, recomputeSnapshot } from "./compute.js";
import { appendLedger } from "./ledger.js";
import type { RelationshipEntry, RelationshipFile, RelationshipSnapshot, StageProposal } from "./ledger.js";
import {
  buildStageProposalInput,
  needsProposal,
  proposalTargetStage,
  replacePending,
  withApproved,
  withPending,
  withProposalFailure,
} from "./proposal.js";
import type { StageProposalModel } from "./proposal.js";
import type { RelationshipRules } from "./rules.js";

type Mutate = (file: RelationshipFile) => RelationshipFile;

export interface RelationshipTrackerDeps {
  profile: PersonaProfile;
  initialFile: RelationshipFile;
  rules: RelationshipRules;
  /** 잠금 안에서 디스크를 읽어 mutate를 적용해 쓰고 결과를 돌려준다. 같은 객체면 쓰지 않는다. */
  update: (mutate: Mutate) => Promise<RelationshipFile>;
  model: StageProposalModel;
  experiences: () => readonly Experience[];
  clock: () => Date;
  onWarning: (message: string) => void;
}

export type CommitResult = { ok: true } | { ok: false; reason: string };

/**
 * noPending: 대기가 없다. changed: 새로 쓰는 동안 다른 창이 그 단계를 승인했거나 다른 단계 대기를 넣었다.
 * aborted: 새로 쓰는 중 중단됐다. failed: 생성이나 저장이 실패했다. 실패가 아니면 대기는 그대로다.
 */
export type RewriteResult =
  | { ok: true; proposal: StageProposal }
  | { ok: false; kind: "noPending" }
  | { ok: false; kind: "changed" }
  | { ok: false; kind: "aborted" }
  | { ok: false; kind: "failed"; reason: string };

export interface RelationshipTracker {
  current(): RelationshipFile;
  snapshot(): RelationshipSnapshot;
  /** 규칙이 바뀌었으면 기록해 저장하고, 제안을 백그라운드로 확인한다. reject하지 않는다. */
  start(): Promise<void>;
  /** reject하지 않는다. */
  addExperiences(experiences: readonly Experience[]): Promise<void>;
  /** reject하지 않는다. */
  addTogetherDay(date: string): Promise<void>;
  /** 만드는 중이면 그 Promise. reject하지 않는다. */
  ensureProposal(): Promise<void>;
  approve(proposal: StageProposal): Promise<CommitResult>;
  /** signal이 abort되면 모델 호출을 중단하고 대기를 바꾸지 않는다. */
  rewrite(request: string | null, signal?: AbortSignal): Promise<RewriteResult>;
  previewRecompute(): { before: RelationshipSnapshot; after: RelationshipSnapshot };
  recompute(): Promise<{ ok: true; detail: string } | { ok: false; reason: string }>;
}

type SaveResult = { ok: true } | { ok: false; reason: string };

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function pendingStageIs(file: RelationshipFile, stage: number): boolean {
  return file.stages.pending?.stage === stage;
}

/** 생성하는 동안 스냅샷 단계가 내려갔으면 넣지 않는다(같은 객체). */
function pendingIfStillReached(file: RelationshipFile, proposal: StageProposal): RelationshipFile {
  return proposal.stage <= file.snapshot.stage ? withPending(file, proposal) : file;
}

/** 디스크 대기가 같은 단계일 때만 비운다. 다른 창이 넣은 다른 단계 대기는 남긴다. */
function approveOnDisk(file: RelationshipFile, proposal: StageProposal, now: Date): RelationshipFile {
  const approved = withApproved(file, proposal, now);
  if (pendingStageIs(file, proposal.stage)) return approved;
  const { pending, proposalFailures } = file.stages;
  return { ...approved, stages: { ...approved.stages, pending, proposalFailures } };
}

/** 관계 변화가 한 축이라도 있는 경험만 원장 항목이 된다. */
function toEntries(experiences: readonly Experience[]): RelationshipEntry[] {
  const entries: RelationshipEntry[] = [];
  for (const item of experiences) {
    const change = item.relationship;
    if (change === undefined || (change.intimacy === 0 && change.trust === 0)) continue;
    entries.push({ id: item.id, at: item.at, importance: item.importance, ...change });
  }
  return entries;
}

export function createRelationshipTracker(deps: RelationshipTrackerDeps): RelationshipTracker {
  const { profile, rules, update, model, clock } = deps;

  let state = deps.initialFile;
  /** 아직 디스크에 쓰지 못한 원장 항목·날짜와 규칙 변경. 다음 저장 때 함께 쓴다. */
  let unsavedEntries: RelationshipEntry[] = [];
  let unsavedDays: string[] = [];
  let rulesChangePending = false;
  let warned = false;
  let proposing: Promise<void> | null = null;
  let queue: Promise<void> = Promise.resolve();

  function serialize<T>(task: () => Promise<T>): Promise<T> {
    const run = queue.then(task);
    queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  function warnSaveFailure(reason: string): void {
    if (warned) return;
    warned = true;
    deps.onWarning(`인격 관계를 저장하지 못했습니다: ${reason}`);
  }

  /** 규칙 변경 → 원장 합치기 → 스냅샷 이어 가기. 여러 번 적용해도 결과가 같다. */
  function ledgerChange(entries: readonly RelationshipEntry[], days: readonly string[], now: Date): Mutate {
    return (file) => {
      const ruled = rulesChangePending ? applyRulesChange(file, rules, now) : file;
      return advanceSnapshot(appendLedger(ruled, { entries, days }));
    };
  }

  function forgetSaved(entries: readonly RelationshipEntry[], days: readonly string[]): void {
    unsavedEntries = unsavedEntries.filter((item) => !entries.includes(item));
    unsavedDays = unsavedDays.filter((item) => !days.includes(item));
    rulesChangePending = false;
  }

  /**
   * 디스크 파일에 아직 못 쓴 원장(과 추가 변경)을 적용해 저장한다.
   * 실패하면 원장 변경만 메모리에 적용하고 목록은 남겨 다음 저장 때 다시 쓴다.
   * 추가 변경은 다시 시도하지 않으므로 메모리에도 넣지 않는다.
   */
  function save(extra: Mutate = (file) => file): Promise<SaveResult> {
    return serialize(async () => {
      const entries = [...unsavedEntries];
      const days = [...unsavedDays];
      const ledger = ledgerChange(entries, days, clock());
      try {
        state = await update((file) => extra(ledger(file)));
        forgetSaved(entries, days);
        return { ok: true };
      } catch (error) {
        keepInMemory(ledger);
        return { ok: false, reason: errorMessage(error) };
      }
    });
  }

  function keepInMemory(ledger: Mutate): void {
    try {
      state = ledger(state);
    } catch {
      // 메모리 반영도 실패하면 이전 상태를 유지한다. 목록은 남아 있어 다음 저장 때 다시 쓴다.
    }
  }

  /** 원장·규칙 변경 저장. 성공하면 제안을 확인하고, 실패하면 경고 한 번. */
  async function saveLedger(): Promise<void> {
    try {
      const result = await save();
      if (result.ok) void ensureProposal();
      else warnSaveFailure(result.reason);
    } catch (error) {
      warnSaveFailure(errorMessage(error));
    }
  }

  /** 제안 결과 저장. 저장 뒤에 제안을 다시 확인하지 않는다(실패 직후 재호출 방지). */
  async function saveProposalResult(change: Mutate): Promise<void> {
    const result = await save(change);
    if (!result.ok) warnSaveFailure(result.reason);
  }

  function newProposal(stage: number, draft: { text: string; evidence: string[] }, request: string | null): StageProposal {
    return { stage, text: draft.text, evidence: draft.evidence, createdAt: clock().toISOString(), request };
  }

  /** 모델 호출은 큐 밖에서 기다리고(저장을 막지 않게), 결과 저장만 큐에 넣는다. */
  async function generateProposal(): Promise<void> {
    const stage = proposalTargetStage(state);
    try {
      const input = buildStageProposalInput(state, profile, deps.experiences(), stage, null);
      const draft = await model(input);
      const proposal = newProposal(stage, draft, null);
      await saveProposalResult((file) => pendingIfStillReached(file, proposal));
    } catch {
      await saveProposalResult((file) => (needsProposal(file) ? withProposalFailure(file) : file));
    }
  }

  function ensureProposal(): Promise<void> {
    if (proposing !== null) return proposing;
    if (!needsProposal(state)) return Promise.resolve();
    proposing = generateProposal()
      .catch(() => undefined)
      .finally(() => {
        proposing = null;
      });
    return proposing;
  }

  async function start(): Promise<void> {
    try {
      rulesChangePending = applyRulesChange(state, rules, clock()) !== state;
    } catch {
      rulesChangePending = false;
    }
    await saveLedger();
  }

  async function addExperiences(experiences: readonly Experience[]): Promise<void> {
    unsavedEntries.push(...toEntries(experiences));
    await saveLedger();
  }

  async function addTogetherDay(date: string): Promise<void> {
    unsavedDays.push(date);
    await saveLedger();
  }

  async function approve(proposal: StageProposal): Promise<CommitResult> {
    const now = clock();
    const result = await save((file) => approveOnDisk(file, proposal, now));
    if (result.ok) void ensureProposal();
    return result;
  }

  async function rewrite(request: string | null, signal?: AbortSignal): Promise<RewriteResult> {
    const pending = state.stages.pending;
    if (pending === null) return { ok: false, kind: "noPending" };
    if (signal?.aborted) return { ok: false, kind: "aborted" };
    let proposal: StageProposal;
    try {
      const input = buildStageProposalInput(state, profile, deps.experiences(), pending.stage, request);
      proposal = newProposal(pending.stage, await model(input, signal), request);
    } catch (error) {
      if (signal?.aborted) return { ok: false, kind: "aborted" };
      return { ok: false, kind: "failed", reason: errorMessage(error) };
    }
    if (signal?.aborted) return { ok: false, kind: "aborted" };
    let replaced = false;
    const result = await save((file) => {
      // 모델을 기다리는 동안 다른 창이 그 단계를 승인했거나 다른 단계 대기를 넣었을 수 있다.
      replaced = pendingStageIs(file, proposal.stage);
      return replaced ? replacePending(file, proposal) : file;
    });
    if (!result.ok) return { ok: false, kind: "failed", reason: result.reason };
    return replaced ? { ok: true, proposal } : { ok: false, kind: "changed" };
  }

  function previewRecompute(): { before: RelationshipSnapshot; after: RelationshipSnapshot } {
    return { before: state.snapshot, after: recomputeSnapshot(state, rules) };
  }

  async function recompute(): Promise<{ ok: true; detail: string } | { ok: false; reason: string }> {
    const now = clock();
    let detail = "";
    const result = await save((file) => {
      const next = recomputeFile(file, rules, now);
      detail = formatValueChange(file.snapshot, next.snapshot);
      return next;
    });
    if (!result.ok) return result;
    void ensureProposal();
    return { ok: true, detail };
  }

  return {
    current: () => state,
    snapshot: () => state.snapshot,
    start,
    addExperiences,
    addTogetherDay,
    ensureProposal,
    approve,
    rewrite,
    previewRecompute,
    recompute,
  };
}
