/**
 * 떠 있는 초상화의 붙는 자리와 끌림 계산(I/O 없음).
 * 좌표는 대화 영역 안 px, 초상화 왼쪽 위 기준이다.
 */

/** 대화 영역 크기와 그 영역 기준 입력창 위 y */
export interface Area {
  width: number;
  height: number;
  inputTop: number;
}

export interface Size {
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

export type Direction = "left" | "right" | "up" | "down";

/** 초상화 중심이 붙는 자리 중심에서 이 거리 안이면 끌린다 */
export const SNAP_DISTANCE = 24;
/** 손을 떼면 붙는 자리로 미끄러지는 시간 */
export const SNAP_MS = 150;
/** 영역 가장자리에서 띄우는 간격. 초상화는 이 안쪽에서만 움직인다 */
export const SNAP_INSET = 12;
/** 끄는 동안 붙는 자리 쪽으로 당기는 정도(0이면 안 당김, 1이면 자리에 붙음) */
export const SNAP_PULL = 0.5;

interface Bounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

/**
 * 초상화가 움직일 수 있는 범위. 아래 경계는 입력창 위(영역 아래가 더 위면 영역 아래)라 입력창을 가리지 않는다.
 * 영역이 초상화보다 작으면 왼쪽 위 한 점이다.
 */
function boundsOf(area: Area, size: Size): Bounds {
  const minX = SNAP_INSET;
  const minY = SNAP_INSET;
  return {
    minX,
    minY,
    maxX: Math.max(minX, area.width - size.width - SNAP_INSET),
    maxY: Math.max(minY, Math.min(area.height, area.inputTop) - size.height - SNAP_INSET),
  };
}

function clampNumber(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** 영역 안 가장 가까운 자리로 자른다 */
export function clampInto(pos: Point, area: Area, size: Size): Point {
  const bounds = boundsOf(area, size);
  return {
    x: clampNumber(pos.x, bounds.minX, bounds.maxX),
    y: clampNumber(pos.y, bounds.minY, bounds.maxY),
  };
}

/**
 * 붙는 자리: 네 귀퉁이, 네 가장자리 가운데, 입력창 바로 위 왼쪽·오른쪽, 패널 자리(왼쪽 위).
 * 모두 움직일 수 있는 범위 안으로 자르고 같은 자리는 하나로 둔다
 * (아래 경계가 입력창 위라 보통 아래 귀퉁이와 입력창 바로 위 자리가 하나가 된다).
 */
export function snapPoints(area: Area, size: Size): Point[] {
  const { minX, maxX, minY, maxY } = boundsOf(area, size);
  const midX = (minX + maxX) / 2;
  const midY = (minY + maxY) / 2;
  const aboveInput = area.inputTop - size.height;
  const candidates: Point[] = [
    { x: minX, y: minY }, // 패널 자리이자 왼쪽 위 귀퉁이
    { x: maxX, y: minY },
    { x: minX, y: maxY },
    { x: maxX, y: maxY },
    { x: midX, y: minY },
    { x: midX, y: maxY },
    { x: minX, y: midY },
    { x: maxX, y: midY },
    { x: minX, y: aboveInput },
    { x: maxX, y: aboveInput },
  ];
  const points: Point[] = [];
  for (const candidate of candidates) {
    const point = clampInto(candidate, area, size);
    if (!points.some((known) => known.x === point.x && known.y === point.y)) points.push(point);
  }
  return points;
}

/** 초상화 중심과 자리 중심 거리가 SNAP_DISTANCE 이하인 가장 가까운 자리 */
export function nearestSnap(pos: Point, area: Area, size: Size): Point | undefined {
  let best: Point | undefined;
  let bestDistance = SNAP_DISTANCE;
  for (const point of snapPoints(area, size)) {
    const d = distance(pos, point);
    if (d <= bestDistance) {
      best = point;
      bestDistance = d;
    }
  }
  return best;
}

/**
 * 끄는 중 위치. free(⌥)면 끌림 없이 영역 안으로 자르기만 하고,
 * 아니면 가까운 자리 쪽으로 SNAP_PULL만큼 당긴 위치와 그 자리(힌트·놓을 때 쓸 곳)를 준다.
 */
export function dragPosition(raw: Point, area: Area, size: Size, free: boolean): { pos: Point; snap?: Point } {
  const pos = clampInto(raw, area, size);
  if (free) return { pos };
  const snap = nearestSnap(pos, area, size);
  if (snap === undefined) return { pos };
  return {
    pos: { x: pos.x + (snap.x - pos.x) * SNAP_PULL, y: pos.y + (snap.y - pos.y) * SNAP_PULL },
    snap,
  };
}

/** 움직일 수 있는 범위 기준 0~1 비율. 범위가 없으면 0 */
export function toRatio(pos: Point, area: Area, size: Size): Point {
  const { minX, maxX, minY, maxY } = boundsOf(area, size);
  const ratio = (value: number, min: number, max: number): number =>
    max > min ? clampNumber((value - min) / (max - min), 0, 1) : 0;
  return { x: ratio(pos.x, minX, maxX), y: ratio(pos.y, minY, maxY) };
}

/** 비율 → 영역 안 px */
export function fromRatio(ratio: Point, area: Area, size: Size): Point {
  const { minX, maxX, minY, maxY } = boundsOf(area, size);
  return {
    x: minX + clampNumber(ratio.x, 0, 1) * (maxX - minX),
    y: minY + clampNumber(ratio.y, 0, 1) * (maxY - minY),
  };
}

const DIRECTION_VECTORS: Record<Direction, Point> = {
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
  up: { x: 0, y: -1 },
  down: { x: 0, y: 1 },
};

/** 지금 위치에서 그 방향 성분이 양수인 자리 중 가장 가까운 것. 없으면 undefined */
export function nextSnapInDirection(pos: Point, direction: Direction, area: Area, size: Size): Point | undefined {
  const vector = DIRECTION_VECTORS[direction];
  let best: Point | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const point of snapPoints(area, size)) {
    const along = (point.x - pos.x) * vector.x + (point.y - pos.y) * vector.y;
    if (along < 1) continue; // 1px 미만 차이는 같은 자리로 본다
    const d = distance(pos, point);
    if (d < bestDistance) {
      best = point;
      bestDistance = d;
    }
  }
  return best;
}
