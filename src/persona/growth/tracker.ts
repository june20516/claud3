import type { Experience } from "../memory/experience.js";
import type { PersonaProfile } from "../profile.js";
import { canonicalJson, readText, validateProposedOps } from "./changes.js";
import type { ChangeOp } from "./changes.js";
import { recentHistoryLines, selectDraftMemories, shouldDraft } from "./draft.js";
import type { GrowthDraftModel, GrowthDraftOutput } from "./draft.js";
import {
  emptyGrowthFile,
  withApprovedSet,
  withDecision,
  withDraft,
  withDraftFailure,
  withDraftOps,
  withNothing,
  withProjection,
  withUndone,
} from "./ledger.js";
import type { ChangeSet, GrowthDraft, GrowthFile } from "./ledger.js";
import { needsProjectionWrite, profileFingerprint, projectProfile } from "./project.js";
import type { Conflict } from "./project.js";
import type { GrowthRules } from "./rules.js";
import type { CurrentPlan } from "./store.js";

// 되돌리기(undo)는 숨은 비상구다. 사용자에게 보이는 문구에는 쓰지 않는다.

type Mutate = (file: GrowthFile) => GrowthFile;
type Projection = ReturnType<typeof projectProfile>;

export interface GrowthTrackerDeps {
  original: PersonaProfile;
  initialFile: GrowthFile;
  rules: GrowthRules;
  /** 잠금 안에서 디스크를 읽어 mutate를 적용해 쓰고 결과를 돌려준다. 같은 객체면 쓰지 않는다. */
  update: (mutate: Mutate) => Promise<GrowthFile>;
  /** 잠금 안에서 디스크를 읽어 plan을 부르고 current와 메타를 쓴 뒤 그 파일을 돌려준다(store의 syncCurrentProfile). */
  syncCurrent: (plan: CurrentPlan) => Promise<GrowthFile>;
  model: GrowthDraftModel;
  experiences: () => readonly Experience[];
  /** 확정된 관계 단계 서술. 없으면 null. */
  stageText: () => string | null;
  clock: () => Date;
  newId: () => string;
  onWarning: (message: string) => void;
}

export type CommitResult = { ok: true } | { ok: false; reason: string };

export type UndoResult = { ok: true } | { ok: false; kind: "missing" } | { ok: false; kind: "failed"; reason: string };

export interface ApproveInput {
  message: string;
  ops: ChangeOp[];
  evidence: string[];
  userReply: string | null;
}

export interface GrowthTracker {
  current(): GrowthFile;
  /** 시작 때 정한 투사. 세션 동안 바뀌지 않는다. */
  sessionProfile(): PersonaProfile;
  sessionConflicts(): Conflict[];
  projectionValid(): boolean;
  /** 승인·되돌리기를 반영한 최신 투사(연산 검증 기준). */
  latestProfile(): PersonaProfile;
  /** current 쓰기, 대기 초안 재검증, 초안 확인. reject하지 않는다. */
  start(): Promise<void>;
  /** reject하지 않는다. 기억 목록은 experiences()로 읽는다. */
  addExperiences(added: readonly Experience[]): Promise<void>;
  /** 만드는 중이면 그 Promise. reject하지 않는다. */
  ensureDraft(): Promise<void>;
  approve(input: ApproveInput): Promise<CommitResult>;
  decline(detail: string): Promise<CommitResult>;
  withdraw(reason: string): Promise<CommitResult>;
  undo(changeId: string): Promise<UndoResult>;
  /** 디스크를 다시 읽어 메모리 상태로 삼고 그 묶음을 찾는다(되돌린 것 포함). 다른 창이 승인한 묶음도 보인다. 읽기 실패는 던진다. */
  readChange(changeId: string): Promise<ChangeSet | undefined>;
}

/** 초안 생성을 시작할 때의 상태. 그사이 결정·승인·되돌리기가 있었는지 본다. */
interface DraftBasis {
  lastDecisionAt: string | null;
  revision: number;
}

type WarningKind = "invalid" | "invalidSession" | "current" | "record" | "draft";

const INVALID_PROJECTION_WARNING = "성장을 얹은 인격이 형식에 맞지 않아 원본으로 엽니다";
const INVALID_SESSION_PROJECTION_WARNING = "성장을 얹은 인격이 형식에 맞지 않아 다음 시작 때 원본으로 열립니다";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isEmptyFile(file: GrowthFile): boolean {
  return canonicalJson(file) === canonicalJson(emptyGrowthFile());
}

/** 저장된 연산을 모델·도구 입력 형식으로 되돌린다(before·base는 검증이 다시 채운다). */
function toRawOp(op: ChangeOp): Record<string, unknown> {
  return op.op === "set" ? { op: op.op, path: op.path, after: op.after } : { op: op.op, path: op.path, item: op.item };
}

export function createGrowthTracker(deps: GrowthTrackerDeps): GrowthTracker {
  const { original, rules, update, model, clock } = deps;

  const session: Projection = projectProfile(original, deps.initialFile);
  let state = deps.initialFile;
  let latest: Projection = session;
  let drafting: Promise<void> | null = null;
  let queue: Promise<void> = Promise.resolve();
  const warned = new Set<WarningKind>();

  function serialize<T>(task: () => Promise<T>): Promise<T> {
    const run = queue.then(task);
    queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  function warnOnce(kind: WarningKind, message: string): void {
    if (warned.has(kind)) return;
    warned.add(kind);
    deps.onWarning(message);
  }

  /** 저장 결과를 메모리 상태로 삼는다. revision이 바뀌었으면 최신 투사를 다시 계산하고 true. */
  function adopt(saved: GrowthFile): boolean {
    const revisionChanged = saved.revision !== state.revision;
    state = saved;
    if (revisionChanged) latest = projectProfile(original, saved);
    return revisionChanged;
  }

  /**
   * 디스크 revision의 투사를 current에 쓰고 projection을 남긴다. 실패는 경고만 하고 던지지 않는다. 큐 안에서 부른다.
   * 투사·쓰기·메타 기록은 growth 잠금 안에서 디스크를 다시 읽어 한다. 그사이 다른 창이 revision을 올리고
   * current까지 썼다면 쓰지 않으므로, 늦게 온 창이 낡은 투사로 덮지 않는다.
   * moment: 시작 때인지, 세션 중(승인·되돌리기 뒤)인지. 투사 실패 경고 문구가 다르다.
   */
  async function syncCurrent(moment: "start" | "session"): Promise<void> {
    let invalid = false;
    const plan: CurrentPlan = (file) => {
      if (!needsProjectionWrite(original, file)) return null;
      const projection = projectProfile(original, file);
      if (!projection.valid) {
        invalid = true;
        return null;
      }
      // growth 파일이 없던 경우에는 파일을 새로 만들지 않는다.
      const next = isEmptyFile(file)
        ? file
        : withProjection(file, { baseFingerprint: profileFingerprint(original), revision: file.revision });
      return { profile: projection.profile, next };
    };
    try {
      adopt(await deps.syncCurrent(plan));
    } catch (error) {
      warnOnce("current", `현재 인격 파일을 쓰지 못했습니다: ${errorMessage(error)}`);
      return;
    }
    if (!invalid) return;
    if (moment === "start") warnOnce("invalid", INVALID_PROJECTION_WARNING);
    else warnOnce("invalidSession", INVALID_SESSION_PROJECTION_WARNING);
  }

  /** 저장하고 revision이 바뀌었으면 current를 맞춘다. 저장 실패는 메모리를 바꾸지 않고 던진다. 큐 안에서 부른다. */
  async function save(mutate: Mutate): Promise<void> {
    if (adopt(await update(mutate))) await syncCurrent("session");
  }

  function commit(mutate: Mutate): Promise<CommitResult> {
    return serialize(async () => {
      try {
        await save(mutate);
        return { ok: true };
      } catch (error) {
        return { ok: false, reason: errorMessage(error) };
      }
    });
  }

  /** 대기 초안의 연산을 최신 투사로 다시 검증한다. set은 before가 지금 값과 같아야 남는다. */
  function revalidateDraft(file: GrowthFile): GrowthFile {
    if (file.draft === null) return file;
    const profile = latest.profile;
    const raw = file.draft.ops
      .filter((op) => op.op !== "set" || op.before === readText(profile, op.path))
      .map(toRawOp);
    return withDraftOps(file, validateProposedOps(raw, profile, original, Number.MAX_SAFE_INTEGER).ops);
  }

  async function saveRevalidatedDraft(): Promise<void> {
    if (revalidateDraft(state) === state) return;
    try {
      adopt(await update(revalidateDraft));
    } catch (error) {
      warnOnce("record", `인격 성장 기록을 저장하지 못했습니다: ${errorMessage(error)}`);
    }
  }

  /**
   * 초안 결과(초안·바꿀 것 없음·실패)를 디스크 파일에 적용하는 mutate.
   * 그사이 다른 창이 초안을 넣었거나, 결정·승인·되돌리기가 있었으면(결정 시각·revision이 다름) 아무것도 바꾸지 않는다.
   * 결정이 있었다면 lastCheckedAt도 이미 갱신됐고, 이 결과는 낡은 프로필·이력으로 만든 것이다.
   */
  function unlessChanged(basis: DraftBasis, change: Mutate): Mutate {
    return (file) => {
      const unchanged =
        file.draft === null && file.lastDecisionAt === basis.lastDecisionAt && file.revision === basis.revision;
      return unchanged ? change(file) : file;
    };
  }

  function draftResult(
    output: GrowthDraftOutput,
    profile: PersonaProfile,
    memories: readonly Experience[],
    now: Date,
  ): Mutate {
    const { ops } = validateProposedOps(output.ops, profile, original, rules.maxOps);
    if (!output.change || ops.length === 0) {
      return (file) => withNothing(file, now);
    }
    const memoryIds = new Set(memories.map((item) => item.id));
    const draft: GrowthDraft = {
      id: deps.newId(),
      createdAt: now.toISOString(),
      note: output.note,
      ops,
      evidence: output.evidence.filter((id) => memoryIds.has(id)),
    };
    return (file) => withDraft(file, draft);
  }

  /** 초안 결과 저장. 저장 뒤에 초안을 다시 확인하지 않는다(실패 직후 재호출 방지). */
  function saveDraftResult(change: Mutate): Promise<void> {
    return serialize(async () => {
      try {
        await save(change);
      } catch (error) {
        warnOnce("draft", `인격 성장 초안을 저장하지 못했습니다: ${errorMessage(error)}`);
      }
    });
  }

  /**
   * 모델 호출은 큐 밖에서 기다리고(저장을 막지 않게), 결과 저장만 큐에 넣는다.
   * 입력 준비가 던지면 모델 실패가 아니므로 실패 횟수를 올리지 않는다(ensureDraft의 catch가 받는다).
   */
  async function generateDraft(): Promise<void> {
    const basis: DraftBasis = { lastDecisionAt: state.lastDecisionAt, revision: state.revision };
    const profile = latest.profile;
    const memories = selectDraftMemories(deps.experiences(), state.lastCheckedAt);
    const input = {
      profile,
      memories,
      stageText: deps.stageText(),
      recent: recentHistoryLines(state),
      maxOps: rules.maxOps,
    };
    let change: Mutate;
    try {
      const output = await model(input);
      change = draftResult(output, profile, memories, clock());
    } catch {
      const now = clock();
      change = (file) => withDraftFailure(file, now);
    }
    await saveDraftResult(unlessChanged(basis, change));
  }

  function needsDraft(): boolean {
    try {
      return shouldDraft(state, rules, deps.experiences(), clock());
    } catch {
      return false;
    }
  }

  function ensureDraft(): Promise<void> {
    if (drafting !== null) return drafting;
    if (!needsDraft()) return Promise.resolve();
    drafting = generateDraft()
      .catch(() => undefined)
      .finally(() => {
        drafting = null;
      });
    return drafting;
  }

  async function start(): Promise<void> {
    try {
      await serialize(async () => {
        await syncCurrent("start");
        await saveRevalidatedDraft();
      });
    } catch {
      // 시작 처리의 예외는 인격을 여는 것을 막지 않는다.
    }
    void ensureDraft();
  }

  async function addExperiences(_added: readonly Experience[]): Promise<void> {
    void ensureDraft();
  }

  function approve(input: ApproveInput): Promise<CommitResult> {
    const now = clock();
    const set: ChangeSet = {
      id: deps.newId(),
      message: input.message,
      ops: input.ops,
      evidence: input.evidence,
      userReply: input.userReply,
      approvedAt: now.toISOString(),
    };
    return commit((file) => withApprovedSet(file, set, now));
  }

  function decline(detail: string): Promise<CommitResult> {
    const now = clock();
    return commit((file) => withDecision(file, "declined", detail, now));
  }

  function withdraw(reason: string): Promise<CommitResult> {
    const now = clock();
    return commit((file) => withDecision(file, "withdrawn", reason, now));
  }

  async function undo(changeId: string): Promise<UndoResult> {
    const now = clock();
    let found = false;
    const result = await commit((file) => {
      const next = withUndone(file, changeId, now);
      found = next !== file;
      return next;
    });
    if (!result.ok) return { ok: false, kind: "failed", reason: result.reason };
    return found ? { ok: true } : { ok: false, kind: "missing" };
  }

  function readChange(changeId: string): Promise<ChangeSet | undefined> {
    return serialize(async () => {
      // 같은 객체를 돌려주는 mutate라 쓰지 않고 잠금 안에서 디스크만 읽는다.
      adopt(await update((file) => file));
      return state.changes.find((change) => change.id === changeId);
    });
  }

  return {
    current: () => state,
    sessionProfile: () => session.profile,
    sessionConflicts: () => session.conflicts,
    projectionValid: () => session.valid,
    latestProfile: () => latest.profile,
    start,
    addExperiences,
    ensureDraft,
    approve,
    decline,
    withdraw,
    undo,
    readChange,
  };
}
