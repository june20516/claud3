import { describe, expect, it, vi } from "vitest";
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
    await runHostStart(p);
    expect(p.releasePersona).toHaveBeenCalledTimes(1);
    expect(p.notifyError).toHaveBeenCalledTimes(1);
    expect(p.sync).toHaveBeenCalledTimes(1);
  });

  it("인격을 열지 못했으면 잠금을 푼다", async () => {
    const p = params({ openFailed: vi.fn(() => true) });
    await runHostStart(p);
    expect(p.releasePersona).toHaveBeenCalledTimes(1);
  });

  it("정상이면 잠금을 풀지 않는다", async () => {
    const p = params();
    await runHostStart(p);
    expect(p.releasePersona).not.toHaveBeenCalled();
    expect(p.sync).toHaveBeenCalledTimes(1);
  });

  it("그사이 같은 창의 호스트가 바뀌었으면 새 호스트의 잠금이므로 풀지 않는다", async () => {
    const p = params({ isCurrent: vi.fn(() => false), openFailed: vi.fn(() => true) });
    await runHostStart(p);
    expect(p.releasePersona).not.toHaveBeenCalled();
  });
});
