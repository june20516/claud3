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
  permissionMode: "default",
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

  it("timeoutMs가 getter면 부를 때마다 다시 읽습니다", () => {
    const dispatcher = createHookDispatcher(() => {});
    let current = 1000;
    dispatcher.add({
      Stop: {
        run: async () => ({}),
        get timeoutMs() {
          return current;
        },
      },
    });
    expect(dispatcher.timeoutMs("Stop")).toBe(1000);
    current = 3000;
    expect(dispatcher.timeoutMs("Stop")).toBe(3000);
  });
});

describe("createHookDispatcher 결과 합치기", () => {
  const preToolUse: HookInput = {
    point: "PreToolUse",
    sessionId: "s1",
    cwd: "/tmp",
    permissionMode: "default",
    toolName: "Bash",
    toolInput: { command: "ls" },
    toolUseId: "t1",
  };

  async function merged(input: HookInput, outcomes: HookOutcome[]): Promise<HookOutcome> {
    const dispatcher = createHookDispatcher(() => {});
    for (const outcome of outcomes) dispatcher.add({ [input.point]: handler(outcome) });
    return dispatcher.run(input, signal);
  }

  it.each<[string, HookOutcome[], HookOutcome["permissionDecision"]]>([
    ["deny가 하나라도 있으면 deny", [{ permissionDecision: "allow" }, { permissionDecision: "deny" }, { permissionDecision: "ask" }], "deny"],
    ["block이 있으면 deny", [{ permissionDecision: "allow" }, { block: { reason: "막음" } }], "deny"],
    ["deny가 없으면 ask", [{ permissionDecision: "allow" }, { permissionDecision: "ask" }], "ask"],
    ["allow만 있으면 allow", [{ permissionDecision: "allow" }, {}], "allow"],
    ["결정이 없으면 없음", [{}, { additionalContext: "맥락" }], undefined],
  ])("PreToolUse 권한 결정: %s", async (_name, outcomes, expected) => {
    expect((await merged(preToolUse, outcomes)).permissionDecision).toBe(expected);
  });

  it("PreToolUse가 아닌 지점의 block은 권한 결정을 만들지 않습니다", async () => {
    expect(await merged(input, [{ block: { reason: "막음" } }])).toEqual({ block: { reason: "막음" } });
  });

  it("updatedInput·permissionRequest는 마지막 것을 남깁니다", async () => {
    const result = await merged(preToolUse, [
      { updatedInput: { command: "a" }, permissionRequest: { behavior: "deny", message: "첫째" } },
      { updatedInput: { command: "b" }, permissionRequest: { behavior: "allow" } },
      {},
    ]);
    expect(result.updatedInput).toEqual({ command: "b" });
    expect(result.permissionRequest).toEqual({ behavior: "allow" });
  });

  it("systemMessage·compactInstructions는 줄바꿈으로 잇고 stop은 첫 것을 남깁니다", async () => {
    const preCompact: HookInput = {
      point: "PreCompact",
      sessionId: "s1",
      cwd: "/tmp",
      permissionMode: "default",
      trigger: "manual",
      customInstructions: null,
    };
    const result = await merged(preCompact, [
      { systemMessage: "안내1", compactInstructions: "지시1", stop: { reason: "첫째" } },
      { systemMessage: "", compactInstructions: "지시2", stop: { reason: "둘째" } },
      { systemMessage: "안내2" },
    ]);
    expect(result).toEqual({
      systemMessage: "안내1\n안내2",
      compactInstructions: "지시1\n지시2",
      stop: { reason: "첫째" },
    });
  });
});
