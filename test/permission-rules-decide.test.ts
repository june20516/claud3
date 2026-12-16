import { describe, expect, it } from "vitest";
import type { PermissionMode } from "../src/harness/events.js";
import { decideByRules, preToolUseDecision, ruleDeniedMessage } from "../src/harness/permissionRules/decide.js";
import { collectRules, type RuleContext, type ToolCallView } from "../src/harness/permissionRules/match.js";

const ctx: RuleContext = { projectRoot: "/p", homeDir: "/h", cwd: "/p" };

function rules(lists: { allow?: string[]; ask?: string[]; deny?: string[] }) {
  return collectRules([{ allow: lists.allow ?? [], ask: lists.ask ?? [], deny: lists.deny ?? [] }]);
}

function bash(command: string): ToolCallView {
  return { toolName: "Bash", input: { command } };
}

describe("decideByRules (3·4·5단계)", () => {
  const cases: {
    name: string;
    call: ToolCallView;
    lists: { allow?: string[]; ask?: string[]; deny?: string[] };
    expected: "deny" | "ask" | "allow" | undefined;
  }[] = [
    { name: "규칙 없음", call: bash("ls"), lists: {}, expected: undefined },
    { name: "deny가 ask·allow를 이긴다", call: bash("rm x"), lists: { deny: ["Bash(rm *)"], ask: ["Bash"], allow: ["Bash"] }, expected: "deny" },
    { name: "ask가 allow를 이긴다", call: bash("git push"), lists: { ask: ["Bash(git push *)"], allow: ["Bash(git *)"] }, expected: "ask" },
    { name: "allow", call: bash("npm test"), lists: { allow: ["Bash(npm test *)"] }, expected: "allow" },
    {
      name: "복합 명령 allow는 하위 명령마다 다른 규칙이 맞아도 된다",
      call: bash("git add . && git commit -m x"),
      lists: { allow: ["Bash(git add *)", "Bash(git commit *)"] },
      expected: "allow",
    },
    { name: "복합 명령 중 하나가 맞지 않으면 결정 없음", call: bash("git add . && rm x"), lists: { allow: ["Bash(git add *)"] }, expected: undefined },
    { name: "복합 명령의 하위 하나가 deny면 거절", call: bash("ls && rm x"), lists: { deny: ["Bash(rm *)"], allow: ["Bash"] }, expected: "deny" },
    { name: "Read deny는 편집 도구도 막는다", call: { toolName: "Edit", input: { file_path: "/p/.env" } }, lists: { deny: ["Read(.env)"] }, expected: "deny" },
    { name: "WebFetch 도메인 allow", call: { toolName: "WebFetch", input: { url: "https://x.com/a" } }, lists: { allow: ["WebFetch(domain:x.com)"] }, expected: "allow" },
    { name: "MCP 서버 ask", call: { toolName: "mcp__s__t", input: {} }, lists: { ask: ["mcp__s"] }, expected: "ask" },
  ];

  it.each(cases)("$name", ({ call, lists, expected }) => {
    expect(decideByRules(call, rules(lists), ctx)).toBe(expected);
  });
});

describe("preToolUseDecision (1·3~6단계)", () => {
  const cases: {
    name: string;
    call: ToolCallView;
    mode: PermissionMode;
    lists: { allow?: string[]; ask?: string[]; deny?: string[] };
    expected: object;
  }[] = [
    { name: "하네스 도구는 허용", call: { toolName: "ask_user", input: {} }, mode: "default", lists: { deny: ["ask_user"] }, expected: { permissionDecision: "allow" } },
    {
      name: "deny는 막는 사유에 규칙을 적는다",
      call: bash("rm x"),
      mode: "default",
      lists: { deny: ["Bash(rm *)"] },
      expected: { permissionDecision: "deny", block: { reason: "권한 규칙이 막았습니다: Bash(rm *). 같은 호출을 다시 시도하지 마세요" } },
    },
    { name: "deny가 bypass를 이긴다", call: bash("rm x"), mode: "bypass", lists: { deny: ["Bash(rm *)"] }, expected: { permissionDecision: "deny", block: { reason: ruleDeniedMessage("Bash(rm *)") } } },
    { name: "ask 규칙은 bypass에서도 ask", call: bash("git push"), mode: "bypass", lists: { ask: ["Bash(git push *)"] }, expected: { permissionDecision: "ask" } },
    { name: "ask 규칙은 acceptEdits에서도 ask", call: { toolName: "Edit", input: { file_path: "/p/a.ts" } }, mode: "acceptEdits", lists: { ask: ["Edit"] }, expected: { permissionDecision: "ask" } },
    { name: "allow 규칙", call: bash("ls"), mode: "default", lists: { allow: ["Bash(ls *)"] }, expected: { permissionDecision: "allow" } },
    { name: "bypass면 6단계에서 허용", call: bash("ls"), mode: "bypass", lists: {}, expected: { permissionDecision: "allow" } },
    { name: "default는 결정 없음", call: bash("ls"), mode: "default", lists: {}, expected: {} },
    { name: "acceptEdits는 SDK에 맡겨 결정 없음", call: { toolName: "Edit", input: { file_path: "/p/a.ts" } }, mode: "acceptEdits", lists: {}, expected: {} },
    { name: "auto는 결정 없음", call: bash("ls"), mode: "auto", lists: {}, expected: {} },
  ];

  it.each(cases)("$name", ({ call, mode, lists, expected }) => {
    expect(preToolUseDecision(call, { mode, rules: rules(lists), ctx, harnessToolNames: ["ask_user"] })).toEqual(expected);
  });

  it("하네스 도구 목록이 없으면 이름만으로 허용하지 않는다", () => {
    expect(preToolUseDecision({ toolName: "ask_user", input: {} }, { mode: "default", rules: rules({}), ctx })).toEqual({});
  });
});
