import { describe, expect, it, vi } from "vitest";
import {
  createHookDispatcher,
  type HookHandler,
  type HookInput,
  type HookOutcome,
} from "../src/harness/hooks.js";

const input: HookInput = {
  point: "UserPromptSubmit",
  sessionId: "s1",
  cwd: "/tmp",
  prompt: "안녕",
  source: "human",
};
const signal = new AbortController().signal;

function handler(outcome: HookOutcome | Error, timeoutMs?: number): HookHandler {
  return {
    timeoutMs,
    run: async () => {
      if (outcome instanceof Error) throw outcome;
      return outcome;
    },
  };
}

describe("createHookDispatcher", () => {
  it("처리기가 없는 지점은 빈 결과를 돌려줍니다", async () => {
    const dispatcher = createHookDispatcher(() => {});
    expect(await dispatcher.run(input, signal)).toEqual({});
  });

  it("additionalContext를 등록 순서대로 빈 줄로 이어 붙입니다", async () => {
    const dispatcher = createHookDispatcher(() => {});
    dispatcher.add({ UserPromptSubmit: handler({ additionalContext: "A" }) });
    dispatcher.add({ UserPromptSubmit: handler({ additionalContext: "B" }) });
    expect(await dispatcher.run(input, signal)).toEqual({ additionalContext: "A\n\nB" });
  });

  it("block이 있어도 뒤 처리기를 부르고 block을 남깁니다", async () => {
    const dispatcher = createHookDispatcher(() => {});
    const after = vi.fn(async () => ({ additionalContext: "뒤" }));
    dispatcher.add({ UserPromptSubmit: handler({ block: { reason: "막음" } }) });
    dispatcher.add({ UserPromptSubmit: { run: after } });
    const result = await dispatcher.run(input, signal);
    expect(after).toHaveBeenCalledOnce();
    expect(result.block).toEqual({ reason: "막음" });
    expect(result.additionalContext).toBe("뒤");
  });

  it("처리기가 던져도 나머지 결과는 살고 경고는 지점마다 한 번만 냅니다", async () => {
    const warnings: string[] = [];
    const dispatcher = createHookDispatcher((m) => warnings.push(m));
    dispatcher.add({ UserPromptSubmit: handler(new Error("망가짐")) });
    dispatcher.add({ UserPromptSubmit: handler({ additionalContext: "살아있음" }) });
    expect(await dispatcher.run(input, signal)).toEqual({ additionalContext: "살아있음" });
    await dispatcher.run(input, signal);
    expect(warnings).toEqual(["훅 처리기 실패(UserPromptSubmit): 망가짐"]);
  });

  it("빈 문자열 additionalContext는 건너뜁니다", async () => {
    const dispatcher = createHookDispatcher(() => {});
    dispatcher.add({ UserPromptSubmit: handler({ additionalContext: "A" }) });
    dispatcher.add({ UserPromptSubmit: handler({ additionalContext: "" }) });
    expect(await dispatcher.run(input, signal)).toEqual({ additionalContext: "A" });
  });

  it("block이 둘이면 첫 사유만 남깁니다", async () => {
    const dispatcher = createHookDispatcher(() => {});
    dispatcher.add({ UserPromptSubmit: handler({ block: { reason: "첫째" } }) });
    dispatcher.add({ UserPromptSubmit: handler({ block: { reason: "둘째" } }) });
    expect(await dispatcher.run(input, signal)).toEqual({ block: { reason: "첫째" } });
  });

  it("던지는 처리기 뒤의 block 처리기도 불려 block이 남고 경고가 납니다", async () => {
    const warnings: string[] = [];
    const dispatcher = createHookDispatcher((m) => warnings.push(m));
    dispatcher.add({ UserPromptSubmit: handler(new Error("망가짐")) });
    dispatcher.add({ UserPromptSubmit: handler({ block: { reason: "막음" } }) });
    expect(await dispatcher.run(input, signal)).toEqual({ block: { reason: "막음" } });
    expect(warnings).toHaveLength(1);
  });

  it("timeoutMs는 그 지점 처리기들 중 가장 큰 값입니다", () => {
    const dispatcher = createHookDispatcher(() => {});
    dispatcher.add({ UserPromptSubmit: handler({}, 1000) });
    dispatcher.add({ UserPromptSubmit: handler({}, 5000), Stop: handler({}, 7) });
    dispatcher.add({ UserPromptSubmit: handler({}) });
    expect(dispatcher.timeoutMs("UserPromptSubmit")).toBe(5000);
    expect(dispatcher.timeoutMs("Stop")).toBe(7);
    expect(dispatcher.timeoutMs("PreCompact")).toBeUndefined();
  });
});
