// 창 동작의 순수 규칙: 화면 다시 불러오기 횟수 상한, 새 창 위치 비키기. Electron을 모른다.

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
