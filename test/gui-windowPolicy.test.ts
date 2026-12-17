import { describe, expect, it } from "vitest";
import { cascadeBounds, createReloadLimiter, nextChatBounds } from "../src/gui/main/windowPolicy.js";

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
