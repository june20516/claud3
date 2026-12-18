import { createContext } from "react";

import type { SideTab } from "../../shared/ipc.js";

/** 보조 패널 최소 폭(px) */
export const SIDE_MIN_WIDTH = 280;
/** 대화 영역 최소 폭(px). 이보다 좁아지면 보조 패널을 자동으로 접는다 */
export const CHAT_MIN_WIDTH = 480;
/** 보조 패널 최대 폭: 창 폭의 이 비율 */
const SIDE_MAX_RATIO = 0.45;

/** 보조 패널 최대 폭: 창 폭의 45%. 창이 좁아 최소보다 작으면 최소 */
export function sideMaxWidth(windowWidth: number): number {
  return Math.max(SIDE_MIN_WIDTH, Math.floor(windowWidth * SIDE_MAX_RATIO));
}

/** 보조 패널 폭을 최소 280, 최대 sideMaxWidth로 자른다 */
export function clampSideWidth(width: number, windowWidth: number): number {
  return Math.max(SIDE_MIN_WIDTH, Math.min(width, sideMaxWidth(windowWidth)));
}

/** 인격 패널과 보조 패널을 빼고 남는 대화 영역이 최소 폭보다 좁으면 참 */
export function sideAutoCollapsed(windowWidth: number, personaWidth: number, sideWidth: number): boolean {
  return windowWidth - personaWidth - sideWidth < CHAT_MIN_WIDTH;
}

/** 다른 곳(도구 줄·계획 카드·상태 줄 등)에서 보조 패널의 탭을 여는 요청 */
export interface SideOpenRequest {
  tab: SideTab;
  path?: string;
  toolUseId?: string;
  agentId?: string;
}

/** 대화 안 깊은 곳(도구 줄)까지 보조 패널 열기 함수를 넘긴다. 없으면 열기 버튼을 그리지 않는다 */
export const OpenSideContext = createContext<((request: SideOpenRequest) => void) | undefined>(undefined);
