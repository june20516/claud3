import { isRecord } from "../../harness/guards.js";
import { readJsonFile, writeFileAtomic } from "../../harness/store/jsonFile.js";
import { SIDE_TABS, defaultPanels, mergeSummaryBlocks, type MainToRenderer, type PanelsState } from "../shared/ipc.js";

/** GUI만 쓰는 상태. 앱 설정 폴더의 `gui/state.json`에 저장한다(Electron을 모른다). */
export interface AppState {
  recentProjects: { path: string; lastUsedAt: string; lastPersona?: string }[];
  lastPersona?: string;
  panels: PanelsState;
  windowBounds?: { x: number; y: number; width: number; height: number };
}

export const RECENT_PROJECT_LIMIT = 20;

function defaultState(): AppState {
  return { recentProjects: [], panels: defaultPanels() };
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isRatio(value: unknown): value is number {
  return isFiniteNumber(value) && value >= 0 && value <= 1;
}

/** `unknown`을 AppState로 좁힌다. 항목 단위로 버리고 경고하며, 모르는 최상위 키는 버린다. */
export function parseAppState(raw: unknown, warn: (message: string) => void): AppState {
  const state = defaultState();
  if (!isRecord(raw)) {
    warn("앱 상태 파일의 모양이 맞지 않아 기본값으로 시작합니다");
    return state;
  }

  if (Array.isArray(raw.recentProjects)) {
    for (const item of raw.recentProjects) {
      if (isRecord(item) && typeof item.path === "string" && typeof item.lastUsedAt === "string") {
        state.recentProjects.push({
          path: item.path,
          lastUsedAt: item.lastUsedAt,
          ...(typeof item.lastPersona === "string" ? { lastPersona: item.lastPersona } : {}),
        });
      } else {
        warn("최근 프로젝트 항목 하나의 모양이 맞지 않아 버립니다");
      }
    }
    state.recentProjects = state.recentProjects.slice(0, RECENT_PROJECT_LIMIT);
  }

  if (typeof raw.lastPersona === "string") state.lastPersona = raw.lastPersona;

  if (isRecord(raw.panels)) {
    if (isFiniteNumber(raw.panels.personaWidth) && raw.panels.personaWidth > 0) state.panels.personaWidth = raw.panels.personaWidth;
    if (typeof raw.panels.personaCollapsed === "boolean") state.panels.personaCollapsed = raw.panels.personaCollapsed;
    const { sideWidth, sideCollapsed, sideTab, summaryBlocks, portrait } = raw.panels;
    if (isFiniteNumber(sideWidth) && sideWidth > 0) state.panels.sideWidth = sideWidth;
    else if (sideWidth !== undefined) warn("보조 패널 폭이 맞지 않아 기본값을 씁니다");
    if (typeof sideCollapsed === "boolean") state.panels.sideCollapsed = sideCollapsed;
    const tab = SIDE_TABS.find((known) => known === sideTab);
    if (tab !== undefined) state.panels.sideTab = tab;
    else if (sideTab !== undefined) warn("보조 패널 탭이 맞지 않아 기본값을 씁니다");
    state.panels.summaryBlocks = mergeSummaryBlocks(summaryBlocks);
    if (isRecord(portrait) && isRatio(portrait.x) && isRatio(portrait.y)) state.panels.portrait = { x: portrait.x, y: portrait.y };
    else if (portrait !== undefined) warn("초상화 위치가 맞지 않아 기본값을 씁니다");
  }

  const bounds = raw.windowBounds;
  if (
    isRecord(bounds) &&
    isFiniteNumber(bounds.x) &&
    isFiniteNumber(bounds.y) &&
    isFiniteNumber(bounds.width) &&
    bounds.width > 0 &&
    isFiniteNumber(bounds.height) &&
    bounds.height > 0
  ) {
    state.windowBounds = { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
  }
  return state;
}

export function createAppStateStore(params: { file: string; onWarning: (message: string) => void }): {
  read(): Promise<AppState>;
  update(patch: (state: AppState) => AppState): Promise<AppState>;
} {
  const { file, onWarning } = params;
  // 같은 파일 문제는 경고를 한 번만 낸다. 정상으로 쓰고 나면 다시 낼 수 있다.
  const warned = new Set<string>();
  const warnOnce = (message: string) => {
    if (warned.has(message)) return;
    warned.add(message);
    onWarning(message);
  };

  async function read(): Promise<AppState> {
    // 깨진 파일은 그 자리에 두고(손으로 고치게) 기본값으로 시작한다. 다음 update가 정상 파일로 덮는다.
    const result = await readJsonFile<AppState>(
      file,
      (value) => ({ value: parseAppState(value, warnOnce), warnings: [] }),
      defaultState(),
    );
    for (const message of result.warnings) warnOnce(message);
    return result.value;
  }

  // Electron main 프로세스 하나만 쓰므로 프로세스 안 대기 사슬로 직렬화한다.
  let chain: Promise<unknown> = Promise.resolve();

  function update(patch: (state: AppState) => AppState): Promise<AppState> {
    const run = chain.then(async () => {
      const next = patch(await read());
      await writeFileAtomic(file, `${JSON.stringify(next, null, 2)}\n`);
      warned.clear();
      return next;
    });
    chain = run.catch(() => undefined); // 실패해도 다음 update는 이어서 돈다
    return run;
  }

  return { read, update };
}

/** 대화 창이 ready()를 부르면 보낼 패널 폭·접힘 메시지 */
export async function panelsStateMessage(store: { read(): Promise<AppState> }): Promise<MainToRenderer> {
  const { panels } = await store.read();
  return { channel: "panels:state", panels };
}

/** 프로젝트를 최근 목록 맨 앞으로 옮기고 인격·시각을 갱신한다(앱 전체 `lastPersona`도). 순수 함수. */
export function touchRecentProject(state: AppState, path: string, persona: string, now: Date): AppState {
  const entry = { path, lastUsedAt: now.toISOString(), lastPersona: persona };
  const others = state.recentProjects.filter((project) => project.path !== path);
  return {
    ...state,
    recentProjects: [entry, ...others].slice(0, RECENT_PROJECT_LIMIT),
    lastPersona: persona,
  };
}
