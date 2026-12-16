import type { HookCallbackMatcher, HookInput as SdkHookInput } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, it, vi } from "vitest";
import type { PermissionMode } from "../src/harness/events.js";
import type { HookInput, HookOutcome, HookPoint } from "../src/harness/hooks.js";
import type { RunnerCallbacks } from "../src/harness/runner.js";
import { HOOK_POINTS, createSdkHooks } from "../src/runner/claudeSdk/hooks.js";

const BASE = { session_id: "sdk-1", transcript_path: "/t.jsonl", cwd: "/work" };

function sdkInput(partial: Record<string, unknown>): SdkHookInput {
  return { ...BASE, ...partial } as unknown as SdkHookInput;
}

function setup(
  options: {
    outcome?: HookOutcome;
    hookTimeoutMs?: RunnerCallbacks["hookTimeoutMs"];
    promptSource?: (prompt: string, sdkSource: string | undefined) => "human" | "injected";
    permissionMode?: () => PermissionMode;
  } = {},
) {
  const transcriptPaths: string[] = [];
  const hook = vi.fn(async (_point: HookPoint, _input: HookInput): Promise<HookOutcome> => options.outcome ?? {});
  const callbacks: RunnerCallbacks = {
    canUseTool: async () => ({ behavior: "allow" }),
    hook,
    ...(options.hookTimeoutMs === undefined ? {} : { hookTimeoutMs: options.hookTimeoutMs }),
  };
  const hooks = createSdkHooks({
    sessionId: "h-1",
    callbacks,
    promptSource: options.promptSource ?? (() => "human"),
    permissionMode: options.permissionMode ?? (() => "default"),
    onTranscriptPath: (path) => transcriptPaths.push(path),
  });
  async function fire(point: HookPoint, input: SdkHookInput) {
    const matcher: HookCallbackMatcher | undefined = hooks[point]?.[0];
    if (!matcher) throw new Error(`${point} 훅이 없습니다`);
    return matcher.hooks[0]!(input, undefined, { signal: new AbortController().signal });
  }
  return { hooks, hook, fire, transcriptPaths };
}

describe("createSdkHooks", () => {
  it("실행기가 잇는 9개 지점에 훅을 하나씩 건다(Notification·PermissionRequest·StopFailure는 하네스 세션이 부른다)", () => {
    const { hooks } = setup();
    expect(Object.keys(hooks).sort()).toEqual([...HOOK_POINTS].sort());
    expect(HOOK_POINTS).toHaveLength(9);
    expect(HOOK_POINTS).not.toContain("Notification");
    expect(HOOK_POINTS).not.toContain("PermissionRequest");
    expect(HOOK_POINTS).not.toContain("StopFailure");
  });

  it("서브에이전트 안이면 공통 필드에 SDK agent_id·agent_type을 넣고, 본 대화면 넣지 않는다", async () => {
    const { hook, fire } = setup();
    const bash = { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: {}, tool_use_id: "t1" };
    await fire("PreToolUse", sdkInput({ ...bash, agent_id: "ag-1", agent_type: "Explore" }));
    await fire("PreToolUse", sdkInput(bash));
    expect(hook.mock.calls[0]?.[1]).toMatchObject({ agentId: "ag-1", agentType: "Explore" });
    expect(hook.mock.calls[1]?.[1]).not.toHaveProperty("agentId");
    expect(hook.mock.calls[1]?.[1]).not.toHaveProperty("agentType");
  });

  it("공통 필드: 하네스 권한 모드와 SDK transcript_path를 넣고, 경로를 실행기에 알린다", async () => {
    const { hook, fire, transcriptPaths } = setup({ permissionMode: () => "bypass" });
    await fire("UserPromptSubmit", sdkInput({ hook_event_name: "UserPromptSubmit", prompt: "x" }));
    expect(hook.mock.calls[0]?.[1]).toMatchObject({ permissionMode: "bypass", transcriptPath: "/t.jsonl" });
    expect(transcriptPaths).toEqual(["/t.jsonl"]);
  });

  it("UserPromptSubmit: 하네스 세션 id·cwd·prompt·source로 바꿔 부른다(SDK 세션 id는 넘기지 않음)", async () => {
    const promptSource = vi.fn(() => "injected" as const);
    const { hook, fire } = setup({ promptSource });
    await fire("UserPromptSubmit", sdkInput({ hook_event_name: "UserPromptSubmit", prompt: "안녕", source: "system" }));
    expect(promptSource).toHaveBeenCalledWith("안녕", "system");
    expect(hook).toHaveBeenCalledWith("UserPromptSubmit", {
      point: "UserPromptSubmit",
      sessionId: "h-1",
      cwd: "/work",
      permissionMode: "default",
      transcriptPath: "/t.jsonl",
      prompt: "안녕",
      source: "injected",
    });
  });

  it("additionalContext → hookSpecificOutput.additionalContext", async () => {
    const { fire } = setup({ outcome: { additionalContext: "[유리 상태]" } });
    const output = await fire("UserPromptSubmit", sdkInput({ hook_event_name: "UserPromptSubmit", prompt: "x" }));
    expect(output).toEqual({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: "[유리 상태]" } });
  });

  it("block → decision: block과 reason", async () => {
    const { fire } = setup({ outcome: { block: { reason: "막음" } } });
    const output = await fire("UserPromptSubmit", sdkInput({ hook_event_name: "UserPromptSubmit", prompt: "x" }));
    expect(output).toEqual({ decision: "block", reason: "막음" });
  });

  it("PreToolUse의 block은 permissionDecision deny도 함께 낸다", async () => {
    const { fire } = setup({ outcome: { block: { reason: "안 돼요" }, additionalContext: "맥락" } });
    const output = await fire(
      "PreToolUse",
      sdkInput({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "ls" }, tool_use_id: "t1" }),
    );
    expect(output).toEqual({
      decision: "block",
      reason: "안 돼요",
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: "안 돼요",
        additionalContext: "맥락",
      },
    });
  });

  it("맥락을 받지 않는 지점(PreCompact·SessionEnd)은 additionalContext를 버린다", async () => {
    const { fire } = setup({ outcome: { additionalContext: "버려짐" } });
    expect(await fire("PreCompact", sdkInput({ hook_event_name: "PreCompact", trigger: "auto", custom_instructions: null }))).toEqual({});
    expect(await fire("SessionEnd", sdkInput({ hook_event_name: "SessionEnd", reason: "other" }))).toEqual({});
  });

  it("도구 지점: 이름의 하네스 접두어를 떼고, 입력·결과·오류를 옮긴다", async () => {
    const { hook, fire } = setup();
    const common = { tool_name: "mcp__harness__ask_user", tool_input: { questions: [] }, tool_use_id: "t1" };
    await fire("PreToolUse", sdkInput({ hook_event_name: "PreToolUse", ...common }));
    await fire("PostToolUse", sdkInput({ hook_event_name: "PostToolUse", ...common, tool_response: { ok: 1 } }));
    await fire("PostToolUse", sdkInput({ hook_event_name: "PostToolUse", ...common, tool_response: "글" }));
    await fire("PostToolUseFailure", sdkInput({ hook_event_name: "PostToolUseFailure", ...common, error: "실패" }));

    const toolCall = { sessionId: "h-1", cwd: "/work", permissionMode: "default", transcriptPath: "/t.jsonl", toolName: "ask_user", toolInput: { questions: [] }, toolUseId: "t1" };
    expect(hook.mock.calls.map(([, input]) => input)).toEqual([
      { point: "PreToolUse", ...toolCall },
      { point: "PostToolUse", ...toolCall, toolResult: '{"ok":1}' },
      { point: "PostToolUse", ...toolCall, toolResult: "글" },
      { point: "PostToolUseFailure", ...toolCall, error: "실패" },
    ]);
  });

  it("사용자 중단으로 끝난 도구 실패(is_interrupt)는 하네스에 묻지 않는다", async () => {
    const { hook, fire } = setup();
    const common = { tool_name: "Bash", tool_input: {}, tool_use_id: "t1", error: "중단" };
    expect(await fire("PostToolUseFailure", sdkInput({ hook_event_name: "PostToolUseFailure", ...common, is_interrupt: true }))).toEqual({});
    expect(hook).not.toHaveBeenCalled();
    await fire("PostToolUseFailure", sdkInput({ hook_event_name: "PostToolUseFailure", ...common, is_interrupt: false }));
    expect(hook).toHaveBeenCalledTimes(1);
  });

  it("도구 입력이 객체가 아니면 빈 객체", async () => {
    const { hook, fire } = setup();
    await fire("PreToolUse", sdkInput({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: "x", tool_use_id: "t1" }));
    expect(hook.mock.calls[0]?.[1]).toMatchObject({ toolInput: {} });
  });

  it("그 밖의 지점 입력", async () => {
    const { hook, fire } = setup();
    await fire("SessionStart", sdkInput({ hook_event_name: "SessionStart", source: "resume", model: "claude-opus-5-5" }));
    await fire("SessionStart", sdkInput({ hook_event_name: "SessionStart", source: "fork" }));
    await fire("SessionEnd", sdkInput({ hook_event_name: "SessionEnd", reason: "clear" }));
    await fire("Stop", sdkInput({ hook_event_name: "Stop", stop_hook_active: false }));
    await fire("Stop", sdkInput({ hook_event_name: "Stop", stop_hook_active: true, last_assistant_message: "끝" }));
    await fire("PreCompact", sdkInput({ hook_event_name: "PreCompact", trigger: "manual", custom_instructions: "짧게" }));
    await fire("PreCompact", sdkInput({ hook_event_name: "PreCompact", trigger: "auto", custom_instructions: null }));
    await fire(
      "SubagentStop",
      sdkInput({
        hook_event_name: "SubagentStop",
        stop_hook_active: false,
        agent_id: "ag",
        agent_transcript_path: "/a",
        agent_type: "Explore",
        last_assistant_message: "보고",
      }),
    );

    const common = { sessionId: "h-1", cwd: "/work", permissionMode: "default", transcriptPath: "/t.jsonl" };
    expect(hook.mock.calls.map(([, input]) => input)).toEqual([
      { point: "SessionStart", ...common, source: "resume", model: "claude-opus-5-5" },
      { point: "SessionStart", ...common, source: "startup" },
      { point: "SessionEnd", ...common, reason: "clear" },
      { point: "Stop", ...common, stopHookActive: false },
      { point: "Stop", ...common, stopHookActive: true, lastAssistantMessage: "끝" },
      { point: "PreCompact", ...common, trigger: "manual", customInstructions: "짧게" },
      { point: "PreCompact", ...common, trigger: "auto", customInstructions: null },
      { point: "SubagentStop", ...common, agentId: "ag", agentType: "Explore", stopHookActive: false, lastAssistantMessage: "보고" },
    ]);
  });

  it("지점과 다른 SDK 입력이 오면 부르지 않고 빈 출력", async () => {
    const { hook, fire } = setup();
    expect(await fire("Stop", sdkInput({ hook_event_name: "Notification", message: "m" }))).toEqual({});
    expect(hook).not.toHaveBeenCalled();
  });

  it("callbacks.hook이 던져도 빈 출력으로 턴을 잇는다", async () => {
    const { hook, fire } = setup();
    hook.mockRejectedValueOnce(new Error("터짐"));
    expect(await fire("Stop", sdkInput({ hook_event_name: "Stop", stop_hook_active: false }))).toEqual({});
  });

  it("SDK timeout(초)은 지점별 hookTimeoutMs를 올림한 값, 없으면 넣지 않는다", () => {
    const { hooks } = setup({ hookTimeoutMs: (point) => (point === "PreCompact" ? 25_500 : undefined) });
    expect(hooks.PreCompact?.[0]?.timeout).toBe(26);
    expect(hooks.Stop?.[0]).not.toHaveProperty("timeout");
  });

  const bash = { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "ls" }, tool_use_id: "t1" };

  it.each(["allow", "ask", "deny"] as const)("PreToolUse permissionDecision %s → hookSpecificOutput", async (decision) => {
    const { fire } = setup({ outcome: { permissionDecision: decision } });
    expect(await fire("PreToolUse", sdkInput(bash))).toEqual({
      hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: decision },
    });
  });

  it("PreToolUse updatedInput → hookSpecificOutput.updatedInput", async () => {
    const { fire } = setup({ outcome: { permissionDecision: "ask", updatedInput: { command: "pwd" } } });
    expect(await fire("PreToolUse", sdkInput(bash))).toEqual({
      hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", updatedInput: { command: "pwd" } },
    });
  });

  it("stop → continue: false와 stopReason, systemMessage → 최상위 systemMessage", async () => {
    const { fire } = setup({ outcome: { stop: { reason: "그만" }, systemMessage: "안내" } });
    expect(await fire("Stop", sdkInput({ hook_event_name: "Stop", stop_hook_active: false }))).toEqual({
      continue: false,
      stopReason: "그만",
      systemMessage: "안내",
    });
  });

  it("PreCompact compactInstructions → 최상위 systemMessage, 일반 systemMessage와 함께면 줄바꿈으로 잇는다", async () => {
    const preCompact = sdkInput({ hook_event_name: "PreCompact", trigger: "manual", custom_instructions: null });
    expect(await setup({ outcome: { compactInstructions: "짧게" } }).fire("PreCompact", preCompact)).toEqual({
      systemMessage: "짧게",
    });
    expect(
      await setup({ outcome: { compactInstructions: "짧게", systemMessage: "안내" } }).fire("PreCompact", preCompact),
    ).toEqual({ systemMessage: "짧게\n안내" });
  });
});
