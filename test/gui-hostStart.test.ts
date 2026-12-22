import { describe, expect, it, vi } from "vitest";
import { createWindowManager, type ManagedWindow } from "../src/gui/main/windowManager.js";
import { runHostStart, type HostStartParams } from "../src/gui/main/hostStart.js";

function params(overrides: Partial<HostStartParams> = {}) {
  const base = {
    start: vi.fn(async () => undefined),
    isCurrent: vi.fn(() => true),
    openFailed: vi.fn(() => false),
    releasePersona: vi.fn(),
    sync: vi.fn(),
    notifyError: vi.fn(),
  };
  return { ...base, ...overrides };
}

describe("runHostStart", () => {
  it("start가 던져도 인격 잠금을 풀고 오류를 알리고 세션을 맞춘다", async () => {
    const p = params({ start: vi.fn(async () => { throw new Error("열기 실패"); }) });
    expect(await runHostStart(p)).toBe(false);
    expect(p.releasePersona).toHaveBeenCalledTimes(1);
    expect(p.notifyError).toHaveBeenCalledTimes(1);
    expect(p.notifyError).toHaveBeenCalledWith(expect.objectContaining({ message: "열기 실패" }));
    expect(p.sync).toHaveBeenCalledTimes(1);
    // 오류를 알린 뒤 세션을 맞춘다
    const order: string[] = [];
    const q = params({
      start: vi.fn(async () => { throw new Error("x"); }),
      notifyError: vi.fn(() => { order.push("notify"); }),
      sync: vi.fn(() => { order.push("sync"); }),
    });
    await runHostStart(q);
    expect(order).toEqual(["notify", "sync"]);
  });

  it("인격을 열지 못했으면 잠금을 풀고 false", async () => {
    const p = params({ openFailed: vi.fn(() => true) });
    expect(await runHostStart(p)).toBe(false);
    expect(p.releasePersona).toHaveBeenCalledTimes(1);
  });

  it("정상이면 잠금을 풀지 않고 true", async () => {
    const p = params();
    expect(await runHostStart(p)).toBe(true);
    expect(p.releasePersona).not.toHaveBeenCalled();
    expect(p.sync).toHaveBeenCalledTimes(1);
  });

  it("그사이 같은 창의 호스트가 바뀌었으면 새 호스트의 잠금이므로 풀지 않는다", async () => {
    const p = params({ isCurrent: vi.fn(() => false), openFailed: vi.fn(() => true) });
    expect(await runHostStart(p)).toBe(false);
    expect(p.releasePersona).not.toHaveBeenCalled();
  });

  it("start가 던진 뒤 잠금을 풀면 같은 인격을 다른 창이 열 수 있다", async () => {
    const manager = createWindowManager();
    const win = (id: number): ManagedWindow => ({ id, kind: "chat", cwd: "/p", focus: () => undefined });
    manager.add(win(1));
    manager.add(win(2));
    expect(manager.claimPersona(1, "rapi")).toEqual({ ok: true });
    expect(manager.claimPersona(2, "rapi").ok).toBe(false);
    await runHostStart(params({
      start: vi.fn(async () => { throw new Error("열기 실패"); }),
      releasePersona: () => manager.releasePersona(1),
    }));
    expect(manager.claimPersona(2, "rapi")).toEqual({ ok: true });
  });

  it("잠금을 푸는 중 던져도 오류를 알리고 세션 맞추기는 한다", async () => {
    const boom = new Error("해제 실패");
    const p = params({ openFailed: vi.fn(() => true), releasePersona: vi.fn(() => { throw boom; }) });
    await runHostStart(p);
    expect(p.notifyError).toHaveBeenCalledWith(boom);
    expect(p.sync).toHaveBeenCalledTimes(1);
  });

  it("sync가 던져도 처리되지 않은 reject가 되지 않고 notifyError로 넘어간다", async () => {
    const boom = new Error("sync 실패");
    const p = params({ sync: vi.fn(() => { throw boom; }) });
    await expect(runHostStart(p)).resolves.toBe(true);
    expect(p.notifyError).toHaveBeenCalledWith(boom);
  });
});
