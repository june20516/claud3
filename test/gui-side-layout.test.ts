import { describe, expect, it } from "vitest";

import { CHAT_MIN_WIDTH, clampSideWidth, SIDE_MIN_WIDTH, sideAutoCollapsed } from "../src/gui/renderer/side/layout.js";

describe("보조 패널 배치", () => {
  it("상수는 spec 값이다", () => {
    expect(SIDE_MIN_WIDTH).toBe(280);
    expect(CHAT_MIN_WIDTH).toBe(480);
  });

  it("clampSideWidth는 최소 280, 최대 창 폭의 45%로 자른다", () => {
    expect(clampSideWidth(360, 1000)).toBe(360);
    expect(clampSideWidth(450, 1000)).toBe(450);
    expect(clampSideWidth(451, 1000)).toBe(450);
    expect(clampSideWidth(280, 1000)).toBe(280);
    expect(clampSideWidth(279, 1000)).toBe(280);
  });

  it("창이 좁아 최대가 최소보다 작으면 최소를 쓴다", () => {
    expect(clampSideWidth(360, 500)).toBe(280);
  });

  it("sideAutoCollapsed는 대화 영역이 480보다 좁을 때만 참이다", () => {
    expect(sideAutoCollapsed(1120, 280, 360)).toBe(false);
    expect(sideAutoCollapsed(1119, 280, 360)).toBe(true);
    expect(sideAutoCollapsed(840, 0, 360)).toBe(false);
    expect(sideAutoCollapsed(839, 0, 360)).toBe(true);
  });
});
