// 권한 판단 순서 중 규칙·모드 단계 (spec 5절 판단 순서, I/O 없음)
import type { PermissionMode } from "../events.js";
import type { HookOutcome } from "../hooks.js";
import { ruleMatches, rulesMatch, type CollectedRules, type RuleContext, type ToolCallView } from "./match.js";
import type { ParsedRule } from "./parse.js";

/** deny 규칙이 막았을 때 실행기에 돌려주는 사유 */
export function ruleDeniedMessage(ruleText: string): string {
  return `권한 규칙이 막았습니다: ${ruleText}. 같은 호출을 다시 시도하지 마세요`;
}

/** 3·4·5단계. deny → ask → allow 순서로 보고, 맞는 규칙이 없으면 undefined. */
export function decideByRules(
  call: ToolCallView,
  rules: CollectedRules,
  ctx: RuleContext,
): "deny" | "ask" | "allow" | undefined {
  if (rulesMatch(rules.deny, call, "deny", ctx)) return "deny";
  if (rulesMatch(rules.ask, call, "ask", ctx)) return "ask";
  // allow는 복합 명령의 하위 명령마다 다른 규칙이 맞아도 되므로 묶음 단위로 판단한다.
  if (rulesMatch(rules.allow, call, "allow", ctx)) return "allow";
  return undefined;
}

/** 호출을 막은 첫 deny 규칙. deny는 하위 명령 하나만 맞아도 되므로 규칙마다 보아도 같다. */
export function matchedDenyRule(call: ToolCallView, rules: CollectedRules, ctx: RuleContext): ParsedRule | undefined {
  return rules.deny.find((rule) => ruleMatches(rule, call, "deny", ctx));
}

export interface PreToolUseDecisionOptions {
  mode: PermissionMode;
  rules: CollectedRules;
  ctx: RuleContext;
  /** 하네스 도구 이름(접두어를 뗀 것). 1단계에서 묻지 않고 허용한다 */
  harnessToolNames?: readonly string[];
}

/**
 * PreToolUse에서 내는 권한 결정. 1단계(하네스 도구 허용), 3~5단계, bypass면 6단계 허용.
 * 계획 모드 막기는 세션의 계획 모드 처리기가 하므로 여기서는 보지 않는다.
 */
export function preToolUseDecision(call: ToolCallView, options: PreToolUseDecisionOptions): HookOutcome {
  if (options.harnessToolNames?.includes(call.toolName)) return { permissionDecision: "allow" };

  const decision = decideByRules(call, options.rules, options.ctx);
  if (decision === "deny") {
    const rule = matchedDenyRule(call, options.rules, options.ctx);
    return { permissionDecision: "deny", block: { reason: ruleDeniedMessage(rule?.text ?? "deny") } };
  }
  if (decision !== undefined) return { permissionDecision: decision };
  if (options.mode === "bypass") return { permissionDecision: "allow" };
  return {};
}
