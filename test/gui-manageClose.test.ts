import { describe, expect, it, vi } from "vitest";

import { createManageCloseGuard } from "../src/gui/main/manageClose.js";

function guard() {
  const deps = { requestClose: vi.fn(), closeWindow: vi.fn(), quit: vi.fn() };
  return { guard: createManageCloseGuard(deps), deps };
}

describe("관리 창 닫기 막기 (spec 3c-2a)", () => {
  it("고친 것이 없으면 닫기·종료를 막지 않는다", () => {
    const { guard: g, deps } = guard();
    expect(g.onClose()).toBe(false);
    expect(g.onQuit()).toBe(false);
    expect(deps.requestClose).not.toHaveBeenCalled();
  });

  it("고친 것이 있으면 닫기를 막고 화면에 묻는다. closeManage는 창만 닫는다", () => {
    const { guard: g, deps } = guard();
    g.setDirty(true);
    expect(g.onClose()).toBe(true);
    expect(deps.requestClose).toHaveBeenCalledTimes(1);
    g.closeManage();
    expect(deps.closeWindow).toHaveBeenCalledTimes(1);
    expect(deps.quit).not.toHaveBeenCalled();
    // closeManage 뒤에는 막지 않는다(창이 실제로 닫히게)
    expect(g.onClose()).toBe(false);
  });

  it("종료를 막았으면 closeManage 뒤 종료를 이어 간다", () => {
    const { guard: g, deps } = guard();
    g.setDirty(true);
    expect(g.onQuit()).toBe(true);
    expect(deps.requestClose).toHaveBeenCalledTimes(1);
    g.closeManage();
    expect(deps.closeWindow).toHaveBeenCalledTimes(1);
    expect(deps.quit).toHaveBeenCalledTimes(1);
  });

  it("종료를 막고 취소한 뒤 창 닫기로 다시 물으면, 그 closeManage는 종료하지 않는다", () => {
    const { guard: g, deps } = guard();
    g.setDirty(true);
    g.onQuit();
    g.onClose();
    g.closeManage();
    expect(deps.quit).not.toHaveBeenCalled();
  });

  it("화면이 응답하지 않게 되면(reset) 막지 않는다", () => {
    const { guard: g } = guard();
    g.setDirty(true);
    g.reset();
    expect(g.onClose()).toBe(false);
    expect(g.onQuit()).toBe(false);
  });
});
