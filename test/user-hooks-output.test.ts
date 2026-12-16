import { describe, expect, it } from "vitest";
import type { HookInput, HookOutcome, HookPoint } from "../src/harness/hooks.js";
import type { HookCommandSpec } from "../src/harness/store/types.js";
import {
  HOOK_TEXT_MAX_CHARS,
  interpretHookResult,
  toHookStdin,
  unsupportedFieldWarning,
} from "../src/harness/userHooks/output.js";

const spec: HookCommandSpec = { type: "command", command: "./hook.sh" };
const blockSpec: HookCommandSpec = { ...spec, onFailure: "block" };

function result(exitCode: number | null, stdout = "", stderr = "", timedOut = false) {
  return { exitCode, stdout, stderr, timedOut };
}

const common = {
  sessionId: "s1",
  cwd: "/work",
  permissionMode: "default" as const,
  harnessTranscriptPath: "/h/s1.jsonl",
};

describe("toHookStdin", () => {
  it("공통 필드를 snake_case로 내고 bypass는 bypassPermissions로 바꿉니다", () => {
    const input: HookInput = {
      ...common,
      permissionMode: "bypass",
      transcriptPath: "/sdk/s.jsonl",
      point: "UserPromptSubmit",
      prompt: "안녕",
      source: "human",
    };
    expect(toHookStdin(input)).toEqual({
      session_id: "s1",
      transcript_path: "/sdk/s.jsonl",
      harness_transcript_path: "/h/s1.jsonl",
      cwd: "/work",
      permission_mode: "bypassPermissions",
      hook_event_name: "UserPromptSubmit",
      prompt: "안녕",
    });
  });

  it("서브에이전트 소속은 있을 때만 agent_id·agent_type으로 냅니다", () => {
    const base: HookInput = {
      ...common,
      point: "PreToolUse",
      toolName: "Bash",
      toolInput: { command: "ls" },
      toolUseId: "t1",
    };
    expect(toHookStdin(base)).not.toHaveProperty("agent_id");
    expect(toHookStdin({ ...base, agentId: "a1", agentType: "Explore" })).toMatchObject({
      agent_id: "a1",
      agent_type: "Explore",
      tool_name: "Bash",
      tool_input: { command: "ls" },
      tool_use_id: "t1",
    });
  });

  it.each<[HookInput, Record<string, unknown>]>([
    [
      { ...common, point: "PostToolUse", toolName: "Read", toolInput: { file_path: "a" }, toolUseId: "t", toolResult: "내용" },
      { tool_name: "Read", tool_input: { file_path: "a" }, tool_use_id: "t", tool_response: "내용" },
    ],
    [
      { ...common, point: "PostToolUseFailure", toolName: "Read", toolInput: {}, toolUseId: "t", error: "없음" },
      { tool_name: "Read", tool_input: {}, tool_use_id: "t", error: "없음" },
    ],
    [
      { ...common, point: "Stop", stopHookActive: true, lastAssistantMessage: "끝" },
      { stop_hook_active: true, last_assistant_message: "끝" },
    ],
    [
      { ...common, point: "SubagentStop", stopHookActive: false, agentId: "a", agentType: "Explore" },
      { stop_hook_active: false, agent_id: "a", agent_type: "Explore" },
    ],
    [{ ...common, point: "SessionStart", source: "resume", model: "opus" }, { source: "resume", model: "opus" }],
    [{ ...common, point: "SessionEnd", reason: "clear" }, { reason: "clear" }],
    [
      { ...common, point: "PreCompact", trigger: "manual", customInstructions: null },
      { trigger: "manual", custom_instructions: null },
    ],
    [
      { ...common, point: "Notification", message: "확인", notificationType: "idle_prompt" },
      { message: "확인", notification_type: "idle_prompt" },
    ],
    [
      { ...common, point: "PermissionRequest", toolName: "Bash", toolInput: { command: "ls" } },
      { tool_name: "Bash", tool_input: { command: "ls" } },
    ],
    [
      { ...common, point: "StopFailure", error: "unknown", errorDetails: "끊김" },
      { error: "unknown", error_details: "끊김" },
    ],
  ])("%#: 이벤트별 필드를 Claude Code 이름으로 냅니다", (input, fields) => {
    const stdin = toHookStdin(input);
    expect(stdin).toMatchObject({ ...fields, hook_event_name: input.point, session_id: "s1" });
    expect(stdin).not.toHaveProperty("transcript_path");
  });
});

describe("interpretHookResult: 종료 코드", () => {
  const exit2: [HookPoint, HookOutcome][] = [
    ["PreToolUse", { block: { reason: "이유" } }],
    ["UserPromptSubmit", { block: { reason: "이유" } }],
    ["Stop", { block: { reason: "이유" } }],
    ["SubagentStop", { block: { reason: "이유" } }],
    ["PreCompact", { block: { reason: "이유" } }],
    ["PostToolUse", { block: { reason: "이유" } }],
    ["PostToolUseFailure", { block: { reason: "이유" } }],
    ["SessionStart", { systemMessage: "이유" }],
    ["SessionEnd", { systemMessage: "이유" }],
    ["Notification", {}],
    ["StopFailure", {}],
    ["PermissionRequest", {}],
  ];

  it.each(exit2)("종료 코드 2 — %s", (point, outcome) => {
    const interpreted = interpretHookResult(point, result(2, "무시할 출력", "이유\n"), spec);
    expect(interpreted.outcome).toEqual(outcome);
    expect(interpreted.warning).toBeUndefined();
  });

  it.each(exit2.map(([point]) => point))("종료 코드 1 — %s: 경고만 내고 계속합니다", (point) => {
    const interpreted = interpretHookResult(point, result(1, "출력", "망가짐"), spec);
    expect(interpreted.outcome).toEqual({});
    expect(interpreted.warning).toContain("종료 코드 1");
    expect(interpreted.warning).toContain("./hook.sh");
  });

  it.each(exit2)("onFailure block이면 종료 코드 1도 2처럼 — %s", (point, outcome) => {
    const interpreted = interpretHookResult(point, result(1, "", "이유"), blockSpec);
    expect(interpreted.outcome).toEqual(outcome);
    expect(interpreted.warning).toContain("종료 코드 1");
  });

  it.each<[HookPoint, HookOutcome]>([
    ["UserPromptSubmit", { additionalContext: "맥락" }],
    ["SessionStart", { additionalContext: "맥락" }],
    ["PreToolUse", {}],
    ["PostToolUse", {}],
    ["PostToolUseFailure", {}],
    ["Stop", {}],
    ["SubagentStop", {}],
    ["PreCompact", {}],
    ["SessionEnd", {}],
    ["Notification", {}],
    ["StopFailure", {}],
    ["PermissionRequest", {}],
  ])("종료 코드 0의 일반 stdout — %s", (point, outcome) => {
    expect(interpretHookResult(point, result(0, "맥락\n"), spec)).toEqual({ outcome });
  });

  it("빈 stdout은 맥락을 더하지 않습니다", () => {
    expect(interpretHookResult("UserPromptSubmit", result(0, "  \n"), spec)).toEqual({ outcome: {} });
  });

  it("시간 초과는 출력을 버리고 경고합니다. PreToolUse도 막지 않습니다", () => {
    const interpreted = interpretHookResult("PreToolUse", result(null, '{"continue":false}', "", true), spec);
    expect(interpreted.outcome).toEqual({});
    expect(interpreted.warning).toContain("시간 제한");
  });

  it("시간 초과에 onFailure block이면 막습니다", () => {
    const interpreted = interpretHookResult("PreToolUse", result(null, "", "", true), blockSpec);
    expect(interpreted.outcome.block?.reason).toContain("./hook.sh");
    expect(interpreted.warning).toContain("시간 제한");
  });

  it("실행하지 못한 명령(종료 코드 없음)은 경고합니다", () => {
    const interpreted = interpretHookResult("Stop", result(null, "", "spawn ENOENT"), spec);
    expect(interpreted.outcome).toEqual({});
    expect(interpreted.warning).toContain("spawn ENOENT");
  });

  it("종료 코드 2에 stderr가 없으면 기본 이유로 막습니다", () => {
    const interpreted = interpretHookResult("UserPromptSubmit", result(2), spec);
    expect(interpreted.outcome.block?.reason).toContain("./hook.sh");
  });

  it("종료 코드 2의 SessionStart에 stderr가 없으면 안내 줄도 없습니다", () => {
    expect(interpretHookResult("SessionStart", result(2), spec).outcome).toEqual({});
  });
});

describe("interpretHookResult: JSON 출력", () => {
  function json(point: HookPoint, value: unknown) {
    return interpretHookResult(point, result(0, JSON.stringify(value)), spec);
  }

  it("continue:false는 턴을 멈추고 stopReason을 씁니다", () => {
    expect(json("PostToolUse", { continue: false, stopReason: "그만" }).outcome).toEqual({ stop: { reason: "그만" } });
    expect(json("Stop", { continue: false }).outcome.stop?.reason).toBeTruthy();
  });

  it("systemMessage는 안내 줄로, PreCompact에서는 압축 지시로 씁니다", () => {
    expect(json("PreToolUse", { systemMessage: "알림" }).outcome).toEqual({ systemMessage: "알림" });
    expect(json("PreCompact", { systemMessage: "할 일 남겨" }).outcome).toEqual({ compactInstructions: "할 일 남겨" });
  });

  it.each<HookPoint>(["UserPromptSubmit", "PostToolUse", "PostToolUseFailure", "Stop", "SubagentStop", "PreCompact"])(
    "decision block은 %s를 막습니다",
    (point) => {
      expect(json(point, { decision: "block", reason: "안 돼" }).outcome).toEqual({ block: { reason: "안 돼" } });
    },
  );

  it.each<HookPoint>(["SessionStart", "Notification", "PermissionRequest"])("decision block은 %s에서 읽지 않습니다", (point) => {
    expect(json(point, { decision: "block", reason: "안 돼" }).outcome).toEqual({});
  });

  it("PreToolUse permissionDecision allow·ask는 그대로, deny는 이유와 함께 막습니다", () => {
    const output = (permissionDecision: string) => ({
      hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision, permissionDecisionReason: "규칙" },
    });
    expect(json("PreToolUse", output("allow")).outcome).toEqual({ permissionDecision: "allow" });
    expect(json("PreToolUse", output("ask")).outcome).toEqual({ permissionDecision: "ask" });
    expect(json("PreToolUse", output("deny")).outcome).toEqual({ permissionDecision: "deny", block: { reason: "규칙" } });
  });

  it("PreToolUse의 예전 최상위 decision block은 이유와 함께 deny, approve는 allow로 봅니다 (R92)", () => {
    expect(json("PreToolUse", { decision: "block", reason: "rm 금지" }).outcome).toEqual({
      permissionDecision: "deny",
      block: { reason: "rm 금지" },
    });
    expect(json("PreToolUse", { decision: "block" }).outcome).toEqual({
      permissionDecision: "deny",
      block: { reason: "훅 명령이 막았습니다: ./hook.sh" },
    });
    expect(json("PreToolUse", { decision: "approve", reason: "괜찮음" }).outcome).toEqual({ permissionDecision: "allow" });
  });

  it("PreToolUse에 hookSpecificOutput.permissionDecision이 있으면 최상위 decision보다 우선합니다 (R92)", () => {
    const specific = (permissionDecision: string) => ({ hookEventName: "PreToolUse", permissionDecision });
    expect(json("PreToolUse", { decision: "block", reason: "x", hookSpecificOutput: specific("allow") }).outcome).toEqual({
      permissionDecision: "allow",
    });
    expect(json("PreToolUse", { decision: "approve", hookSpecificOutput: specific("ask") }).outcome).toEqual({
      permissionDecision: "ask",
    });
    expect(json("PreToolUse", { decision: "block", hookSpecificOutput: specific("defer") }).outcome).toEqual({});
  });

  it("PreToolUse defer는 결정 없음으로 봅니다", () => {
    const outcome = json("PreToolUse", { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "defer" } }).outcome;
    expect(outcome).toEqual({});
  });

  it("PreToolUse updatedInput·additionalContext를 읽습니다", () => {
    const outcome = json("PreToolUse", {
      hookSpecificOutput: { hookEventName: "PreToolUse", updatedInput: { command: "ls -a" }, additionalContext: "참고" },
    }).outcome;
    expect(outcome).toEqual({ updatedInput: { command: "ls -a" }, additionalContext: "참고" });
  });

  it.each<HookPoint>(["PostToolUse", "PostToolUseFailure", "UserPromptSubmit", "Stop", "SubagentStop", "SessionStart"])(
    "%s의 additionalContext를 읽습니다",
    (point) => {
      expect(json(point, { hookSpecificOutput: { hookEventName: point, additionalContext: "참고" } }).outcome).toEqual({
        additionalContext: "참고",
      });
    },
  );

  it("PermissionRequest decision을 읽습니다", () => {
    const outcome = json("PermissionRequest", {
      hookSpecificOutput: {
        hookEventName: "PermissionRequest",
        decision: { behavior: "deny", message: "안 됨" },
      },
    }).outcome;
    expect(outcome).toEqual({ permissionRequest: { behavior: "deny", message: "안 됨" } });
    const allowed = json("PermissionRequest", {
      hookSpecificOutput: { decision: { behavior: "allow", updatedInput: { a: 1 } } },
    }).outcome;
    expect(allowed).toEqual({ permissionRequest: { behavior: "allow", updatedInput: { a: 1 } } });
  });

  it("additionalContext·systemMessage·일반 stdout을 10,000자에서 자릅니다", () => {
    const long = "가".repeat(HOOK_TEXT_MAX_CHARS + 500);
    expect(HOOK_TEXT_MAX_CHARS).toBe(10_000);
    expect(interpretHookResult("UserPromptSubmit", result(0, long), spec).outcome.additionalContext).toHaveLength(10_000);
    const outcome = json("UserPromptSubmit", {
      systemMessage: long,
      hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: long },
    }).outcome;
    expect(outcome.systemMessage).toHaveLength(10_000);
    expect(outcome.additionalContext).toHaveLength(10_000);
  });

  it("모르는 필드는 이름을 모아 돌려주고 경고 문구를 만듭니다", () => {
    const interpreted = json("PermissionRequest", {
      sessionTitle: "제목",
      suppressOutput: true,
      hookSpecificOutput: {
        hookEventName: "PermissionRequest",
        decision: { behavior: "allow", updatedPermissions: [] },
      },
    });
    expect(interpreted.unsupportedFields).toEqual(["sessionTitle", "updatedPermissions"]);
    expect(unsupportedFieldWarning("sessionTitle")).toBe("훅 출력의 sessionTitle는 아직 지원하지 않아 무시했습니다");
  });

  it("JSON 객체가 아닌 stdout은 일반 글로 봅니다", () => {
    expect(interpretHookResult("UserPromptSubmit", result(0, "[1,2]"), spec).outcome).toEqual({ additionalContext: "[1,2]" });
    expect(interpretHookResult("UserPromptSubmit", result(0, "{깨짐"), spec).outcome).toEqual({ additionalContext: "{깨짐" });
  });
});
