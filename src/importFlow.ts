/**
 * `/import` 질문 창 흐름 (spec 2 4절 "`/import` 흐름", "룰북 합치기", "CLI 세션 가져오기"). 화면 공용이다:
 * 화면은 질문 창(`ask`)과 출력(`print`)만 준다.
 */
import { stat } from "node:fs/promises";
import { applyItem, type ApplyChoice, type RulebookMerger } from "./harness/import/apply.js";
import { applyMergeChoices, mergeRulebook, type MergeDraft } from "./harness/import/rulebookMerge.js";
import { importCliSessions, importedCliSessionIds } from "./harness/import/sessions.js";
import {
  isPendingGone,
  isPendingItem,
  pendingCount,
  scanSources,
  type AppSettingsAccess,
  type ScannedItemStatus,
  type SourceScan,
} from "./harness/import/status.js";
import type { ImportSource, SourceItemKind } from "./harness/import/types.js";
import type { ModelClient } from "./harness/model/client.js";
import type { UserQuestionPrompter } from "./harness/prompts.js";
import { readSdkSessionTitle, type MigrateResult } from "./harness/record/migrate.js";
import type { RecordStore } from "./harness/record/store.js";
import type { HarnessStore } from "./harness/store/store.js";
import type { SourceRecord } from "./harness/store/types.js";
import { bothChangedDiff, hookGroupLines, serverText } from "./importDiff.js";
import { formatSessionTime } from "./sessionList.js";

export interface ImportFlowIo {
  ask: UserQuestionPrompter;
  print: (text: string) => void;
  /** 명령 중단(Esc). abort되면 다음 질문 전에 멈춘다 */
  signal: AbortSignal;
}

export interface ImportFlowDeps {
  store: HarnessStore;
  sources: ImportSource[];
  /** 앱 설정의 기본 권한 모드 읽기·쓰기(`userConfigAppSettings`) */
  appSettings: AppSettingsAccess;
  /** 룰북 `@~/경로`의 홈 */
  homeDir: string;
  /** 룰북 합치기 모델. 없으면 "그대로 덧붙이기 / 건너뛰기"를 묻는다 */
  model: ModelClient | undefined;
  /** 세션 들여오기: 하네스 기록 저장소와 앱 설정 폴더, 지금 프로젝트 */
  records: RecordStore;
  configDir: string;
  cwd: string;
  onWarning: (message: string) => void;
  /** 옮기기 잠금을 기다리는 최대 시간. 테스트용 */
  lockWaitMs?: number;
}

export interface ImportSummary {
  /** nothing: 물어볼 것이 없음, skipped: 첫 질문에서 건너뜀, cancelled: 질문 창을 닫음, done: 끝까지 고름 */
  outcome: "nothing" | "skipped" | "cancelled" | "done";
  imported: number;
  skipped: number;
  /** 소스에서 사라져 앱 쪽 항목을 지운 수. 가져옴으로 세지 않는다(R80) */
  removed: number;
  failed: { label: string; reason: string }[];
}

export const IMPORT_APPLY_NOTICE = "다음 연결부터 적용됩니다. 지금 대화에 적용하려면 /clear";
export const NOTHING_TO_IMPORT_MESSAGE = "가져올 새 설정이 없습니다";
const RULEBOOK_KEPT_MESSAGE = "합친 AGENTS.md의 내용은 그대로 둡니다. 필요하면 직접 고쳐 주세요";
const SESSIONS_LOCKED_MESSAGE = "다른 곳에서 대화를 옮기는 중이라 이번에는 들여오지 못했습니다. 잠시 뒤 다시 해 주세요";
const EXECUTABLE_CONFIRM = "이 명령들을 실행하게 됩니다. 가져올까요?";
const INVALID_ANSWER_MESSAGE = "선택지 중에서 골라 주세요";
/** 세션 목록에 보일 최대 개수(최신순) */
const SESSION_CHOICE_LIMIT = 50;

const HEADER = "가져오기";
const MERGE_HEADER = "룰북 합치기";
const SESSIONS_HEADER = "세션 들여오기";

const IMPORT_ALL = "모두 가져오기";
const PICK_EACH = "항목별로 고르기";
const SKIP = "건너뛰기";
const IMPORT = "가져오기";
const IGNORE = "다시 묻지 않기";
const KEEP_MINE = "내 것 유지";
const TAKE_SOURCE = "소스 것으로";
const REMOVE_APP = "앱 쪽 항목 지우기";
const KEEP_APP = "그대로 두기";
const ADD_LINES = "더하기";
const KEEP_EXISTING = "기존 유지";
const TAKE_NEW = "새것으로";
const APPEND_AS_IS = "그대로 덧붙이기";

const KIND_LABELS: Record<SourceItemKind, string> = {
  rulebook: "룰북",
  skill: "스킬",
  mcp: "MCP",
  hook: "훅",
  permission: "권한",
  plugin: "플러그인",
  session: "세션",
};

/** 물어볼 것 하나: 소스 항목이나 소스에서 사라진 항목의 기록 */
type Pending = { scan: SourceScan; entry: ScannedItemStatus } | { scan: SourceScan; gone: SourceRecord };

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function labelOf(pending: Pending): string {
  const { kind, name } = "entry" in pending ? pending.entry.item : pending.gone;
  return `${pending.scan.source.label} ${KIND_LABELS[kind]} ${name}`;
}

// ---------- 묻기 ----------

export type ChoiceOption = string | { label: string; description: string };

/**
 * 한 질문을 묻고 고른 label을 돌려준다. 선택지에 없는 답(직접 쓴 글)이면 다시 묻는다.
 * 취소하거나 명령이 중단되면 undefined
 */
export async function askChoice(io: ImportFlowIo, header: string, text: string, options: ChoiceOption[]): Promise<string | undefined> {
  const normalized = options.map((option) => (typeof option === "string" ? { label: option, description: "" } : option));
  while (!io.signal.aborted) {
    const answers = await io.ask({ questions: [{ question: text, header, options: normalized, multiSelect: false }], signal: io.signal });
    const answer = answers?.[text];
    if (answer === undefined || io.signal.aborted) return undefined;
    if (normalized.some((option) => option.label === answer)) return answer;
    io.print(INVALID_ANSWER_MESSAGE);
  }
  return undefined;
}

// ---------- 요약 ----------

function summaryLine(scan: SourceScan): string | undefined {
  const label = scan.source.label;
  if (scan.error !== undefined) return `${label}: 읽지 못함 — ${scan.error}`;
  const pending = scan.items.filter(isPendingItem);
  const created = pending.filter((entry) => entry.status === "new").length;
  const changed = pending.length - created;
  const gone = scan.gone.filter(isPendingGone).length;
  const unimportable = scan.items.filter((entry) => !entry.item.importable).length;
  if (!scan.detect.installed && created + changed + gone + unimportable === 0) return undefined;
  return `${label}: 새로 생김 ${created} · 바뀜 ${changed} · 사라짐 ${gone} · 가져올 수 없음 ${unimportable}`;
}

function collectPending(scans: SourceScan[]): Pending[] {
  const pending: Pending[] = [];
  for (const scan of scans) {
    for (const entry of scan.items.filter(isPendingItem)) pending.push({ scan, entry });
    for (const gone of scan.gone.filter(isPendingGone)) pending.push({ scan, gone });
  }
  return pending;
}

// ---------- 실행되는 항목(훅·MCP) ----------

/** 훅·MCP(플러그인에 든 것 포함)면 실행될 명령 줄들. 실행되는 항목이 아니거나 읽지 못하면 빈 배열 */
async function executableLines(pending: Pending): Promise<string[]> {
  if (!("entry" in pending)) return [];
  const { item } = pending.entry;
  if (item.kind !== "hook" && item.kind !== "mcp" && item.kind !== "plugin") return [];
  let payload;
  try {
    payload = await pending.scan.source.readItem(item.id);
  } catch {
    return []; // 가져올 때 같은 이유로 실패해 결과 줄에 남는다
  }
  const label = labelOf(pending);
  const lines: string[] = [];
  if (payload.kind === "hook") {
    for (const line of hookGroupLines(payload.event, payload.group)) lines.push(`  ${label}: ${line}`);
  } else if (payload.kind === "mcp") {
    lines.push(`  ${label}: ${serverText(payload.server)}`);
  } else if (payload.kind === "plugin") {
    for (const [event, groups] of Object.entries(payload.hooks?.hooks ?? {})) {
      for (const group of groups ?? []) {
        for (const line of hookGroupLines(event, group)) lines.push(`  ${label} 훅: ${line}`);
      }
    }
    for (const [name, server] of Object.entries(payload.mcpServers ?? {})) {
      lines.push(`  ${label} MCP ${name}: ${serverText(server)}`);
    }
  }
  return lines;
}

// ---------- 적용 ----------

interface FlowState {
  imported: number;
  skipped: number;
  removed: number;
  failed: ImportSummary["failed"];
  /** 룰북 합치기 질문 창이 닫혔다 */
  cancelled: boolean;
}

/** 이 선택이 성공하면 가져옴으로 센다(지우기는 따로 세고, 나머지는 기록만 남기거나 아무것도 하지 않는다) */
const IMPORTING_CHOICES: readonly ApplyChoice[] = ["import", "takeSource"];

function createApplier(io: ImportFlowIo, deps: ImportFlowDeps, state: FlowState) {
  async function apply(pending: Pending, choice: ApplyChoice): Promise<void> {
    if (choice === "skip") {
      state.skipped += 1;
      return;
    }
    const label = labelOf(pending);
    const result = await applyItem({
      store: deps.store,
      source: pending.scan.source,
      item: "entry" in pending ? pending.entry.item : pending.gone,
      choice,
      merge: createMerger(io, deps, state, label),
      homeDir: deps.homeDir,
      appSettings: deps.appSettings,
      items: pending.scan.items.map((entry) => entry.item),
    });
    // 룰북 합치기 질문을 닫았으면 취소라 결과에 넣지 않는다(R82)
    if (state.cancelled) return;
    if (!result.ok) {
      state.failed.push({ label, reason: result.reason });
      return;
    }
    if (choice === "removeApp") {
      state.removed += 1;
      if ("gone" in pending && pending.gone.kind === "rulebook") io.print(RULEBOOK_KEPT_MESSAGE);
      return;
    }
    if (result.skipped === true || !IMPORTING_CHOICES.includes(choice)) {
      state.skipped += 1;
      return;
    }
    state.imported += 1;
  }
  return apply;
}

type Apply = ReturnType<typeof createApplier>;

/** 룰북 합치기 질문(spec 2 4절 "룰북 합치기"). 건너뛰거나 질문 창을 닫으면 undefined(엔진은 건너뜀으로 센다) */
function createMerger(io: ImportFlowIo, deps: ImportFlowDeps, state: FlowState, label: string): RulebookMerger {
  return async ({ current, incoming, previous }) => {
    const draft = await mergeRulebook({ current, incoming, previous, model: deps.model });
    if ("fallback" in draft) {
      const answer = await askChoice(io, MERGE_HEADER, `${label}: 룰북을 합치지 못했습니다. 새 룰북을 그대로 덧붙일까요?`, [
        APPEND_AS_IS,
        SKIP,
      ]);
      if (answer === undefined) state.cancelled = true;
      if (answer !== APPEND_AS_IS) return undefined;
      const whole: MergeDraft = { duplicates: [], additions: [incoming.replace(/\s+$/, "")], conflicts: [], toolSpecific: [] };
      return applyMergeChoices(current, whole, { add: true, conflicts: [] });
    }

    if (draft.duplicates.length > 0) io.print(`${label}: 이미 있어 넣지 않는 줄 ${draft.duplicates.length}개`);
    if (draft.toolSpecific.length > 0) {
      io.print([`${label}: 그 도구에서만 뜻이 있는 줄`, ...draft.toolSpecific.map((line) => `  ${line}`)].join("\n"));
    }
    let add = false;
    if (draft.additions.length > 0) {
      io.print([`${label}: 더할 줄`, ...draft.additions.map((line) => `  ${line}`)].join("\n"));
      const answer = await askChoice(io, MERGE_HEADER, `${label}: 더할 줄 ${draft.additions.length}개를 더할까요?`, [ADD_LINES, SKIP]);
      if (answer === undefined) {
        state.cancelled = true;
        return undefined;
      }
      add = answer === ADD_LINES;
    }
    const conflicts: ("keep" | "take")[] = [];
    for (const [index, conflict] of draft.conflicts.entries()) {
      const position = `충돌 ${index + 1}/${draft.conflicts.length}`;
      io.print([`${label}: ${position}`, `  기존: ${conflict.existing}`, `  새것: ${conflict.incoming}`].join("\n"));
      const answer = await askChoice(io, MERGE_HEADER, `${label}: ${position} 어느 쪽을 쓸까요?`, [KEEP_EXISTING, TAKE_NEW]);
      if (answer === undefined) {
        state.cancelled = true;
        return undefined;
      }
      conflicts.push(answer === TAKE_NEW ? "take" : "keep");
    }
    return applyMergeChoices(current, draft, { add, conflicts });
  };
}

// ---------- 항목 질문 ----------

/** 둘 다 바뀐 항목의 diff 요약(R81): 앱 쪽과 소스 쪽을 나란히. 플러그인은 실행될 명령도 */
async function bothChangedLines(deps: ImportFlowDeps, pending: Pending & { entry: ScannedItemStatus }): Promise<string[]> {
  const { record, item } = pending.entry;
  if (!record) return [];
  let payload;
  try {
    payload = await pending.scan.source.readItem(item.id);
  } catch (error) {
    return [`  소스 쪽 값을 읽지 못했습니다: ${errorText(error)}`];
  }
  const diff = await bothChangedDiff({ store: deps.store, appSettings: deps.appSettings, record, payload });
  return payload.kind === "plugin" ? [...diff, ...(await executableLines(pending))] : diff;
}

/** 둘 다 바뀐 항목: diff 요약 뒤 내 것 유지 / 소스 것으로. 취소면 undefined */
async function askBothChanged(
  io: ImportFlowIo,
  deps: ImportFlowDeps,
  pending: Pending & { entry: ScannedItemStatus },
): Promise<ApplyChoice | undefined> {
  const lines = await bothChangedLines(deps, pending);
  io.print([`${labelOf(pending)} — 앱과 소스 비교`, ...lines].join("\n"));
  const answer = await askChoice(io, HEADER, `${labelOf(pending)} — 앱에서 고친 뒤 소스도 바뀌었습니다`, [
    { label: KEEP_MINE, description: "앱에서 고친 내용을 둡니다" },
    { label: TAKE_SOURCE, description: "소스의 새 내용으로 바꿉니다" },
  ]);
  if (answer === undefined) return undefined;
  return answer === KEEP_MINE ? "keepMine" : "takeSource";
}

/** 소스에서 사라진 항목: 앱 쪽 항목 지우기 / 그대로 두기. 취소면 undefined */
async function askGone(io: ImportFlowIo, pending: Pending): Promise<ApplyChoice | undefined> {
  const isRulebook = "gone" in pending && pending.gone.kind === "rulebook";
  const answer = await askChoice(io, HEADER, `${labelOf(pending)} — 소스에서 사라졌습니다`, [
    { label: REMOVE_APP, description: isRulebook ? `합치기 기준만 지웁니다. ${RULEBOOK_KEPT_MESSAGE}` : "가져온 항목을 앱에서 지웁니다" },
    { label: KEEP_APP, description: "앱 쪽 항목을 두고 다시 묻지 않습니다" },
  ]);
  if (answer === undefined) return undefined;
  return answer === REMOVE_APP ? "removeApp" : "keepApp";
}

/** 새로 생김·소스에서 바뀜: 가져오기 / 건너뛰기 / 다시 묻지 않기. 취소면 undefined */
async function askItem(io: ImportFlowIo, pending: Pending & { entry: ScannedItemStatus }): Promise<ApplyChoice | undefined> {
  const lines = await executableLines(pending);
  if (lines.length > 0) io.print(lines.join("\n"));
  const status = pending.entry.status === "new" ? "새로 생김" : "소스에서 바뀜";
  const answer = await askChoice(io, HEADER, `${labelOf(pending)} — ${status}`, [IMPORT, SKIP, IGNORE]);
  if (answer === undefined) return undefined;
  if (answer === IMPORT) return "import";
  return answer === IGNORE ? "ignore" : "skip";
}

/** 질문이 필요한 항목(둘 다 바뀜·사라짐)이면 묻는다. 그 밖은 null. 취소면 undefined */
async function askConflict(io: ImportFlowIo, deps: ImportFlowDeps, pending: Pending): Promise<ApplyChoice | undefined | null> {
  if ("gone" in pending) return askGone(io, pending);
  if (pending.entry.status === "bothChanged") return askBothChanged(io, deps, pending);
  return null;
}

/** 모두 가져오기. 다 돌았으면 true, 취소되면 false */
async function importAll(
  io: ImportFlowIo,
  deps: ImportFlowDeps,
  pending: Pending[],
  apply: Apply,
  state: FlowState,
): Promise<boolean> {
  // 훅·MCP는 실행되는 항목이라 목록을 보이고 한 번 더 묻는다(spec 2 4절 흐름 4)
  const executables = new Set<Pending>();
  const lines: string[] = [];
  for (const candidate of pending) {
    if (!("entry" in candidate) || candidate.entry.status === "bothChanged") continue;
    const found = await executableLines(candidate);
    if (found.length === 0) continue;
    executables.add(candidate);
    lines.push(...found);
  }
  let skipExecutables = false;
  if (lines.length > 0) {
    io.print(lines.join("\n"));
    const answer = await askChoice(io, HEADER, EXECUTABLE_CONFIRM, [IMPORT, SKIP]);
    if (answer === undefined) return false;
    skipExecutables = answer === SKIP;
  }

  for (const candidate of pending) {
    if (io.signal.aborted) return false;
    const asked = await askConflict(io, deps, candidate);
    if (asked === undefined) return false;
    const choice = asked ?? (skipExecutables && executables.has(candidate) ? "skip" : "import");
    await apply(candidate, choice);
    if (state.cancelled) return false;
  }
  return true;
}

/** 항목별로 고르기. 다 돌았으면 true, 취소되면 false */
async function importEach(
  io: ImportFlowIo,
  deps: ImportFlowDeps,
  pending: Pending[],
  apply: Apply,
  state: FlowState,
): Promise<boolean> {
  for (const candidate of pending) {
    if (io.signal.aborted) return false;
    const asked = await askConflict(io, deps, candidate);
    const choice = asked === null && "entry" in candidate ? await askItem(io, candidate) : asked;
    if (choice === undefined || choice === null) return false;
    await apply(candidate, choice);
    if (state.cancelled) return false;
  }
  return true;
}

function printResult(io: ImportFlowIo, state: FlowState): void {
  // 지운 것이 있을 때만 끝에 붙인다(R80)
  const removed = state.removed > 0 ? ` · 지움 ${state.removed}` : "";
  io.print(`가져옴 ${state.imported} · 건너뜀 ${state.skipped} · 실패 ${state.failed.length}${removed}`);
  for (const failure of state.failed) io.print(`  ${failure.label}: ${failure.reason}`);
  if (state.imported + state.removed > 0) io.print(IMPORT_APPLY_NOTICE);
}

/** `/import` 흐름 1~5. 질문 창이 닫히면 거기서 멈추고 지금까지 결과만 낸다 */
export async function runImportFlow(io: ImportFlowIo, deps: ImportFlowDeps): Promise<ImportSummary> {
  const scans = await scanSources({ sources: deps.sources, store: deps.store, appSettings: deps.appSettings });
  for (const scan of scans) {
    const line = summaryLine(scan);
    if (line !== undefined) io.print(line);
  }
  const state: FlowState = { imported: 0, skipped: 0, removed: 0, failed: [], cancelled: false };
  const summary = (outcome: ImportSummary["outcome"]): ImportSummary => ({
    outcome,
    imported: state.imported,
    skipped: state.skipped,
    removed: state.removed,
    failed: state.failed,
  });

  const pending = collectPending(scans);
  if (pending.length === 0) {
    io.print(NOTHING_TO_IMPORT_MESSAGE);
    return summary("nothing");
  }
  const mode = await askChoice(io, HEADER, `가져올 설정 ${pending.length}개를 어떻게 할까요?`, [IMPORT_ALL, PICK_EACH, SKIP]);
  if (mode === undefined) return summary("cancelled");
  if (mode === SKIP) return summary("skipped");

  const apply = createApplier(io, deps, state);
  const completed =
    mode === IMPORT_ALL ? await importAll(io, deps, pending, apply, state) : await importEach(io, deps, pending, apply, state);
  const touched = state.imported + state.skipped + state.removed + state.failed.length > 0;
  if (completed || touched) printResult(io, state);
  return summary(completed ? "done" : "cancelled");
}

/** 시작 때 안내 줄: 물어볼 것이 있으면 `"가져올 설정 N개가 바뀌었습니다 — /import"` */
export async function checkImportChanges(
  deps: Pick<ImportFlowDeps, "store" | "sources" | "appSettings">,
): Promise<string | undefined> {
  const scans = await scanSources({ sources: deps.sources, store: deps.store, appSettings: deps.appSettings });
  const count = pendingCount(scans);
  return count > 0 ? `가져올 설정 ${count}개가 바뀌었습니다 — /import` : undefined;
}

// ---------- 세션 ----------

interface SessionChoice {
  label: string;
  description: string;
  sessionId: string;
  file: string;
}

/** 세션을 들여올 수 있는 소스의 이 프로젝트 세션(소스가 준 최신순) */
async function listSessionChoices(io: ImportFlowIo, deps: ImportFlowDeps): Promise<SessionChoice[]> {
  const imported = await importedCliSessionIds(deps.configDir);
  const choices: SessionChoice[] = [];
  for (const source of deps.sources) {
    if (!source.listSessions) continue;
    let items;
    try {
      items = await source.listSessions(deps.cwd);
    } catch (error) {
      io.print(`${source.label}: 읽지 못함 — ${errorText(error)}`);
      continue;
    }
    for (const item of items) {
      if (choices.length >= SESSION_CHOICE_LIMIT) break;
      try {
        const payload = await source.readItem(item.id);
        if (payload.kind !== "session") continue;
        const { mtimeMs } = await stat(payload.file);
        const title = (await readSdkSessionTitle(payload.file)) ?? "(제목 없음)";
        const parts = [title, formatSessionTime(mtimeMs)];
        if (imported.has(payload.sessionId)) parts.push("이미 들여옴");
        choices.push({
          // 번호를 붙여 id 앞부분이 같아도 겹치지 않게 한다. 제목은 쉼표가 있을 수 있어 설명에 둔다
          label: `${choices.length + 1}. ${payload.sessionId.slice(0, 8)}`,
          description: parts.join(" · "),
          sessionId: payload.sessionId,
          file: payload.file,
        });
      } catch (error) {
        deps.onWarning(`${source.label} 세션 ${item.name}을 읽지 못했습니다: ${errorText(error)}`);
      }
    }
  }
  return choices;
}

/** `/import sessions`: 이 프로젝트의 CLI 세션을 여러 개 골라 들여온다. 들여오지 않았으면 undefined */
export async function runImportSessionsFlow(io: ImportFlowIo, deps: ImportFlowDeps): Promise<MigrateResult | undefined> {
  const choices = await listSessionChoices(io, deps);
  if (choices.length === 0) {
    io.print("들여올 CLI 세션이 없습니다");
    return undefined;
  }
  const text = "들여올 세션을 고르세요 (최신순)";
  const answers = await io.ask({
    questions: [
      {
        question: text,
        header: SESSIONS_HEADER,
        options: choices.map(({ label, description }) => ({ label, description })),
        multiSelect: true,
      },
    ],
    signal: io.signal,
  });
  const answer = answers?.[text];
  if (answer === undefined || io.signal.aborted) {
    io.print("세션 들여오기를 취소했습니다");
    return undefined;
  }
  // 여러 개를 고르면 label을 쉼표로 이어 온다. label(번호·id 앞부분)에는 쉼표가 없다
  const picked = new Set(answer.split(",").map((label) => label.trim()));
  const selected = choices.filter((choice) => picked.has(choice.label));
  if (selected.length === 0) {
    io.print("고른 세션이 없습니다");
    return undefined;
  }
  const result = await importCliSessions({
    items: selected.map(({ sessionId, file }) => ({ sessionId, file })),
    records: deps.records,
    configDir: deps.configDir,
    onWarning: deps.onWarning,
    ...(deps.lockWaitMs === undefined ? {} : { lockWaitMs: deps.lockWaitMs }),
  });
  io.print(
    result.locked === true ? SESSIONS_LOCKED_MESSAGE : `들여옴 ${result.migrated} · 건너뜀 ${result.skipped} · 실패 ${result.failed}`,
  );
  return result;
}
