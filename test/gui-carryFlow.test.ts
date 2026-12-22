import { describe, expect, it } from "vitest";
import { GREETING_REQUEST, handoffRequest, SUMMARY_REQUEST } from "../src/app/carryPrompts.js";
import {
  createCarryFlow,
  FRESH_FAILED_WARNING,
  REOPEN_FAILED_WARNING,
  type CarryFlowDeps,
  type CarryHost,
} from "../src/gui/main/carryFlow.js";

type Answer = string | Error | Promise<string>;

interface SetupOptions {
  /** runInjectedTurn이 차례로 내는 답. 모자라면 "요약" */
  answers?: Answer[];
  /** replaceSession이 차례로 돌려주는 값. 모자라면 true */
  replaced?: boolean[];
  hasRecord?: boolean;
  displayName?: string;
  reserved?: boolean;
  switchResult?: "host" | "none" | "throw";
  /** 주면 switchPersona가 이것이 끝날 때까지 기다린다 */
  switchGate?: Promise<unknown>;
  recordThrows?: boolean;
  /** 지금 세션 id가 없는 호스트(아직 연결 전) */
  noSessionId?: boolean;
}

function setup(options: SetupOptions = {}) {
  const calls: unknown[][] = [];
  const warnings: string[] = [];
  const answers = [...(options.answers ?? [])];
  const replaced = [...(options.replaced ?? [])];

  function fakeHost(label: string, sessionId: string, persona: string): CarryHost {
    return {
      sessionId,
      persona,
      displayName: label === "old" ? (options.displayName ?? "민준") : "유리",
      hasRecord: options.hasRecord ?? true,
      async replaceSession(resume, replaceOptions) {
        calls.push([label, "replaceSession", resume, replaceOptions]);
        return replaced.shift() ?? true;
      },
      async runInjectedTurn(text, turnOptions) {
        calls.push([label, "runInjectedTurn", text, turnOptions]);
        const answer = answers.shift() ?? "요약";
        if (answer instanceof Error) throw answer;
        return answer;
      },
      async recordHandoffOut(entry) {
        calls.push([label, "recordHandoffOut", entry]);
        if (options.recordThrows === true) throw new Error("디스크 오류");
      },
      async interrupt() {
        calls.push([label, "interrupt"]);
      },
    };
  }

  const oldHost = fakeHost("old", "s1", "minjun");
  if (options.noSessionId === true) Object.assign(oldHost, { sessionId: undefined });
  const newHost = fakeHost("new", "s2", "yuri");
  let current: CarryHost | undefined = oldHost;

  const deps: CarryFlowDeps = {
    host: () => current,
    displayNameOf: async (persona) => (persona === "yuri" ? "유리" : "민준"),
    reserve(persona) {
      calls.push(["reserve", persona]);
      return options.reserved === false
        ? { ok: false, focusHolder: () => calls.push(["focusHolder"]) }
        : { ok: true };
    },
    release: () => calls.push(["release"]),
    async switchPersona(persona, carryOver) {
      calls.push(["switchPersona", persona, carryOver]);
      await options.switchGate;
      if (options.switchResult === "throw") throw new Error("창 오류");
      if (options.switchResult === "none") return undefined;
      current = newHost;
      return newHost;
    },
    post: (message) => calls.push(["post", message]),
    warn: (text) => warnings.push(text),
  };
  const setHost = (host: CarryHost | undefined): void => {
    current = host;
  };
  return { flow: createCarryFlow(deps), calls, warnings, oldHost, newHost, setHost };
}

function deferred(): { promise: Promise<string>; resolve(text: string): void; reject(error: Error): void } {
  let resolve: (text: string) => void = () => {};
  let reject: (error: Error) => void = () => {};
  const promise = new Promise<string>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

const state = (value: object) => ["post", { channel: "carry:state", state: value }];
const summarizing = state({ phase: "summarizing" });
const handingOff = state({ phase: "handoff", toDisplayName: "유리" });
const idle = state({ phase: "idle" });
const summaryFailed = state({ phase: "failed", kind: "summary" });
const handoffFailed = state({ phase: "failed", kind: "handoff" });
const greetingFailed = ["post", { channel: "greeting:failed" }];

const summaryTurn = [
  "old",
  "runInjectedTurn",
  SUMMARY_REQUEST,
  { tag: "carrySummary", blockTools: true, hidden: true },
];
const summaryReplace = [
  "old",
  "replaceSession",
  undefined,
  { carryOver: { kind: "summary", fromSessionId: "s1", text: "요약" } },
];
const handoffTurn = [
  "old",
  "runInjectedTurn",
  handoffRequest("유리"),
  { tag: "handoff", blockTools: true, hidden: false },
];
const greetingTurn = [
  "new",
  "runInjectedTurn",
  GREETING_REQUEST,
  { tag: "greeting", blockTools: false, hidden: false },
];
const carried = {
  kind: "handoff",
  fromSessionId: "s1",
  fromPersona: "minjun",
  fromDisplayName: "민준",
  text: "인수인계 글",
};
const reserve = ["reserve", "yuri"];
const release = ["release"];

describe("요약 이어받기", () => {
  it("숨은 요약 턴의 글을 이어받아 새 세션을 연다", async () => {
    const { flow, calls } = setup({ answers: ["  요약\n"] });
    await flow.summarize();
    expect(calls).toEqual([summarizing, summaryTurn, summaryReplace, idle]);
    expect(flow.active).toBe(false);
  });

  it("기록이 없는 세션이면 아무것도 하지 않는다", async () => {
    const { flow, calls } = setup({ hasRecord: false });
    await flow.summarize();
    expect(calls).toEqual([]);
    expect(flow.active).toBe(false);
  });

  it("실패하면 실패 상태를 보내고 답을 기다린다", async () => {
    const { flow, calls, warnings } = setup({ answers: [new Error("중단했습니다")] });
    await flow.summarize();
    expect(calls).toEqual([summarizing, summaryTurn, summaryFailed]);
    expect(warnings).toEqual(["요약하지 못했어요: 중단했습니다"]);
    expect(flow.active).toBe(true);
  });

  it("retry는 다시 요약한다", async () => {
    const { flow, calls } = setup({ answers: [new Error("x"), "요약"] });
    await flow.summarize();
    calls.length = 0;
    await flow.resolveFailure("retry");
    expect(calls).toEqual([summarizing, summaryTurn, summaryReplace, idle]);
    expect(flow.active).toBe(false);
  });

  it("fresh는 이어받지 않은 새 세션을 연다", async () => {
    const { flow, calls } = setup({ answers: [new Error("x")] });
    await flow.summarize();
    calls.length = 0;
    await flow.resolveFailure("fresh");
    expect(calls).toEqual([["old", "replaceSession", undefined, undefined], idle]);
    expect(flow.active).toBe(false);
  });

  it("cancel은 교체 없이 끝낸다", async () => {
    const { flow, calls } = setup({ answers: [new Error("x")] });
    await flow.summarize();
    calls.length = 0;
    await flow.resolveFailure("cancel");
    expect(calls).toEqual([idle]);
    expect(flow.active).toBe(false);
  });

  it("새 세션으로 옮기지 못하면 요약 실패이고, cancel은 원래 대화를 다시 연다", async () => {
    const { flow, calls } = setup({ replaced: [false] });
    await flow.summarize();
    expect(calls).toEqual([summarizing, summaryTurn, summaryReplace, summaryFailed]);
    calls.length = 0;
    await flow.resolveFailure("cancel");
    expect(calls).toEqual([["old", "replaceSession", "s1", undefined], idle]);
    expect(flow.active).toBe(false);
  });

  it("옮기지 못한 뒤 다시 요약이 실패해도 cancel은 원래 대화를 다시 연다", async () => {
    const { flow, calls } = setup({ answers: ["요약", new Error("x")], replaced: [false] });
    await flow.summarize();
    await flow.resolveFailure("retry");
    calls.length = 0;
    await flow.resolveFailure("cancel");
    expect(calls).toEqual([["old", "replaceSession", "s1", undefined], idle]);
  });

  it("옮기지 못한 뒤 retry는 다시 요약해 옮긴다", async () => {
    const { flow, calls } = setup({ replaced: [false, true] });
    await flow.summarize();
    calls.length = 0;
    await flow.resolveFailure("retry");
    expect(calls).toEqual([summarizing, summaryTurn, summaryReplace, idle]);
    expect(flow.active).toBe(false);
  });
});

describe("인수인계", () => {
  it("예약 → 인수인계 글 → 기록 → 인격 교체 → 첫 마디 순서로 한다", async () => {
    const { flow, calls } = setup({ answers: ["인수인계 글\n", "반가워요"] });
    await flow.handOff("yuri");
    expect(calls).toEqual([
      reserve,
      handingOff,
      handoffTurn,
      ["old", "recordHandoffOut", { toPersona: "yuri", toDisplayName: "유리" }],
      ["post", { channel: "carry:handoffDone", toDisplayName: "유리" }],
      ["switchPersona", "yuri", carried],
      greetingTurn,
      idle,
    ]);
    expect(flow.active).toBe(false);
  });

  it("다른 창이 쓰는 인격이면 그 창으로 옮기고 끝낸다", async () => {
    const { flow, calls } = setup({ reserved: false });
    await flow.handOff("yuri");
    expect(calls).toEqual([reserve, ["focusHolder"]]);
    expect(flow.active).toBe(false);
  });

  it("인수인계 글을 받지 못하면 실패 상태를 보내고 예약은 둔다", async () => {
    const { flow, calls, warnings } = setup({ answers: [new Error("x")] });
    await flow.handOff("yuri");
    expect(calls).toEqual([reserve, handingOff, handoffTurn, handoffFailed]);
    expect(warnings).toEqual(["인수인계 글을 받지 못했어요: x"]);
    expect(flow.active).toBe(true);
  });

  it("retry는 예약을 둔 채 다시 넘긴다", async () => {
    const { flow, calls } = setup({ answers: [new Error("x"), "인수인계 글"] });
    await flow.handOff("yuri");
    calls.length = 0;
    await flow.resolveFailure("retry");
    expect(calls[0]).toEqual(handingOff);
    expect(calls).toContainEqual(["switchPersona", "yuri", carried]);
    expect(calls).not.toContainEqual(reserve);
    expect(calls).not.toContainEqual(release);
    expect(flow.active).toBe(false);
  });

  it("cancel은 예약을 풀고 지금 세션을 둔다", async () => {
    const { flow, calls } = setup({ answers: [new Error("x")] });
    await flow.handOff("yuri");
    calls.length = 0;
    await flow.resolveFailure("cancel");
    expect(calls).toEqual([release, idle]);
    expect(flow.active).toBe(false);
  });

  it("fresh는 첫 마디 없이 그 인격의 빈 새 세션을 연다", async () => {
    const { flow, calls } = setup({ answers: [new Error("x")] });
    await flow.handOff("yuri");
    calls.length = 0;
    await flow.resolveFailure("fresh");
    expect(calls).toEqual([["switchPersona", "yuri", undefined], idle]);
    expect(flow.active).toBe(false);
  });

  it("fresh에서 인격을 열지 못하면 예약을 푼다", async () => {
    const { flow, calls } = setup({ answers: [new Error("x")], switchResult: "none" });
    await flow.handOff("yuri");
    calls.length = 0;
    await flow.resolveFailure("fresh");
    expect(calls).toEqual([["switchPersona", "yuri", undefined], release, idle]);
  });

  it("인격을 열지 못하면 예약을 풀고 첫 마디 없이 끝낸다", async () => {
    const { flow, calls } = setup({ answers: ["인수인계 글"], switchResult: "none" });
    await flow.handOff("yuri");
    expect(calls.slice(-3)).toEqual([["switchPersona", "yuri", carried], release, idle]);
    expect(flow.active).toBe(false);
  });

  it("인격 교체가 던져도 예약을 풀고 끝낸다", async () => {
    const { flow, calls, warnings } = setup({ switchResult: "throw" });
    await flow.handOff("yuri");
    expect(calls.slice(-2)).toEqual([release, idle]);
    expect(warnings).toEqual(["인격을 바꾸지 못했어요: 창 오류"]);
    expect(flow.active).toBe(false);
  });

  it("인수인계 기록에 실패해도 알리고 이어 간다", async () => {
    const { flow, calls, warnings } = setup({ recordThrows: true });
    await flow.handOff("yuri");
    expect(warnings).toEqual(["인수인계를 기록하지 못했어요: 디스크 오류"]);
    expect(calls.slice(-2)).toEqual([greetingTurn, idle]);
  });
});

describe("첫 마디", () => {
  it("실패하면 greeting:failed를 보내고 retryGreeting이 새 호스트에 다시 요청한다", async () => {
    const { flow, calls } = setup({ answers: ["인수인계 글", new Error("x"), "반가워요"] });
    await flow.handOff("yuri");
    expect(calls.slice(-3)).toEqual([greetingTurn, greetingFailed, idle]);
    expect(calls).not.toContainEqual(release);
    expect(flow.active).toBe(false);
    calls.length = 0;
    await flow.retryGreeting();
    expect(calls).toEqual([greetingTurn]);
    calls.length = 0;
    await flow.retryGreeting();
    expect(calls).toEqual([]);
  });

  it("다시 시도도 실패하면 greeting:failed를 다시 보낸다", async () => {
    const { flow, calls } = setup({ answers: ["인수인계 글", new Error("x"), new Error("y")] });
    await flow.handOff("yuri");
    calls.length = 0;
    await flow.retryGreeting();
    expect(calls).toEqual([greetingTurn, greetingFailed]);
  });
});

describe("cancel", () => {
  it("요약 중이면 턴을 멈추고, 늦은 실패를 시트로 바꾸지 않는다", async () => {
    const turn = deferred();
    const { flow, calls, warnings } = setup({ answers: [turn.promise] });
    const running = flow.summarize();
    expect(flow.active).toBe(true);
    await flow.cancel();
    expect(flow.active).toBe(false);
    turn.reject(new Error("중단"));
    await running;
    expect(calls).toEqual([summarizing, summaryTurn, release, ["old", "interrupt"]]);
    expect(warnings).toEqual([]);
  });

  it("인수인계 중이면 예약을 풀고, 늦은 답으로 인격을 바꾸지 않는다", async () => {
    const turn = deferred();
    const { flow, calls } = setup({ answers: [turn.promise] });
    const running = flow.handOff("yuri");
    await settle();
    await flow.cancel();
    turn.resolve("인수인계 글");
    await running;
    expect(calls).toEqual([reserve, handingOff, handoffTurn, release, ["old", "interrupt"]]);
  });

  it("첫 마디 중이면 새 호스트를 멈추고 greeting:failed를 보내지 않는다", async () => {
    const turn = deferred();
    const { flow, calls } = setup({ answers: ["인수인계 글", turn.promise] });
    const running = flow.handOff("yuri");
    await settle();
    await flow.cancel();
    turn.reject(new Error("중단"));
    await running;
    expect(calls.slice(-3)).toEqual([greetingTurn, release, ["new", "interrupt"]]);
  });

  it("실패 시트 대기 중이면 예약만 풀고 메시지를 보내지 않는다", async () => {
    const { flow, calls } = setup({ answers: [new Error("x")] });
    await flow.handOff("yuri");
    calls.length = 0;
    await flow.cancel();
    expect(calls).toEqual([release]);
    expect(flow.active).toBe(false);
    await flow.resolveFailure("fresh");
    expect(calls).toEqual([release]);
  });
});

describe("흐름 중 다시 부름", () => {
  it("두 번째 summarize·handOff·retryGreeting·resolveFailure는 무시한다", async () => {
    const turn = deferred();
    const { flow, calls } = setup({ answers: [turn.promise] });
    const running = flow.summarize();
    await flow.summarize();
    await flow.handOff("yuri");
    await flow.retryGreeting();
    await flow.resolveFailure("fresh");
    turn.resolve("요약");
    await running;
    expect(calls).toEqual([summarizing, summaryTurn, summaryReplace, idle]);
  });

  it("실패 시트 대기 중에도 새 흐름을 시작하지 않는다", async () => {
    const { flow, calls } = setup({ answers: [new Error("x")] });
    await flow.summarize();
    calls.length = 0;
    await flow.handOff("yuri");
    await flow.summarize();
    expect(calls).toEqual([]);
  });
});

describe("state()", () => {
  it("화면이 다시 그릴 지금 상태: 없으면 idle, 진행 중이면 그 단계, 실패면 실패 종류", async () => {
    const turn = deferred();
    const { flow } = setup({ answers: [turn.promise] });
    expect(flow.state()).toEqual({ phase: "idle" });
    const running = flow.handOff("yuri");
    await settle();
    expect(flow.state()).toEqual({ phase: "handoff", toDisplayName: "유리" });
    turn.reject(new Error("x"));
    await running;
    expect(flow.state()).toEqual({ phase: "failed", kind: "handoff" });
    await flow.cancel();
    expect(flow.state()).toEqual({ phase: "idle" });
  });

  it("요약 중이면 summarizing, 끝나면 idle", async () => {
    const turn = deferred();
    const { flow } = setup({ answers: [turn.promise] });
    const running = flow.summarize();
    expect(flow.state()).toEqual({ phase: "summarizing" });
    turn.resolve("요약");
    await running;
    expect(flow.state()).toEqual({ phase: "idle" });
  });
});

describe("T11 보강", () => {
  it("세션 id가 없는 호스트면 예약을 풀고 끝낸다", async () => {
    const { flow, calls } = setup({ noSessionId: true });
    await flow.handOff("yuri");
    expect(calls).toEqual([reserve, release, idle]);
    expect(flow.active).toBe(false);
  });

  it("인격을 바꾸는 중 cancel하면 새 호스트에 첫 마디를 청하지 않는다", async () => {
    let open: (value?: unknown) => void = () => undefined;
    const switchGate = new Promise((resolve) => {
      open = resolve;
    });
    const { flow, calls } = setup({ answers: ["인수인계 글"], switchGate });
    const running = flow.handOff("yuri");
    await settle();
    await settle();
    expect(calls.at(-1)).toEqual(["switchPersona", "yuri", carried]);
    await flow.cancel();
    open();
    await running;
    expect(calls).not.toContainEqual(greetingTurn);
    expect(calls.at(-1)).toEqual(release);
  });

  it("retryGreeting은 기억한 호스트가 창의 지금 호스트가 아니면 무시한다", async () => {
    const { flow, calls, setHost, oldHost } = setup({ answers: ["인수인계 글", new Error("x")] });
    await flow.handOff("yuri");
    setHost(oldHost);
    calls.length = 0;
    await flow.retryGreeting();
    expect(calls).toEqual([]);
  });

  it("요약 실패 뒤 fresh·cancel의 교체가 되지 않으면 한 줄 알린다", async () => {
    const fresh = setup({ answers: [new Error("x")], replaced: [false] });
    await fresh.flow.summarize();
    await fresh.flow.resolveFailure("fresh");
    expect(fresh.warnings.at(-1)).toBe(FRESH_FAILED_WARNING);

    const cancel = setup({ answers: ["요약"], replaced: [false, false] });
    await cancel.flow.summarize();
    await cancel.flow.resolveFailure("cancel");
    expect(cancel.warnings.at(-1)).toBe(REOPEN_FAILED_WARNING);
  });
});
