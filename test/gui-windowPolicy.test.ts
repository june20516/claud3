import { describe, expect, it } from "vitest";
import { cascadeBounds, createReloadLimiter } from "../src/gui/main/windowPolicy.js";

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
