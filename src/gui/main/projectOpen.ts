// 프로젝트 열기·목록 카드에 쓰는 순수 도우미. Electron·파일을 모른다(있는지 확인은 주입).
import { basename } from "node:path";
import type { RecordSummary } from "../../harness/record/store.js";
import { shortenDirectory } from "../../workspaceInfo.js";
import type { RecentProject, SessionCard } from "../shared/ipc.js";
import type { AppState } from "./appState.js";

const UNTITLED = "(제목 없음)";
export const OTHER_RUNNER_REASON = "다른 실행기로 만든 대화라 이어갈 수 없어요";

/** 프로젝트 마지막 → 앱 마지막 → 이름순 첫 인격. 목록에 없는 이름은 건너뛴다 */
export function choosePersona(params: {
  project?: { lastPersona?: string };
  appLastPersona?: string;
  personas: string[];
}): string | undefined {
  const { personas } = params;
  for (const candidate of [params.project?.lastPersona, params.appLastPersona]) {
    if (candidate !== undefined && personas.includes(candidate)) return candidate;
  }
  return [...personas].sort()[0];
}

/** 인격 시트 순서: 앱 마지막 → 최근 프로젝트에서 쓴 순서 → 이름순 */
export function orderPersonaNames(names: string[], state: AppState): string[] {
  const recent = [state.lastPersona, ...state.recentProjects.map((project) => project.lastPersona)];
  const ordered: string[] = [];
  for (const name of recent) {
    if (name !== undefined && names.includes(name) && !ordered.includes(name)) ordered.push(name);
  }
  for (const name of [...names].sort()) {
    if (!ordered.includes(name)) ordered.push(name);
  }
  return ordered;
}

/** 최근 프로젝트 카드. label은 폴더 이름, pathLabel은 홈을 ~로 줄인 경로, 폴더가 없으면 missing */
export function recentProjectCards(state: AppState, exists: (path: string) => boolean, homeDir: string): RecentProject[] {
  return state.recentProjects.map((project) => {
    const card: RecentProject = {
      path: project.path,
      label: basename(project.path) || project.path,
      pathLabel: shortenDirectory(project.path, homeDir),
      lastUsedAt: project.lastUsedAt,
      missing: !exists(project.path),
    };
    if (project.lastPersona !== undefined) card.lastPersona = project.lastPersona;
    return card;
  });
}

function titleOf(title: string): string {
  const firstLine = title.trim().split("\n")[0]?.trim() ?? "";
  return firstLine === "" ? UNTITLED : firstLine;
}

/** 기록 요약 → 세션 카드(최신순). 지금 실행기로 만든 기록만 이어갈 수 있다 */
export function sessionCards(
  summaries: RecordSummary[],
  options: { runnerId: string; windowOfSession(sessionId: string): number | undefined; excludeSessionId?: string },
): SessionCard[] {
  return summaries
    .filter((summary) => summary.sessionId !== options.excludeSessionId)
    .sort((a, b) => b.lastModified - a.lastModified)
    .map((summary) => {
      const resumable = summary.runnerId === options.runnerId;
      const card: SessionCard = {
        sessionId: summary.sessionId,
        title: titleOf(summary.title),
        lastModified: summary.lastModified,
        resumable,
      };
      if (summary.persona !== undefined) card.persona = summary.persona;
      if (!resumable) card.reason = OTHER_RUNNER_REASON;
      const windowId = options.windowOfSession(summary.sessionId);
      if (windowId !== undefined) card.openInWindow = windowId;
      return card;
    });
}
