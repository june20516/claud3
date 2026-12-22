// 창 동작의 순수 규칙: 창 크기, 화면 다시 불러오기 횟수 상한, 새 창 위치 비키기. Electron을 모른다.

export type AppWindowKind = "start" | "chat" | "manage";

interface SavedBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** BrowserWindow 생성 옵션 중 크기·위치 */
export interface WindowSizeOptions {
  x?: number;
  y?: number;
  width: number;
  height: number;
  minWidth?: number;
  minHeight?: number;
}

const START_SIZE = { width: 720, height: 560 };
const DEFAULT_CHAT_SIZE = { width: 1100, height: 760 };
/** 관리 창 기본·최소 크기(spec 4.1) */
const DEFAULT_MANAGE_SIZE = { width: 1040, height: 720 };
const MANAGE_MIN_SIZE = { width: 760, height: 520 };

/** 창 종류별 크기. 시작 창은 고정, 대화·관리 창은 저장한 크기·위치(없으면 기본), 관리 창은 최소 크기를 넘게 */
export function windowSize(kind: AppWindowKind, saved: SavedBounds | undefined): WindowSizeOptions {
  if (kind === "start") return { ...START_SIZE };
  if (kind === "chat") return { ...(saved ?? DEFAULT_CHAT_SIZE) };
  const base = saved ?? DEFAULT_MANAGE_SIZE;
  return {
    ...base,
    width: Math.max(base.width, MANAGE_MIN_SIZE.width),
    height: Math.max(base.height, MANAGE_MIN_SIZE.height),
    minWidth: MANAGE_MIN_SIZE.width,
    minHeight: MANAGE_MIN_SIZE.height,
  };
}

/** 최근 windowMs 안에 max번까지만 허용한다 */
export function createReloadLimiter(params: { max: number; windowMs: number; now?: () => number }): { allow(): boolean } {
  const now = params.now ?? Date.now;
  const times: number[] = [];
  return {
    allow() {
      const current = now();
      while (times.length > 0 && current - (times[0] ?? current) > params.windowMs) times.shift();
      if (times.length >= params.max) return false;
      times.push(current);
      return true;
    },
  };
}

export const CASCADE_OFFSET = 24;

/** 열린 창과 위치(x·y)가 같으면 겹치지 않을 때까지 오른쪽 아래로 비킨다 */
export function cascadeBounds<B extends { x: number; y: number }>(bounds: B, openPositions: { x: number; y: number }[]): B {
  let next = bounds;
  while (openPositions.some((position) => position.x === next.x && position.y === next.y)) {
    next = { ...next, x: next.x + CASCADE_OFFSET, y: next.y + CASCADE_OFFSET };
  }
  return next;
}

/**
 * 새 대화 창의 자리. 저장 위치가 없으면 마지막으로 연 대화 창의 지금 자리를 기준으로 삼고,
 * 열린 창과 겹치면 비킨다. 기준이 없으면 undefined(Electron 기본 배치)
 */
export function nextChatBounds<B extends { x: number; y: number }>(saved: B | undefined, openBounds: B[]): B | undefined {
  const base = saved ?? openBounds.at(-1);
  return base === undefined ? undefined : cascadeBounds(base, openBounds);
}
