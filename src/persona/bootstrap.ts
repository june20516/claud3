import { randomBytes } from "node:crypto";
import type { ModelClient } from "../harness/model/client.js";
import { createRecordStore } from "../harness/record/store.js";
import type { RecordEntry } from "../harness/record/types.js";
import { configDir } from "../usageStore.js";
import { createReactionJudge, createToneJudge } from "./actions.js";
import { selectStartupMemories } from "./memory/experience.js";
import type { Experience } from "./memory/experience.js";
import { loadMemories, readMemories, saveMemories } from "./memory/memoryStore.js";
import { createMemoryRecorder, createRecordModel } from "./memory/recorder.js";
import { loadConditionSheet, loadConditionState, saveConditionState } from "./condition/store.js";
import { initialConditionState } from "./condition/state.js";
import type { ConditionState } from "./condition/state.js";
import { createGrowthCommands, disabledGrowthCommands } from "./growth/commands.js";
import type { PersonaGrowth } from "./growth/commands.js";
import { buildGrowthPromptContext } from "./growth/context.js";
import type { GrowthPromptContext } from "./growth/context.js";
import { createGrowthDraftModel } from "./growth/draft.js";
import { emptyGrowthFile } from "./growth/ledger.js";
import type { GrowthRules } from "./growth/rules.js";
import {
  globalGrowthRulesPath,
  loadGrowth,
  loadGrowthRules,
  syncCurrentProfile,
  updateGrowth,
} from "./growth/store.js";
import { createGrowthTools } from "./growth/tools.js";
import type { GrowthTools } from "./growth/tools.js";
import { createGrowthTracker } from "./growth/tracker.js";
import type { GrowthTracker } from "./growth/tracker.js";
import { isValidPersonaName } from "./profile.js";
import type { PersonaProfile } from "./profile.js";
import { createPersonaRuntime } from "./runtime.js";
import type { PersonaConditionDeps, PersonaRelationshipDeps, PersonaRuntime } from "./runtime.js";
import { createStageProposalModel, stageTextFor } from "./relationship/proposal.js";
import { createRelationshipCommands, disabledRelationshipCommands } from "./relationship/review.js";
import type { PersonaRelationship } from "./relationship/review.js";
import {
  globalRelationshipRulesPath,
  loadRelationship,
  loadRelationshipRules,
  updateRelationship,
} from "./relationship/store.js";
import { createRelationshipTracker } from "./relationship/tracker.js";
import type { RelationshipTracker } from "./relationship/tracker.js";
import type { MoodState } from "./mood.js";
import { createSystemSignalSources } from "./signals.js";
import { listPersonas, loadMood, loadProfile, personasDir, profilePath, saveMood } from "./store.js";

/** 앱 설정 폴더의 하네스 세션 기록에서 항목을 읽는다. 기록이 없으면 빈 목록. */
function defaultReadEntries(onWarning: (message: string) => void): (sessionId: string, cwd: string) => Promise<RecordEntry[]> {
  const store = createRecordStore({ configDir: configDir(), onWarning });
  return async (sessionId, cwd) => (await store.open(sessionId, cwd))?.entries ?? [];
}

export interface OpenPersonaDeps {
  /** 인격 기능의 짧은 구조화 호출(대상 판단, 기억 기록 등) */
  modelClient: ModelClient;
  onCost: (usd: number) => void;
  onWarning: (message: string) => void;
  clock?: () => Date;
  /** 인격 디렉터리. 기본값은 personasDir(). */
  dir?: string;
  /** 하네스 세션 기록 항목 읽기. 기본값은 `RecordStore.open`(기록이 없으면 빈 목록). */
  readEntries?: (sessionId: string, cwd: string) => Promise<RecordEntry[]>;
  /** config.json의 개인 휴가 날짜. */
  extraHolidays?: readonly string[];
  /** 드문 사건 굴림용 난수. 기본값은 Math.random. */
  random?: () => number;
  /** 전역 관계 규칙 파일. 기본값은 globalRelationshipRulesPath(). */
  globalRulesPath?: string;
  /** 전역 성장 규칙 파일. 기본값은 globalGrowthRulesPath(). */
  globalGrowthRulesPath?: string;
  /** 성장 초안·변경 묶음 id. 기본값은 시각과 무작위 글자. */
  newId?: () => string;
  /**
   * 기억 따라잡기를 이것이 끝난 뒤에 시작한다. main은 이전 대화 옮기기의 완료를 넘겨,
   * 옮기는 중인 기록을 읽어 경험이 겹치지 않게 한다. 실패해도 따라잡는다.
   */
  catchUpAfter?: Promise<unknown>;
}

export type OpenPersonaResult =
  | {
      ok: true;
      runtime: PersonaRuntime;
      relationship: PersonaRelationship;
      growth: PersonaGrowth;
      /** 성장이 꺼졌으면 없다. */
      growthTools?: GrowthTools;
    }
  | { ok: false; message: string };

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function missingMessage(name: string, dir: string): Promise<string> {
  const names = await listPersonas(dir);
  const available = names.length > 0 ? names.join(", ") : "(없음) — 세션에서 /persona-create <이름>으로 만드세요";
  return `인격 '${name}'을(를) 찾지 못했습니다. 사용 가능한 인격: ${available}`;
}

/**
 * 컨디션 시트·상태를 읽는다. 읽지 못하면 경고하고 컨디션 없이, 저장 꺼짐 표시(`disabledReason`)와 함께 돌려준다.
 * 시트가 없거나 깨졌어도 저장 함수는 넘긴다(실행 중 `/condition-create`로 시트가 생길 수 있다).
 * 시트가 없는 동안 저장하지 않는 것은 런타임이 맡는다.
 */
async function openCondition(name: string, dir: string, deps: OpenPersonaDeps): Promise<PersonaConditionDeps> {
  const base = { extraHolidays: deps.extraHolidays ?? [], random: deps.random ?? Math.random };
  const saveState = (next: ConditionState): Promise<void> => saveConditionState(name, next, dir);
  try {
    const { sheet, warning: sheetWarning } = await loadConditionSheet(name, dir);
    if (sheetWarning !== undefined) {
      deps.onWarning(sheetWarning);
    }
    if (sheet === null) {
      // 상태 파일은 읽지 않는다. 새 시트를 만들면 create가 옛 상태를 지우므로 덮어써도 안전하다.
      return { ...base, sheet: null, initialState: initialConditionState(), saveState };
    }
    const { state, warning: stateWarning } = await loadConditionState(name, dir);
    if (stateWarning !== undefined) {
      deps.onWarning(stateWarning);
    }
    return { ...base, sheet, initialState: state, saveState };
  } catch (error) {
    const reason = errorText(error);
    deps.onWarning(`컨디션 파일을 읽지 못해 이번 실행은 컨디션 없이 시작합니다: ${reason}`);
    return {
      ...base,
      sheet: null,
      initialState: initialConditionState(),
      // 읽지 못한 파일을 덮어쓰지 않도록 런타임은 disabledReason이 있는 동안 저장하지 않는다.
      // 새 시트를 만들면(create가 옛 상태 파일을 지운 뒤 setConditionSheet) 저장이 켜진다.
      saveState,
      disabledReason: reason,
    };
  }
}

interface OpenedRelationship {
  /** `/relationship` 명령. 관계 파일을 읽지 못했으면 그 이유를 알리는 꺼진 명령. */
  commands: PersonaRelationship;
  /** 관계가 꺼졌으면 없다. */
  tracker?: RelationshipTracker;
  /** 런타임에 넘길 관계. 관계가 꺼졌으면 없다(배율 1, 함께한 날·서술 없음). */
  runtimeDeps?: PersonaRelationshipDeps;
}

/**
 * 관계 규칙과 관계 파일을 읽어 추적기를 연다. 관계 파일을 읽지 못하면 경고하고 관계 없이 연다
 * (읽지 못한 파일을 덮어쓰지 않도록 추적기를 만들지 않는다).
 */
async function openRelationship(
  name: string,
  dir: string,
  deps: OpenPersonaDeps,
  profile: PersonaProfile,
  experiences: () => readonly Experience[],
): Promise<OpenedRelationship> {
  const globalPath = deps.globalRulesPath ?? globalRelationshipRulesPath();
  let tracker: RelationshipTracker;
  try {
    const { rules, warnings } = await loadRelationshipRules(name, { globalPath, dir });
    warnings.forEach((warning) => deps.onWarning(warning));
    const { file, warning } = await loadRelationship(name, rules, dir);
    if (warning !== undefined) {
      deps.onWarning(warning);
    }
    tracker = createRelationshipTracker({
      profile,
      initialFile: file,
      rules,
      update: (mutate) => updateRelationship(name, rules, mutate, dir),
      model: createStageProposalModel(deps.modelClient, deps.onCost),
      experiences,
      clock: deps.clock ?? (() => new Date()),
      onWarning: deps.onWarning,
    });
  } catch (error) {
    const reason = errorText(error);
    deps.onWarning(`관계 파일을 읽지 못해 이번 실행은 관계 없이 시작합니다: ${reason}`);
    return { commands: disabledRelationshipCommands(reason) };
  }
  // 규칙 변경 기록과 대기 제안 확인. reject하지 않는다.
  await tracker.start();
  return {
    commands: createRelationshipCommands({ tracker, profile, experiences }),
    tracker,
    runtimeDeps: {
      snapshot: () => tracker.snapshot(),
      addTogetherDay: (date) => tracker.addTogetherDay(date),
      stageText: stageTextFor(tracker.current()),
    },
  };
}

function defaultGrowthId(): string {
  return `g-${Date.now().toString(36)}-${randomBytes(2).toString("hex")}`;
}

interface OpenedGrowth {
  /** 이번 세션의 프로필. 성장이 꺼졌으면 원본. */
  profile: PersonaProfile;
  /** `/growth` 명령. 성장 파일을 읽지 못했으면 그 이유를 알리는 꺼진 명령. */
  commands: PersonaGrowth;
  /** 성장이 꺼졌으면 없다. 시작 처리(`start()`)는 관계를 연 뒤 부른다. */
  tracker?: GrowthTracker;
  tools?: GrowthTools;
}

/**
 * 성장 규칙과 growth 파일을 읽어 추적기를 만들고 원본 위에 성장을 투사한다.
 * 파일이 깨졌거나 읽지 못하면 경고하고 원본으로 연다(읽지 못한 파일을 덮어쓰지 않도록 추적기를 만들지 않는다).
 */
async function openGrowth(
  name: string,
  dir: string,
  deps: OpenPersonaDeps,
  original: PersonaProfile,
  experiences: () => readonly Experience[],
  stageText: () => string | null,
): Promise<OpenedGrowth> {
  const disabled = (reason: string): OpenedGrowth => {
    deps.onWarning(`성장 파일을 읽지 못해 이번 실행은 원본 인격으로 시작합니다: ${reason}`);
    return { profile: original, commands: disabledGrowthCommands(reason) };
  };
  const globalPath = deps.globalGrowthRulesPath ?? globalGrowthRulesPath();
  // 읽기만 감싼다. 추적기 생성(투사 계산)의 예외는 파일 문제가 아니므로 그대로 전파한다.
  let rules: GrowthRules;
  let loaded: Awaited<ReturnType<typeof loadGrowth>>;
  try {
    const loadedRules = await loadGrowthRules(name, { globalPath, dir });
    loadedRules.warnings.forEach((warning) => deps.onWarning(warning));
    rules = loadedRules.rules;
    loaded = await loadGrowth(name, dir);
  } catch (error) {
    return disabled(errorText(error));
  }
  if (loaded.kind === "broken") {
    return disabled("성장 파일이 깨졌습니다");
  }
  const tracker = createGrowthTracker({
    original,
    initialFile: loaded.kind === "ok" ? loaded.file : emptyGrowthFile(),
    rules,
    update: (mutate) => updateGrowth(name, mutate, dir),
    syncCurrent: (plan) => syncCurrentProfile(name, plan, dir),
    model: createGrowthDraftModel(deps.modelClient, deps.onCost),
    experiences,
    stageText,
    clock: deps.clock ?? (() => new Date()),
    newId: deps.newId ?? defaultGrowthId,
    onWarning: deps.onWarning,
  });
  return {
    profile: tracker.sessionProfile(),
    commands: createGrowthCommands({ tracker, displayName: original.displayName }),
    tracker,
    tools: createGrowthTools({ tracker, original, maxOps: rules.maxOps, experiences }),
  };
}

interface OpenedPersonaParts {
  growth: OpenedGrowth;
  relationship: OpenedRelationship;
  /** 시스템 append의 "마음에 담아 둔 변화". 성장이 꺼졌거나 초안·충돌이 없으면 null. */
  growthContext: GrowthPromptContext | null;
}

/**
 * 성장(프로필 확정) → 관계(성장한 프로필로) 순서로 연다. 성장 초안이 관계 단계 서술을 읽을 수 있도록
 * 성장 추적기의 시작 처리는 관계를 연 뒤에 하고, 시스템 append 맥락은 그 뒤의 파일로 만든다.
 */
async function openGrowthAndRelationship(
  name: string,
  dir: string,
  deps: OpenPersonaDeps,
  original: PersonaProfile,
  experiences: () => readonly Experience[],
): Promise<OpenedPersonaParts> {
  let relationshipTracker: RelationshipTracker | undefined;
  const stageText = (): string | null =>
    relationshipTracker === undefined ? null : stageTextFor(relationshipTracker.current());
  const growth = await openGrowth(name, dir, deps, original, experiences, stageText);
  const relationship = await openRelationship(name, dir, deps, growth.profile, experiences);
  relationshipTracker = relationship.tracker;
  const { tracker } = growth;
  if (tracker === undefined) {
    return { growth, relationship, growthContext: null };
  }
  // current 쓰기와 대기 초안 재검증. reject하지 않는다.
  await tracker.start();
  return {
    growth,
    relationship,
    growthContext: buildGrowthPromptContext(tracker.current(), tracker.sessionConflicts(), experiences()),
  };
}

/** --persona 이름으로 인격과 기분을 읽어 런타임을 만든다. 실패하면 사용자에게 보일 문구를 돌려준다. */
export async function openPersona(name: string, deps: OpenPersonaDeps): Promise<OpenPersonaResult> {
  if (!isValidPersonaName(name)) {
    return { ok: false, message: `인격 이름은 소문자·숫자·_·- 1~32자여야 합니다: ${name}` };
  }
  const dir = deps.dir ?? personasDir();
  const clock = deps.clock ?? (() => new Date());
  const loaded = await loadProfile(name, dir);
  if (!loaded.ok) {
    if (loaded.reason === "missing") {
      return { ok: false, message: await missingMessage(name, dir) };
    }
    const issues = loaded.issues.map((issue) => `- ${issue.path}: ${issue.message}`);
    return { ok: false, message: [`인격 파일 형식 오류 (${profilePath(name, dir)}):`, ...issues].join("\n") };
  }
  const { state, warning } = await loadMood(name, clock(), dir);
  if (warning !== undefined) {
    deps.onWarning(warning);
  }
  const condition = await openCondition(name, dir, deps);
  const runtimeDeps = (profile: PersonaProfile) => ({
    profile,
    initialState: state,
    saveMood: (next: MoodState) => saveMood(name, next, dir),
    signalSources: createSystemSignalSources,
    judge: createReactionJudge(deps.modelClient, deps.onCost),
    toneJudge: createToneJudge(deps.modelClient, deps.onCost),
    clock,
    onWarning: deps.onWarning,
    condition,
  });
  let memories: Awaited<ReturnType<typeof loadMemories>>;
  try {
    memories = await loadMemories(name, dir);
  } catch (error) {
    // 읽지도 못한 파일을 덮어쓰지 않도록 이번 실행은 기억 기능을 끄고 인격만 연다.
    deps.onWarning(`기억 파일을 읽지 못해 이번 실행은 기억 없이 시작합니다: ${errorText(error)}`);
    const { growth, relationship, growthContext } = await openGrowthAndRelationship(
      name,
      dir,
      deps,
      loaded.profile,
      () => [],
    );
    return {
      ok: true,
      runtime: createPersonaRuntime({
        ...runtimeDeps(growth.profile),
        relationship: relationship.runtimeDeps,
        growth: growthContext,
      }),
      relationship: relationship.commands,
      growth: growth.commands,
      ...(growth.tools === undefined ? {} : { growthTools: growth.tools }),
    };
  }
  if (memories.warning !== undefined) {
    deps.onWarning(memories.warning);
  }
  let experiences: readonly Experience[] = memories.file.experiences;
  const { growth, relationship, growthContext } = await openGrowthAndRelationship(
    name,
    dir,
    deps,
    loaded.profile,
    () => experiences,
  );
  // 기록기와 런타임이 서로를 참조하므로, 기록기의 moodContext는 런타임이 만들어진 뒤에 읽는다.
  let runtime: PersonaRuntime | undefined;
  const recorder = createMemoryRecorder({
    profile: growth.profile,
    initialFile: memories.file,
    readEntries: deps.readEntries ?? defaultReadEntries(deps.onWarning),
    model: createRecordModel(deps.modelClient),
    save: (file) => saveMemories(name, file, dir, clock()),
    reload: () => readMemories(name, dir),
    moodContext: () => runtime?.moodContext() ?? { reasons: [], markers: [] },
    clock,
    onCost: deps.onCost,
    onWarning: deps.onWarning,
    onChange: (file) => {
      experiences = file.experiences;
    },
    onRecorded: (added) => {
      void relationship.tracker?.addExperiences(added);
      void growth.tracker?.addExperiences(added);
    },
  });
  runtime = createPersonaRuntime({
    ...runtimeDeps(growth.profile),
    memory: { recorder, startup: selectStartupMemories(memories.file.experiences), experiences: () => experiences },
    relationship: relationship.runtimeDeps,
    growth: growthContext,
  });
  // 지난 실행에서 기록하지 못한 구간(비정상 종료·종료 직전 등)을 백그라운드로 따라잡는다.
  const catchUpAfter = deps.catchUpAfter ?? Promise.resolve();
  void catchUpAfter.then(
    () => recorder.catchUp(),
    () => recorder.catchUp(),
  );
  return {
    ok: true,
    runtime,
    relationship: relationship.commands,
    growth: growth.commands,
    ...(growth.tools === undefined ? {} : { growthTools: growth.tools }),
  };
}
