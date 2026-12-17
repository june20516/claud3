import { describe, expect, it, vi } from "vitest";
import type { PermissionMode } from "../src/harness/events.js";
import {
  createPermissionGate,
  DENIED_MESSAGE,
  HOOK_DENIED_MESSAGE,
  PLAN_MODE_DENIED_MESSAGE,
} from "../src/harness/permissions.js";
import { ruleDeniedMessage } from "../src/harness/permissionRules/decide.js";
import { collectRules, firstMatchingRule } from "../src/harness/permissionRules/match.js";
import type { PermissionDecision, PermissionRequest } from "../src/harness/prompts.js";
import type { ToolPermissionRequest } from "../src/harness/runner.js";

function request(toolName: string, input: Record<string, unknown> = {}, summary = "요약"): ToolPermissionRequest {
  return { toolName, toolUseId: "t1", input, summary };
}

const bash = (command: string) => request("Bash", { command }, command);
const edit = (filePath: string) => request("Edit", { file_path: filePath }, filePath);

interface SetupOptions {
  mode?: PermissionMode;
  answer?: PermissionDecision;
  allow?: string[];
  ask?: string[];
  deny?: string[];
  hook?: "allow" | "deny" | undefined;
  /** 훅 거절 사유 */
  hookMessage?: string;
  /** PreToolUse 훅이 ask를 냈는지 */
  hookAsked?: boolean;
  scope?: "global" | "project";
  saveAllow?: (rules: string[], scope: "global" | "project") => Promise<void>;
  cwd?: string;
}

function setup(options: SetupOptions = {}) {
  const order: string[] = [];
  const prompter = vi.fn(async (_request: PermissionRequest) => {
    order.push("card");
    return options.answer ?? "allow";
  });
  const saveAllow = vi.fn(options.saveAllow ?? (async () => undefined));
  const permissionRequestHook = vi.fn(async (_call: unknown, _toolUseId: string) => {
    order.push("hook");
    if (options.hook === "deny") return { behavior: "deny" as const, ...(options.hookMessage === undefined ? {} : { message: options.hookMessage }) };
    return options.hook === "allow" ? { behavior: "allow" as const } : undefined;
  });
  const hookAsked = vi.fn((_toolUseId: string) => options.hookAsked === true);
  const notify = vi.fn(() => {
    order.push("notify");
  });
  const onWarning = vi.fn();
  const gate = createPermissionGate({
    mode: () => options.mode ?? "default",
    prompter,
    rules: () => collectRules([{ allow: options.allow ?? [], ask: options.ask ?? [], deny: options.deny ?? [] }]),
    ctx: () => ({ projectRoot: "/p", homeDir: "/h", cwd: options.cwd ?? "/p" }),
    scope: () => options.scope ?? "project",
    saveAllow,
    permissionRequestHook,
    hookAsked,
    notify,
    onWarning,
  });
  return { gate, prompter, saveAllow, permissionRequestHook, notify, onWarning, order };
}

describe("권한 게이트 판단 순서", () => {
  const cases: {
    name: string;
    options: SetupOptions;
    call: ToolPermissionRequest;
    expected: { behavior: "allow" } | { behavior: "deny"; message: string };
    /** 멈춘 단계까지 부른 것 */
    order: string[];
  }[] = [
    { name: "1단계: plan에서 Edit 거절", options: { mode: "plan" }, call: edit("/p/a.ts"), expected: { behavior: "deny", message: PLAN_MODE_DENIED_MESSAGE }, order: [] },
    { name: "1단계: plan에서 Bash 거절", options: { mode: "plan" }, call: bash("ls"), expected: { behavior: "deny", message: PLAN_MODE_DENIED_MESSAGE }, order: [] },
    { name: "3단계: deny 규칙 거절", options: { deny: ["Bash(rm *)"] }, call: bash("rm x"), expected: { behavior: "deny", message: ruleDeniedMessage("Bash(rm *)") }, order: [] },
    { name: "3단계: deny가 bypass를 이긴다", options: { mode: "bypass", deny: ["Bash(rm *)"] }, call: bash("rm x"), expected: { behavior: "deny", message: ruleDeniedMessage("Bash(rm *)") }, order: [] },
    { name: "4단계: ask 규칙은 bypass에서도 카드", options: { mode: "bypass", ask: ["Bash"] }, call: bash("ls"), expected: { behavior: "allow" }, order: ["notify", "card"] },
    { name: "4단계: ask 규칙은 acceptEdits에서도 카드", options: { mode: "acceptEdits", ask: ["Edit"] }, call: edit("/p/a.ts"), expected: { behavior: "allow" }, order: ["notify", "card"] },
    { name: "4단계: ask 규칙이면 PermissionRequest 훅을 건너뛴다", options: { ask: ["Bash"], hook: "deny" }, call: bash("ls"), expected: { behavior: "allow" }, order: ["notify", "card"] },
    { name: "2단계: 훅 ask면 acceptEdits의 프로젝트 안 편집도 카드", options: { mode: "acceptEdits", hookAsked: true }, call: edit("/p/a.ts"), expected: { behavior: "allow" }, order: ["notify", "card"] },
    { name: "2단계: 훅 ask면 bypass에서도 카드", options: { mode: "bypass", hookAsked: true }, call: bash("ls"), expected: { behavior: "allow" }, order: ["notify", "card"] },
    { name: "2단계: 훅 ask면 PermissionRequest 훅을 건너뛴다", options: { hookAsked: true, hook: "deny" }, call: bash("ls"), expected: { behavior: "allow" }, order: ["notify", "card"] },
    { name: "3단계: deny 규칙은 훅 ask보다 먼저", options: { hookAsked: true, deny: ["Bash"] }, call: bash("ls"), expected: { behavior: "deny", message: ruleDeniedMessage("Bash") }, order: [] },
    { name: "6단계: bypass 허용", options: { mode: "bypass" }, call: bash("ls"), expected: { behavior: "allow" }, order: [] },
    { name: "6단계: acceptEdits는 프로젝트 안 편집 허용", options: { mode: "acceptEdits" }, call: edit("/p/a.ts"), expected: { behavior: "allow" }, order: [] },
    { name: "6단계: acceptEdits의 상대 경로는 cwd 기준(../a.ts = 프로젝트 안)", options: { mode: "acceptEdits", cwd: "/p/sub" }, call: edit("../a.ts"), expected: { behavior: "allow" }, order: [] },
    { name: "6단계: acceptEdits의 상대 경로는 cwd 기준(a.ts = 프로젝트 안)", options: { mode: "acceptEdits", cwd: "/p/sub" }, call: edit("a.ts"), expected: { behavior: "allow" }, order: [] },
    { name: "6단계: acceptEdits의 상대 경로는 cwd 기준(../../x = 프로젝트 밖)", options: { mode: "acceptEdits", cwd: "/p/sub" }, call: edit("../../x"), expected: { behavior: "allow" }, order: ["hook", "notify", "card"] },
    { name: "6단계: acceptEdits도 프로젝트 밖 편집은 묻는다", options: { mode: "acceptEdits" }, call: edit("/etc/hosts"), expected: { behavior: "allow" }, order: ["hook", "notify", "card"] },
    { name: "6단계: acceptEdits에서 Bash는 묻는다", options: { mode: "acceptEdits" }, call: bash("ls"), expected: { behavior: "allow" }, order: ["hook", "notify", "card"] },
    { name: "7단계: 훅 allow면 카드 없이 허용", options: { hook: "allow" }, call: bash("ls"), expected: { behavior: "allow" }, order: ["hook"] },
    { name: "7단계: 훅 deny면 카드 없이 거절", options: { hook: "deny" }, call: bash("ls"), expected: { behavior: "deny", message: HOOK_DENIED_MESSAGE }, order: ["hook"] },
    { name: "7단계: 훅 deny에 message가 있으면 그 사유", options: { hook: "deny", hookMessage: "금지된 명령" }, call: bash("ls"), expected: { behavior: "deny", message: "금지된 명령" }, order: ["hook"] },
    { name: "8단계: 카드에서 거부", options: { answer: "deny" }, call: bash("ls"), expected: { behavior: "deny", message: DENIED_MESSAGE }, order: ["hook", "notify", "card"] },
    { name: "8단계: auto에서도 실행기가 물어 온 요청은 카드", options: { mode: "auto" }, call: bash("ls"), expected: { behavior: "allow" }, order: ["hook", "notify", "card"] },
    { name: "8단계: plan에서 편집·Bash가 아닌 도구는 카드", options: { mode: "plan" }, call: request("WebFetch", { url: "https://x.com" }), expected: { behavior: "allow" }, order: ["hook", "notify", "card"] },
    { name: "8단계: allowAcceptEdits는 허용으로 다룬다", options: { answer: "allowAcceptEdits" }, call: bash("ls"), expected: { behavior: "allow" }, order: ["hook", "notify", "card"] },
  ];

  it.each(cases)("$name", async ({ options, call, expected, order }) => {
    const ctx = setup(options);
    expect(await ctx.gate.decide(call)).toEqual(expected);
    expect(ctx.order).toEqual(order);
  });

  it("DENIED_MESSAGE 문구", () => {
    expect(DENIED_MESSAGE).toBe("사용자가 거부했습니다");
  });

  it("훅 ask 카드는 항상 허용을 숨기고, hookAsked·PermissionRequest 훅에 toolUseId를 넘긴다", async () => {
    const asked = setup({ mode: "bypass", hookAsked: true });
    await asked.gate.decide(bash("ls"));
    expect(asked.prompter.mock.calls[0]?.[0].alwaysAllow).toBeUndefined();

    const plain = setup();
    await plain.gate.decide(bash("ls"));
    expect(plain.permissionRequestHook).toHaveBeenCalledWith({ toolName: "Bash", input: { command: "ls" } }, "t1");
  });

  it("훅 allow는 규칙으로 저장하지 않는다", async () => {
    const { gate, saveAllow } = setup({ hook: "allow" });
    await gate.decide(bash("ls"));
    expect(saveAllow).not.toHaveBeenCalled();
  });
});

describe("권한 카드와 항상 허용", () => {
  it("카드에 도구 이름·요약·입력·signal과 항상 허용 문구를 넘긴다", async () => {
    const { gate, prompter } = setup({ scope: "global" });
    const signal = new AbortController().signal;
    await gate.decide({ ...bash("npm test"), signal });
    expect(prompter).toHaveBeenCalledWith({
      toolName: "Bash",
      summary: "npm test",
      input: { command: "npm test" },
      signal,
      alwaysAllow: { label: "모든 프로젝트에서 `npm test`로 시작하는 명령" },
    });
  });

  it("always면 규칙을 지금 저장 위치에 저장하고 허용한다", async () => {
    const { gate, saveAllow } = setup({ answer: "always", scope: "project" });
    expect(await gate.decide(bash("git add . && git commit -m x"))).toEqual({ behavior: "allow" });
    expect(saveAllow).toHaveBeenCalledWith(["Bash(git add *)", "Bash(git commit *)"], "project");
  });

  it("이미 allow에 맞는 하위 명령은 저장하지 않는다", async () => {
    const { gate, saveAllow } = setup({ answer: "always", allow: ["Bash(git add *)"] });
    await gate.decide(bash("git add . && git commit -m x"));
    expect(saveAllow).toHaveBeenCalledWith(["Bash(git commit *)"], "project");
  });

  it("저장 실패는 이번 호출을 허용하고 경고한다", async () => {
    const { gate, onWarning } = setup({
      answer: "always",
      saveAllow: async () => {
        throw new Error("디스크 가득");
      },
    });
    expect(await gate.decide(bash("ls"))).toEqual({ behavior: "allow" });
    expect(onWarning).toHaveBeenCalledWith("항상 허용 규칙을 저장하지 못했습니다: 디스크 가득");
  });

  it("항상 허용 규칙을 만들 수 없으면 카드에 alwaysAllow를 넘기지 않는다", async () => {
    const { gate, prompter } = setup();
    await gate.decide(bash("a1 && a2 && a3 && a4 && a5 && a6"));
    expect(prompter.mock.calls[0][0].alwaysAllow).toBeUndefined();
  });

  it("ask 규칙이 맞은 호출은 저장해도 다시 묻게 되므로 항상 허용을 보이지 않는다", async () => {
    const { gate, prompter } = setup({ ask: ["Bash(git push *)"] });
    await gate.decide(bash("git push"));
    expect(prompter.mock.calls[0][0].alwaysAllow).toBeUndefined();
  });

  it("ask 규칙 카드에는 입력과 맞은 첫 규칙을 묻는 이유로 담는다", async () => {
    const { gate, prompter } = setup({ ask: ["Bash(git push:*)", "Bash"] });
    await gate.decide(bash("git push origin main"));
    const card = prompter.mock.calls[0][0];
    expect(card.askReason).toBe("묻기 규칙 Bash(git push:*) 때문에 묻습니다");
    expect(card.input).toEqual({ command: "git push origin main" });
    expect(card.alwaysAllow).toBeUndefined();
  });

  it("훅 ask 카드에는 훅이 묻는 이유를 담고, 규칙도 맞으면 규칙 문구가 먼저다", async () => {
    const hook = setup({ hookAsked: true });
    await hook.gate.decide(bash("ls"));
    expect(hook.prompter.mock.calls[0][0].askReason).toBe("훅이 확인을 요청해 묻습니다");
    const both = setup({ hookAsked: true, ask: ["Bash"] });
    await both.gate.decide(bash("ls"));
    expect(both.prompter.mock.calls[0][0].askReason).toBe("묻기 규칙 Bash 때문에 묻습니다");
  });

  it("복합 Bash 명령은 하위 명령에 맞는 Bash 규칙을 고르고, 앞에 다른 도구 규칙이 있어도 건너뛴다", () => {
    const ctx = { projectRoot: "/p", homeDir: "/h", cwd: "/p" };
    const call = { toolName: "Bash", input: { command: "git add . && git commit -m x" } };
    const rules = collectRules([{ allow: ["Read", "Bash(git add:*)", "Bash(git commit:*)"], ask: [], deny: [] }]).allow;
    // allow는 하위 명령마다 다른 규칙이 맞아야 하므로 단독으로 맞는 규칙이 없다
    expect(firstMatchingRule(rules, call, "allow", ctx)?.text).toBe("Bash(git add:*)");
  });

  it("ask 규칙 목록 맨 앞에 다른 도구 규칙이 있어도 askReason은 맞은 Bash 규칙을 가리킨다", async () => {
    const { gate, prompter } = setup({ ask: ["Read", "Bash(npm publish:*)"] });
    await gate.decide(bash("ls && npm publish"));
    expect(prompter.mock.calls[0][0].askReason).toBe("묻기 규칙 Bash(npm publish:*) 때문에 묻습니다");
  });

  it("규칙 없는 일반 카드는 묻는 이유 없이 입력만 담는다", async () => {
    const { gate, prompter } = setup();
    await gate.decide(bash("ls"));
    const card = prompter.mock.calls[0][0];
    expect(card.askReason).toBeUndefined();
    expect(card.input).toEqual({ command: "ls" });
  });

  it("거부한 요청은 저장하지 않아 다시 묻는다", async () => {
    const { gate, prompter, saveAllow } = setup({ answer: "deny" });
    await gate.decide(bash("ls"));
    await gate.decide(bash("ls"));
    expect(prompter).toHaveBeenCalledTimes(2);
    expect(saveAllow).not.toHaveBeenCalled();
  });

  it("게이트는 세션 동안 기억하지 않는다(저장된 규칙만 따른다)", async () => {
    const { gate, prompter } = setup({ answer: "always" });
    await gate.decide(bash("ls"));
    await gate.decide(bash("ls"));
    expect(prompter).toHaveBeenCalledTimes(2);
  });
});
