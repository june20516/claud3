import { describe, expect, it, vi } from "vitest";
import { createWindowManager, type ManagedWindow } from "../src/gui/main/windowManager.js";

function win(id: number, extra: Partial<ManagedWindow> = {}): ManagedWindow {
  return { id, kind: "chat", focus: vi.fn(), ...extra };
}

describe("창 관리자", () => {
  it("다른 창이 잡은 인격은 잡을 수 없고 잡은 창을 돌려준다", () => {
    const m = createWindowManager();
    const w1 = win(1);
    m.add(w1);
    m.add(win(2));
    expect(m.claimPersona(1, "yuri")).toEqual({ ok: true });
    expect(m.claimPersona(1, "yuri")).toEqual({ ok: true });
    const r = m.claimPersona(2, "yuri");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.holder).toBe(w1);
    expect(m.holderOfPersona("yuri")).toBe(w1);
  });

  it("인격을 바꾸면 이전 인격이 풀린다", () => {
    const m = createWindowManager();
    m.add(win(1));
    m.add(win(2));
    m.claimPersona(1, "yuri");
    m.claimPersona(1, "mio");
    expect(m.get(1)?.persona).toBe("mio");
    expect(m.holderOfPersona("yuri")).toBeUndefined();
    expect(m.claimPersona(2, "yuri")).toEqual({ ok: true });
  });

  it("releasePersona는 창을 두고 잡은 인격만 놓는다(인격을 열지 못한 창)", () => {
    const m = createWindowManager();
    m.add(win(1));
    m.add(win(2));
    m.claimPersona(1, "yuri");
    m.releasePersona(1);
    expect(m.get(1)).toBeDefined();
    expect(m.get(1)?.persona).toBeUndefined();
    expect(m.holderOfPersona("yuri")).toBeUndefined();
    expect(m.claimPersona(2, "yuri")).toEqual({ ok: true });
    // 없는 창은 무시한다
    expect(() => m.releasePersona(9)).not.toThrow();
  });

  it("창을 지우면 잡은 인격을 놓는다", () => {
    const m = createWindowManager();
    m.add(win(1));
    m.add(win(2));
    m.claimPersona(1, "yuri");
    m.remove(1);
    expect(m.get(1)).toBeUndefined();
    expect(m.claimPersona(2, "yuri")).toEqual({ ok: true });
  });

  it("add는 창의 인격을 잡고, 이미 잡혀 있으면 던진다", () => {
    const m = createWindowManager();
    m.add(win(1, { persona: "yuri" }));
    expect(m.holderOfPersona("yuri")?.id).toBe(1);
    expect(() => m.add(win(2, { persona: "yuri" }))).toThrow();
    expect(m.get(2)).toBeUndefined();
  });

  it("없는 창 id로 잡으면 던진다", () => {
    expect(() => createWindowManager().claimPersona(9, "yuri")).toThrow();
  });

  it("인격 없는 창은 여러 개 둘 수 있고 시작 창은 chatWindows에서 빠진다", () => {
    const m = createWindowManager();
    m.add(win(1));
    m.add(win(2));
    m.add(win(3, { kind: "start" }));
    expect(m.chatWindows().map((w) => w.id)).toEqual([1, 2]);
  });

  it("세션 창을 찾아 focus하고 exceptId는 제외한다", () => {
    const m = createWindowManager();
    const w1 = win(1);
    m.add(w1);
    m.add(win(2));
    m.setSession(1, "s1");
    expect(m.holderOfSession("s1")).toBe(w1);
    expect(m.get(1)?.sessionId).toBe("s1");
    expect(m.focusIfOpen({ sessionId: "s1" })).toBe(true);
    expect(w1.focus).toHaveBeenCalledTimes(1);
    expect(m.focusIfOpen({ sessionId: "s1" }, 1)).toBe(false);
    expect(w1.focus).toHaveBeenCalledTimes(1);
    m.setSession(1, undefined);
    expect(m.holderOfSession("s1")).toBeUndefined();
  });

  it("세션을 못 찾으면 인격 창으로 간다 (⌘K와 새 창 시트)", () => {
    const m = createWindowManager();
    const w1 = win(1);
    m.add(w1);
    m.add(win(2));
    m.claimPersona(1, "yuri");
    expect(m.focusIfOpen({ persona: "yuri", sessionId: "s9" }, 2)).toBe(true);
    expect(m.focusIfOpen({ persona: "yuri" })).toBe(true);
    expect(w1.focus).toHaveBeenCalledTimes(2);
    expect(m.claimPersona(2, "yuri").ok).toBe(false);
    expect(m.focusIfOpen({ persona: "mio" })).toBe(false);
  });

  it("예약한 인격은 다른 창이 잡을 수 없고 예약한 창을 돌려준다", () => {
    const m = createWindowManager();
    const w1 = win(1);
    m.add(w1);
    m.add(win(2));
    expect(m.reservePersona(1, "yuri")).toEqual({ ok: true });
    expect(m.claimPersona(2, "yuri")).toEqual({ ok: false, holder: w1 });
    expect(m.reservePersona(2, "yuri")).toEqual({ ok: false, holder: w1 });
    expect(m.holderOfPersona("yuri")).toBe(w1);
    expect(m.focusIfOpen({ persona: "yuri" }, 2)).toBe(true);
    expect(w1.focus).toHaveBeenCalledTimes(1);
    expect(() => m.add(win(3, { persona: "yuri" }))).toThrow();
  });

  it("예약은 지금 잡은 인격과 따로다", () => {
    const m = createWindowManager();
    m.add(win(1));
    m.add(win(2));
    m.claimPersona(1, "mio");
    m.reservePersona(1, "yuri");
    expect(m.get(1)?.persona).toBe("mio");
    m.releasePersona(1);
    expect(m.claimPersona(2, "mio")).toEqual({ ok: true });
    expect(m.claimPersona(2, "yuri").ok).toBe(false);
  });

  it("같은 창이 예약한 인격을 잡으면 예약이 잡음으로 바뀐다", () => {
    const m = createWindowManager();
    m.add(win(1));
    m.add(win(2));
    m.reservePersona(1, "yuri");
    expect(m.claimPersona(1, "yuri")).toEqual({ ok: true });
    expect(m.get(1)?.persona).toBe("yuri");
    // 잡음만 남았으므로 놓으면 다른 창이 잡는다
    m.releasePersona(1);
    expect(m.claimPersona(2, "yuri")).toEqual({ ok: true });
  });

  it("예약을 풀거나 창을 지우면 다른 창이 잡을 수 있다", () => {
    const m = createWindowManager();
    m.add(win(1));
    m.add(win(2));
    m.reservePersona(1, "yuri");
    m.releaseReservation(1);
    expect(m.claimPersona(2, "yuri")).toEqual({ ok: true });
    m.reservePersona(1, "mio");
    m.remove(1);
    expect(m.claimPersona(2, "mio")).toEqual({ ok: true });
    // 없는 창은 무시한다
    expect(() => m.releaseReservation(9)).not.toThrow();
  });

  it("다른 창이 잡은 인격은 예약할 수 없고 잡은 창을 돌려주며, 이 창의 앞 예약은 그대로 둔다", () => {
    const m = createWindowManager();
    const w2 = win(2);
    m.add(win(1));
    m.add(w2);
    m.reservePersona(1, "mio");
    m.claimPersona(2, "yuri");
    expect(m.reservePersona(1, "yuri")).toEqual({ ok: false, holder: w2 });
    expect(m.holderOfPersona("mio")?.id).toBe(1);
  });

  it("한 창의 예약은 하나라 새 예약이 앞 예약을 바꾼다", () => {
    const m = createWindowManager();
    m.add(win(1));
    m.add(win(2));
    m.reservePersona(1, "yuri");
    m.reservePersona(1, "mio");
    expect(m.holderOfPersona("yuri")).toBeUndefined();
    expect(m.holderOfPersona("mio")?.id).toBe(1);
  });

  it("이미 잡은 인격을 예약하면 따로 남지 않는다", () => {
    const m = createWindowManager();
    m.add(win(1));
    m.claimPersona(1, "yuri");
    expect(m.reservePersona(1, "yuri")).toEqual({ ok: true });
    m.releasePersona(1);
    expect(m.holderOfPersona("yuri")).toBeUndefined();
  });

  it("관리 창 id는 따로 기억하고 지울 수 있다", () => {
    const m = createWindowManager();
    expect(m.manageWindowId()).toBeUndefined();
    m.setManageWindow(7);
    expect(m.manageWindowId()).toBe(7);
    m.setManageWindow(undefined);
    expect(m.manageWindowId()).toBeUndefined();
  });

  it("관리 창은 인격 잠금과 상관없고 대화 창 목록에 들지 않는다", () => {
    const m = createWindowManager();
    m.add(win(1));
    m.setManageWindow(2);
    expect(m.claimPersona(1, "yuri")).toEqual({ ok: true });
    expect(m.chatWindows().map((window) => window.id)).toEqual([1]);
    expect(m.holderOfPersona("yuri")?.id).toBe(1);
    m.remove(1);
    expect(m.manageWindowId()).toBe(2);
  });

  it("관리 창 id로 remove하면 관리 창도 잊는다", () => {
    const m = createWindowManager();
    m.setManageWindow(3);
    m.remove(3);
    expect(m.manageWindowId()).toBeUndefined();
  });
});
