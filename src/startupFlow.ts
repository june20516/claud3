/**
 * 시작 흐름 (spec 2 4절 "언제 확인하는가", 5절 "처음 여는 프로젝트"). 화면이 세션을 열기 전에 부른다.
 * 순서: 첫 실행이면 `/import` 흐름 → 신뢰 질문 → 전역 규칙 적용 질문. 첫 실행이 아니면 가져올 것이 바뀌었는지 백그라운드로 확인한다.
 */
import { relative } from "node:path";
import { findProjectRoot } from "./harness/config/rulebook.js";
import type { HarnessStore } from "./harness/store/store.js";
import type { ProjectSettings } from "./harness/store/types.js";
import { askChoice, checkImportChanges, runImportFlow, type ImportFlowDeps, type ImportFlowIo } from "./importFlow.js";

export interface StartupFlowDeps {
  store: HarnessStore;
  cwd: string;
  /** stdin·stdout이 모두 TTY인지. 아니면 아무것도 묻지 않고 저장하지 않는다 */
  interactive: boolean;
  importDeps: ImportFlowDeps;
  /** 신뢰하면 이 프로젝트에서 읽을 파일(절대 경로). 비면 신뢰를 묻지 않는다 */
  listProjectSettingFiles: (projectRoot: string) => Promise<string[]>;
  /** 전역 `permissions.json`의 규칙 수 */
  globalRuleCount: () => Promise<number>;
  /** 백그라운드 확인의 안내 줄(알림 채널) */
  notify: (line: string) => void;
}

export const HARNESS_EMPTY_NOTICE = "하네스가 비어 있습니다 — /import로 가져올 수 있습니다";
export const TRUST_QUESTION = "이 프로젝트의 설정(MCP·훅·스킬·권한 규칙)을 읽을까요?";
export function globalRulesQuestion(count: number): string {
  return `전역 기본 권한 규칙(${count}개)을 이 프로젝트에 적용할까요?`;
}

const HEADER = "프로젝트";
const TRUST = "신뢰";
const DISTRUST = "신뢰하지 않음";
const APPLY = "적용";
const NOT_APPLY = "적용하지 않음";

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 프로젝트 설정 저장 실패. 읽기 실패와 문구를 나눈다 */
class ProjectSaveError extends Error {}

async function saveProject(
  store: HarnessStore,
  projectRoot: string,
  change: (previous: ProjectSettings) => ProjectSettings,
): Promise<void> {
  try {
    await store.updateProject(projectRoot, change);
  } catch (error) {
    throw new ProjectSaveError(errorText(error));
  }
}

/** 전역 `permissions.json`의 allow·ask·deny 규칙 수 */
export async function countGlobalRules(store: HarnessStore): Promise<number> {
  const { allow, ask, deny } = await store.readPermissions();
  return allow.length + ask.length + deny.length;
}

/** 첫 실행 가져오기. 어떻게 끝나든 `sources.json`을 만들어 다음 시작은 첫 실행으로 보지 않는다 */
async function runFirstImport(io: ImportFlowIo, deps: StartupFlowDeps): Promise<void> {
  let showEmptyNotice = false;
  try {
    const summary = await runImportFlow(io, deps.importDeps);
    // 건너뛰거나 질문 창을 닫았고 가져온 것이 없으면 하네스가 비어 있다
    const stopped = summary.outcome === "skipped" || summary.outcome === "cancelled";
    showEmptyNotice = stopped && summary.imported === 0;
  } catch (error) {
    io.print(`가져오기를 마치지 못했습니다: ${errorText(error)}`);
    showEmptyNotice = true;
  }
  try {
    // 파일이 없으면 `{ items: {} }`로, 가져오기가 쓴 것이 있으면 그대로 다시 쓴다
    await deps.store.updateSources((previous) => previous);
  } catch (error) {
    io.print(`sources.json을 만들지 못했습니다: ${errorText(error)}`);
  }
  if (showEmptyNotice) io.print(HARNESS_EMPTY_NOTICE);
}

/** 신뢰 질문. 질문 창을 닫으면 false를 돌려주고 저장하지 않는다(다음에 다시 묻는다) */
async function askTrust(io: ImportFlowIo, deps: StartupFlowDeps, projectRoot: string): Promise<boolean> {
  const files = await deps.listProjectSettingFiles(projectRoot);
  if (files.length === 0) {
    // 읽을 것이 없으면 묻지 않는다. 파일이 생겨도 null로 되돌리지 않는다(/trust로 바꾼다)
    await saveProject(deps.store, projectRoot, (previous) => ({ ...previous, trusted: false }));
    return true;
  }
  io.print("이 프로젝트에서 읽을 파일:");
  for (const file of files) io.print(`  ${relative(projectRoot, file) || file}`);
  const answer = await askChoice(io, HEADER, TRUST_QUESTION, [TRUST, DISTRUST]);
  if (answer === undefined) return false;
  await saveProject(deps.store, projectRoot, (previous) => ({ ...previous, trusted: answer === TRUST }));
  return true;
}

async function askApplyGlobal(io: ImportFlowIo, deps: StartupFlowDeps, projectRoot: string): Promise<void> {
  const count = await deps.globalRuleCount();
  const answer = await askChoice(io, HEADER, globalRulesQuestion(count), [APPLY, NOT_APPLY]);
  if (answer === undefined) return;
  await saveProject(deps.store, projectRoot, (previous) => ({ ...previous, applyGlobal: answer === APPLY }));
}

/** 처음 여는 프로젝트 질문(spec 5절). 키는 구성 해석과 같은 프로젝트 루트다 */
async function askNewProject(io: ImportFlowIo, deps: StartupFlowDeps): Promise<void> {
  const projectRoot = await findProjectRoot(deps.cwd);
  const settings = await deps.store.readProject(projectRoot);
  if (settings.trusted === null) {
    const answered = await askTrust(io, deps, projectRoot);
    if (!answered) return;
  }
  if (settings.applyGlobal !== null) return;
  // apply면 묻지 않고 적용한다(null이면 구성 해석이 전역 규칙을 적용한다)
  if ((await deps.store.readPermissions()).newProjects !== "ask") return;
  await askApplyGlobal(io, deps, projectRoot);
}

/** 가져올 것이 바뀌었으면 안내 줄 하나. 화면을 막지 않는다 */
function checkChangesInBackground(deps: StartupFlowDeps): void {
  checkImportChanges(deps.importDeps).then(
    (line) => {
      if (line !== undefined) deps.notify(line);
    },
    (error: unknown) => deps.importDeps.onWarning(`가져올 설정을 확인하지 못했습니다: ${errorText(error)}`),
  );
}

/** abort되면 resolve한다 */
function untilAborted(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) resolve();
    else signal.addEventListener("abort", () => resolve(), { once: true });
  });
}

/**
 * 시작 흐름. `io.signal`이 abort되면 걸려 있는 단계(소스 훑기·룰북 합치기 모델 호출 등)를 기다리지 않고 그때까지의 상태로 끝낸다.
 * 걸려 있던 단계는 뒤에서 마저 끝나지만 다음 질문은 묻지 않는다(질문은 abort된 signal을 보고 바로 돌아온다)
 */
export async function runStartupFlow(io: ImportFlowIo, deps: StartupFlowDeps): Promise<void> {
  // abort 뒤에 늦게 끝난 단계가 이미 열린 세션 화면에 줄(가져오기 결과·비어 있음 안내·파일 목록)을 내지 않게 한다
  const guarded: ImportFlowIo = {
    ...io,
    print: (text) => {
      if (!io.signal.aborted) io.print(text);
    },
  };
  await Promise.race([runSteps(guarded, deps), untilAborted(io.signal)]);
}

async function runSteps(io: ImportFlowIo, deps: StartupFlowDeps): Promise<void> {
  const firstRun = await deps.store.isEmpty();
  if (!deps.interactive) {
    // 묻지도 저장하지도 않는다. 첫 실행은 다음 TTY 실행으로 미룬다
    if (!firstRun) checkChangesInBackground(deps);
    return;
  }
  if (firstRun) await runFirstImport(io, deps);
  if (io.signal.aborted) return;
  try {
    await askNewProject(io, deps);
  } catch (error) {
    const reason = errorText(error);
    io.print(
      error instanceof ProjectSaveError
        ? `프로젝트 설정을 저장하지 못했습니다: ${reason}`
        : `처음 여는 프로젝트 질문을 마치지 못했습니다: ${reason}`,
    );
  }
  if (!firstRun) checkChangesInBackground(deps);
}
