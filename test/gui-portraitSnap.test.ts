import { describe, expect, it } from "vitest";

import {
  SNAP_DISTANCE,
  SNAP_INSET,
  SNAP_MS,
  clampInto,
  dragPosition,
  fromRatio,
  nearestSnap,
  nextSnapInDirection,
  snapPoints,
  toRatio,
  type Area,
  type Size,
} from "../src/gui/renderer/persona/portraitSnap.js";

const area: Area = { width: 800, height: 600, inputTop: 480 };
const size: Size = { width: 100, height: 40 };
const maxX = area.width - size.width - SNAP_INSET; // 688
// 아래 경계는 입력창 위
const maxY = area.inputTop - size.height - SNAP_INSET; // 428

describe("portraitSnap 상수", () => {
  it("끌림 거리 24px, 미끄러짐 150ms", () => {
    expect(SNAP_DISTANCE).toBe(24);
    expect(SNAP_MS).toBe(150);
  });
});

describe("snapPoints", () => {
  it("귀퉁이 4·가장자리 가운데 4이고 패널 자리·입력창 바로 위 자리는 겹치는 귀퉁이와 하나다", () => {
    const points = snapPoints(area, size);
    // 아래 귀퉁이가 입력창 위로 올라와 "입력창 바로 위" 왼쪽·오른쪽과 합쳐진다
    expect(points).toHaveLength(8);
    const midX = (SNAP_INSET + maxX) / 2;
    const midY = (SNAP_INSET + maxY) / 2;
    expect(points).toEqual(expect.arrayContaining([
      { x: SNAP_INSET, y: SNAP_INSET },
      { x: maxX, y: SNAP_INSET },
      { x: SNAP_INSET, y: maxY },
      { x: maxX, y: maxY },
      { x: midX, y: SNAP_INSET },
      { x: midX, y: maxY },
      { x: SNAP_INSET, y: midY },
      { x: maxX, y: midY },
    ]));
  });

  it("모든 자리는 입력창 위에 있다", () => {
    for (const point of snapPoints(area, size)) expect(point.y + size.height).toBeLessThanOrEqual(area.inputTop);
  });

  it("영역 아래가 입력창보다 위면 영역 아래가 경계다", () => {
    const short: Area = { width: 800, height: 300, inputTop: 480 };
    for (const point of snapPoints(short, size)) expect(point.y + size.height).toBeLessThanOrEqual(short.height);
  });

  it("모든 자리는 영역 안이다(입력창이 영역 위쪽 밖이어도)", () => {
    const tiny: Area = { width: 200, height: 100, inputTop: -30 };
    for (const point of snapPoints(tiny, size)) {
      expect(point.x).toBeGreaterThanOrEqual(0);
      expect(point.y).toBeGreaterThanOrEqual(0);
      expect(point.x + size.width).toBeLessThanOrEqual(tiny.width);
      expect(point.y + size.height).toBeLessThanOrEqual(tiny.height);
    }
  });
});

describe("nearestSnap·dragPosition", () => {
  it("자리에서 24px이면 당기고 25px이면 당기지 않는다", () => {
    expect(nearestSnap({ x: SNAP_INSET + 24, y: SNAP_INSET }, area, size)).toEqual({ x: SNAP_INSET, y: SNAP_INSET });
    expect(nearestSnap({ x: SNAP_INSET + 25, y: SNAP_INSET }, area, size)).toBeUndefined();
  });

  it("가까운 자리가 있으면 그 쪽으로 당긴 위치와 자리를 준다", () => {
    const raw = { x: SNAP_INSET + 20, y: SNAP_INSET + 10 };
    const result = dragPosition(raw, area, size, false);
    expect(result.snap).toEqual({ x: SNAP_INSET, y: SNAP_INSET });
    // 자리 쪽으로 움직였지만 손을 떼기 전에는 자리에 다 닿지 않는다
    expect(result.pos.x).toBeLessThan(raw.x);
    expect(result.pos.x).toBeGreaterThan(SNAP_INSET);
    expect(result.pos.y).toBeLessThan(raw.y);
  });

  it("25px이면 그대로 둔다", () => {
    const raw = { x: SNAP_INSET + 25, y: SNAP_INSET };
    expect(dragPosition(raw, area, size, false)).toEqual({ pos: raw });
  });

  it("⌥(free)면 가까워도 당기지 않는다", () => {
    const raw = { x: SNAP_INSET + 5, y: SNAP_INSET + 5 };
    expect(dragPosition(raw, area, size, true)).toEqual({ pos: raw });
  });

  it("영역 밖 위치는 먼저 안으로 자른다", () => {
    expect(dragPosition({ x: 5000, y: 300 }, area, size, true).pos).toEqual({ x: maxX, y: 300 });
  });
});

describe("clampInto", () => {
  it("영역을 줄이면 가장 가까운 안쪽으로 당긴다", () => {
    const small: Area = { width: 400, height: 300, inputTop: 240 };
    expect(clampInto({ x: 600, y: 500 }, small, size)).toEqual({ x: 400 - 100 - SNAP_INSET, y: 240 - 40 - SNAP_INSET });
    expect(clampInto({ x: -10, y: 100 }, small, size)).toEqual({ x: SNAP_INSET, y: 100 });
  });

  it("입력창 쪽으로는 내려가지 않는다", () => {
    expect(clampInto({ x: 100, y: 470 }, area, size)).toEqual({ x: 100, y: maxY });
  });

  it("초상화보다 작은 영역이면 왼쪽 위에 둔다", () => {
    expect(clampInto({ x: 50, y: 50 }, { width: 60, height: 20, inputTop: 10 }, size)).toEqual({ x: SNAP_INSET, y: SNAP_INSET });
  });
});

describe("비율 좌표", () => {
  it("toRatio·fromRatio는 왕복한다", () => {
    const pos = { x: 300, y: 200 };
    const ratio = toRatio(pos, area, size);
    expect(ratio.x).toBeGreaterThan(0);
    expect(ratio.x).toBeLessThan(1);
    const back = fromRatio(ratio, area, size);
    expect(back.x).toBeCloseTo(pos.x);
    expect(back.y).toBeCloseTo(pos.y);
  });

  it("오른쪽 아래 끝은 1, 왼쪽 위 끝은 0이고 창 크기가 바뀌어도 같은 쪽에 붙는다", () => {
    expect(toRatio({ x: maxX, y: maxY }, area, size)).toEqual({ x: 1, y: 1 });
    expect(toRatio({ x: SNAP_INSET, y: SNAP_INSET }, area, size)).toEqual({ x: 0, y: 0 });
    const wide: Area = { width: 1200, height: 900, inputTop: 800 };
    expect(fromRatio({ x: 1, y: 1 }, wide, size)).toEqual({ x: 1200 - 100 - SNAP_INSET, y: 800 - 40 - SNAP_INSET });
  });

  it("움직일 수 없는 영역이면 비율은 0이다", () => {
    expect(toRatio({ x: SNAP_INSET, y: SNAP_INSET }, { width: 60, height: 20, inputTop: 0 }, size)).toEqual({ x: 0, y: 0 });
  });
});

describe("nextSnapInDirection", () => {
  it("그 방향으로 가장 가까운 자리를 준다", () => {
    const from = { x: SNAP_INSET, y: SNAP_INSET };
    expect(nextSnapInDirection(from, "right", area, size)).toEqual({ x: (SNAP_INSET + maxX) / 2, y: SNAP_INSET });
    expect(nextSnapInDirection(from, "down", area, size)).toEqual({ x: SNAP_INSET, y: (SNAP_INSET + maxY) / 2 });
  });

  it("그 방향에 자리가 없으면 undefined", () => {
    expect(nextSnapInDirection({ x: SNAP_INSET, y: SNAP_INSET }, "left", area, size)).toBeUndefined();
    expect(nextSnapInDirection({ x: maxX, y: maxY }, "down", area, size)).toBeUndefined();
  });
});
