import { describe, expect, it } from "vitest";
import { cascadeBounds, createReloadLimiter, nextChatBounds, windowSize } from "../src/gui/main/windowPolicy.js";

describe("createReloadLimiter", () => {
  it("1분에 3번까지만 허용하고, 1분이 지나면 다시 허용한다", () => {
    let now = 0;
    const limiter = createReloadLimiter({ max: 3, windowMs: 60_000, now: () => now });
    expect([limiter.allow(), limiter.allow(), limiter.allow()]).toEqual([true, true, true]);
    now = 59_000;
    expect(limiter.allow()).toBe(false);
    now = 60_001;
    expect(limiter.allow()).toBe(true);
  });
});

describe("cascadeBounds", () => {
  const saved = { x: 100, y: 80, width: 1000, height: 700 };

  it("열린 창과 위치가 겹치지 않으면 그대로", () => {
    expect(cascadeBounds(saved, [])).toEqual(saved);
    expect(cascadeBounds(saved, [{ x: 0, y: 0 }])).toEqual(saved);
  });

  it("같은 위치에 창이 있으면 24px씩 비킨다", () => {
    expect(cascadeBounds(saved, [{ x: 100, y: 80 }])).toEqual({ ...saved, x: 124, y: 104 });
    expect(cascadeBounds(saved, [{ x: 100, y: 80 }, { x: 124, y: 104 }])).toEqual({ ...saved, x: 148, y: 128 });
  });
});

describe("nextChatBounds", () => {
  const open = { x: 50, y: 60, width: 900, height: 600 };

  it("저장 위치가 없고 열린 창도 없으면 undefined(기본 배치)", () => {
    expect(nextChatBounds(undefined, [])).toBeUndefined();
  });

  it("저장 위치가 없으면 열린 창의 현재 bounds를 기준으로 24px 비킨다", () => {
    expect(nextChatBounds(undefined, [open])).toEqual({ x: 74, y: 84, width: 900, height: 600 });
  });

  it("저장 위치가 있으면 그것을 기준으로 겹칠 때만 비킨다", () => {
    const saved = { x: 50, y: 60, width: 1000, height: 700 };
    expect(nextChatBounds(saved, [open])).toEqual({ ...saved, x: 74, y: 84 });
  });
});

describe("windowSize", () => {
  it("관리 창은 저장 크기가 없으면 1040×720, 최소 760×520", () => {
    expect(windowSize("manage", undefined)).toEqual({ width: 1040, height: 720, minWidth: 760, minHeight: 520 });
  });

  it("관리 창의 저장 크기·위치를 쓰되 최소보다 작으면 최소로", () => {
    expect(windowSize("manage", { x: 10, y: 20, width: 900, height: 600 })).toEqual({
      x: 10, y: 20, width: 900, height: 600, minWidth: 760, minHeight: 520,
    });
    expect(windowSize("manage", { x: 10, y: 20, width: 500, height: 300 })).toMatchObject({ width: 760, height: 520 });
  });

  it("시작 창은 고정 크기, 대화 창은 저장 크기나 기본 크기", () => {
    expect(windowSize("start", { x: 0, y: 0, width: 1, height: 1 })).toEqual({ width: 720, height: 560 });
    expect(windowSize("chat", undefined)).toEqual({ width: 1100, height: 760 });
    const saved = { x: 5, y: 6, width: 1200, height: 800 };
    expect(windowSize("chat", saved)).toEqual(saved);
  });
});
