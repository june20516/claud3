// 권한 규칙과 도구 호출 맞춰 보기 (spec 5절, I/O 없음)
import path from "node:path";
import type { RuleLists } from "../store/types.js";
import {
  hasCommandSubstitution,
  matchBashPattern,
  splitBashCommand,
  splitBashCommandLoose,
  stripWrappers,
} from "./bash.js";
import { parseRule, type ParsedRule } from "./parse.js";
import { matchPathPattern } from "./paths.js";

export type RuleKind = "allow" | "ask" | "deny";

export interface ToolCallView {
  toolName: string;
  input: Record<string, unknown>;
}

export interface RuleContext {
  projectRoot: string;
  homeDir: string;
  cwd: string;
}

export interface CollectedRules {
  allow: ParsedRule[];
  ask: ParsedRule[];
  deny: ParsedRule[];
  /** 해석하지 못한 규칙 원문 */
  invalid: string[];
}

const READ_TOOLS = new Set(["Read", "Grep", "Glob"]);
const EDIT_TOOLS = new Set(["Edit", "Write", "NotebookEdit"]);

/** 하위 명령 하나가 Bash 지정과 맞는지. */
function bashPartMatches(specifier: string, part: string, kind: RuleKind): boolean {
  if (kind === "allow") {
    // 명령 치환 안의 명령은 나눌 수 없으므로 allow 규칙으로 허용하지 않는다.
    if (hasCommandSubstitution(part)) return false;
    return matchBashPattern(specifier, stripWrappers(part, true));
  }
  // deny·ask는 래퍼를 벗긴 명령과 원래 명령 중 하나라도 맞으면 적용한다.
  return matchBashPattern(specifier, part) || matchBashPattern(specifier, stripWrappers(part, false));
}

function bashCommandOf(call: ToolCallView): string | undefined {
  const command = call.input.command;
  return typeof command === "string" ? command : undefined;
}

/**
 * Bash 명령이 규칙들과 맞는지. deny·ask는 하위 명령 하나라도 어느 규칙과 맞으면,
 * allow는 모든 하위 명령이 각각 어느 규칙과 맞아야 한다.
 */
function bashRulesMatch(rules: ParsedRule[], command: string, kind: RuleKind): boolean {
  if (rules.some((rule) => rule.specifier === undefined)) return true;
  const specifiers = rules.map((rule) => rule.specifier ?? "");

  if (kind === "allow") {
    // 나눌 수 없는 명령(`npm test &&`, 서브셸·묶음 등)은 allow 규칙으로 허용하지 않는다.
    const parts = splitBashCommand(command);
    if (parts === undefined) return false;
    return parts.every((part) => specifiers.some((specifier) => bashPartMatches(specifier, part, kind)));
  }
  // deny·ask는 나눌 수 없는 명령도 관대하게 나눈 조각 하나라도 맞으면 적용한다.
  const candidates = splitBashCommandLoose(command);
  return candidates.some((part) => specifiers.some((specifier) => bashPartMatches(specifier, part, kind)));
}

/** 도구 입력에서 맞춰 볼 절대 경로. Grep·Glob은 path가 없으면 cwd. */
function targetPathOf(call: ToolCallView, ctx: RuleContext): string | undefined {
  for (const field of ["file_path", "notebook_path", "path"]) {
    const value = call.input[field];
    if (typeof value === "string" && value !== "") return path.posix.resolve(ctx.cwd, value);
  }
  if (call.toolName === "Grep" || call.toolName === "Glob") return ctx.cwd;
  return undefined;
}

function appliesToPathTool(rule: ParsedRule, toolName: string, kind: RuleKind): boolean {
  if (rule.tool === "Edit") return EDIT_TOOLS.has(toolName);
  // Read deny는 같은 경로의 편집 도구도 막는다.
  return READ_TOOLS.has(toolName) || (kind === "deny" && EDIT_TOOLS.has(toolName));
}

function pathRuleMatches(rule: ParsedRule, call: ToolCallView, kind: RuleKind, ctx: RuleContext): boolean {
  if (!appliesToPathTool(rule, call.toolName, kind)) return false;
  if (rule.specifier === undefined) return true;
  const target = targetPathOf(call, ctx);
  if (target === undefined) return false;
  return matchPathPattern(rule.specifier, target, { projectRoot: ctx.projectRoot, homeDir: ctx.homeDir, kind });
}

function hostOf(url: unknown): string | undefined {
  if (typeof url !== "string") return undefined;
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return undefined;
  }
}

function webFetchRuleMatches(rule: ParsedRule, call: ToolCallView): boolean {
  if (call.toolName !== "WebFetch") return false;
  if (rule.specifier === undefined) return true;
  const host = hostOf(call.input.url);
  if (host === undefined) return false;
  const domain = rule.specifier.slice("domain:".length).toLowerCase();
  if (domain === "*") return true;
  // `*.x.com`은 하위 도메인만, `x.com` 자체는 아니다.
  if (domain.startsWith("*.")) return host.endsWith(domain.slice(1));
  return host === domain;
}

function mcpRuleMatches(rule: ParsedRule, toolName: string): boolean {
  if (rule.tool.endsWith("__*")) return toolName.startsWith(rule.tool.slice(0, -1));
  // `mcp__<서버>`는 서버 전체, `mcp__<서버>__<도구>`는 그 도구와 맞는다.
  return toolName === rule.tool || toolName.startsWith(`${rule.tool}__`);
}

/** 규칙 하나가 도구 호출과 맞는지. Bash allow는 모든 하위 명령이 이 규칙과 맞아야 한다. */
export function ruleMatches(rule: ParsedRule, call: ToolCallView, kind: RuleKind, ctx: RuleContext): boolean {
  return rulesMatch([rule], call, kind, ctx);
}

/**
 * 규칙들 중 하나라도 도구 호출과 맞는지.
 * Bash allow만 하위 명령마다 다른 규칙이 맞아도 되므로 규칙 목록을 함께 본다.
 */
export function rulesMatch(rules: ParsedRule[], call: ToolCallView, kind: RuleKind, ctx: RuleContext): boolean {
  if (call.toolName === "Bash") {
    const bashRules = rules.filter((rule) => rule.tool === "Bash");
    const command = bashCommandOf(call);
    if (bashRules.length === 0) return false;
    if (command === undefined) return bashRules.some((rule) => rule.specifier === undefined);
    return bashRulesMatch(bashRules, command, kind);
  }
  return rules.some((rule) => singleRuleMatches(rule, call, kind, ctx));
}

/**
 * 도구 호출과 맞은 첫 규칙. 맞는지는 `rulesMatch`와 같은 판단이다.
 * Bash allow처럼 하위 명령마다 다른 규칙이 맞아 규칙 하나로는 안 맞으면,
 * 하위 명령 하나에라도 맞는 첫 규칙, 그래도 없으면 같은 도구의 첫 규칙을 돌려준다.
 */
export function firstMatchingRule(
  rules: ParsedRule[],
  call: ToolCallView,
  kind: RuleKind,
  ctx: RuleContext,
): ParsedRule | undefined {
  if (!rulesMatch(rules, call, kind, ctx)) return undefined;
  const whole = rules.find((rule) => ruleMatches(rule, call, kind, ctx));
  if (whole) return whole;
  const command = bashCommandOf(call);
  if (call.toolName === "Bash" && command !== undefined) {
    for (const part of splitBashCommandLoose(command)) {
      const partCall: ToolCallView = { toolName: "Bash", input: { ...call.input, command: part } };
      const found = rules.find((rule) => ruleMatches(rule, partCall, kind, ctx));
      if (found) return found;
    }
  }
  return rules.find((rule) => rule.tool === call.toolName);
}

function singleRuleMatches(rule: ParsedRule, call: ToolCallView, kind: RuleKind, ctx: RuleContext): boolean {
  if (rule.tool === "Read" || rule.tool === "Edit") return pathRuleMatches(rule, call, kind, ctx);
  if (rule.tool === "WebFetch") return webFetchRuleMatches(rule, call);
  if (rule.tool.startsWith("mcp__")) return mcpRuleMatches(rule, call.toolName);
  return call.toolName === rule.tool;
}

/** 여러 출처의 규칙 목록을 해석해 모은다. 해석하지 못한 규칙은 invalid에 원문으로. */
export function collectRules(lists: RuleLists[]): CollectedRules {
  const collected: CollectedRules = { allow: [], ask: [], deny: [], invalid: [] };
  const kinds: RuleKind[] = ["allow", "ask", "deny"];
  for (const list of lists) {
    for (const kind of kinds) {
      for (const text of list[kind]) {
        const parsed = parseRule(text);
        if ("invalid" in parsed) collected.invalid.push(parsed.invalid);
        else collected[kind].push(parsed);
      }
    }
  }
  return collected;
}
