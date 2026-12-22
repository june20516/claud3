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

describe("화면이 멈췄을 때 (리뷰 I2)", () => {
  function timedGuard() {
    let now = 0;
    const deps = { requestClose: vi.fn(), closeWindow: vi.fn(), quit: vi.fn(), now: () => now, answerTimeoutMs: 3000 };
    return { guard: createManageCloseGuard(deps), deps, advance: (ms: number) => { now += ms; } };
  }

  it("멈춘 동안은 막지 않고, 회복하면 저장 안 한 편집을 다시 지킨다", () => {
    const { guard: g, deps } = timedGuard();
    g.setDirty(true);
    g.setUnresponsive(true);
    expect(g.onClose()).toBe(false);
    g.setUnresponsive(false);
    expect(g.onClose()).toBe(true);
    expect(deps.requestClose).toHaveBeenCalledTimes(1);
  });

  it("막은 뒤 화면이 답하지 않고 시간이 지나면 다음 닫기는 통과시킨다", () => {
    const { guard: g, advance } = timedGuard();
    g.setDirty(true);
    expect(g.onClose()).toBe(true);
    advance(1000);
    // 아직 기다리는 중: 다시 묻는다
    expect(g.onClose()).toBe(true);
    advance(3000);
    expect(g.onClose()).toBe(false);
  });

  it("화면이 답하면(setDirty) 기다림이 풀려 시간이 지나도 다시 막는다", () => {
    const { guard: g, advance } = timedGuard();
    g.setDirty(true);
    expect(g.onQuit()).toBe(true);
    // 화면이 시트를 띄우며 지금 값을 다시 알렸다(취소한 경우도 같다)
    g.setDirty(true);
    advance(10_000);
    expect(g.onClose()).toBe(true);
  });
});
