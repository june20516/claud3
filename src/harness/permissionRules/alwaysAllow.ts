// 권한 카드의 "항상 허용"이 저장할 allow 규칙과 문구 (spec 5절 항상 허용, I/O 없음)
import path from "node:path";
import { hasCommandSubstitution, splitBashCommand, stripWrappers } from "./bash.js";
import { rulesMatch, type RuleContext, type ToolCallView } from "./match.js";
import { parseRule, type ParsedRule } from "./parse.js";

export type AllowScope = "global" | "project";

/**
 * 도구 입력의 상대 경로는 규칙 맞춰 보기(`match.ts`)와 같이 cwd 기준으로 절대 경로를 만들고,
 * 저장하는 규칙은 projectRoot 기준 상대 경로로 쓴다.
 */
export interface AlwaysAllowContext extends RuleContext {
  scope: AllowScope;
  existingAllow: ParsedRule[];
}

export interface AlwaysAllow {
  rules: string[];
  label: string;
}

/** 접두어를 둘째 단어까지 잡는 도구(하위 명령이 있는 도구) */
const SUBCOMMAND_TOOLS: readonly string[] = ["git", "npm", "pnpm", "yarn", "bun", "npx", "docker", "kubectl", "cargo", "go", "gh"];
const MAX_BASH_RULES = 5;
const EDIT_TOOLS: readonly string[] = ["Edit", "Write", "NotebookEdit"];
const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

const SCOPE_PREFIX: Record<AllowScope, string> = {
  global: "모든 프로젝트에서 ",
  project: "이 프로젝트에서 ",
};

interface Suggestion {
  rules: string[];
  /** 저장 위치 문구를 붙이기 전 문구 */
  label: string;
}

/** 하위 명령 하나에 저장할 Bash 지정. `exact`면 그 명령만, 아니면 `<prefix> *`. */
interface BashPattern {
  prefix: string;
  exact: boolean;
}

/**
 * 하위 명령 하나의 접두어. 첫 단어, 하위 명령 도구는 둘째 단어까지.
 * 하위 명령 도구를 인자 없이 실행했으면(`git`) 그 명령만 저장한다. `git *`는 모든 git 명령과 맞기 때문이다.
 */
function bashPatternOf(part: string): BashPattern | undefined {
  const words = stripWrappers(part, true).split(/\s+/).filter((word) => word !== "");
  const first = words[0];
  // allow에서 벗기지 않는 환경 변수 대입이 남았으면 접두어 규칙이 그 명령과 맞지 않는다.
  if (first === undefined || ENV_ASSIGNMENT.test(first)) return undefined;
  if (!SUBCOMMAND_TOOLS.includes(first)) return { prefix: first, exact: false };
  const second = words[1];
  if (second === undefined) return { prefix: first, exact: true };
  return { prefix: `${first} ${second}`, exact: false };
}

function quoted(items: BashPattern[]): string {
  return items.map((item) => `\`${item.prefix}\``).join(", ");
}

/** "`git add`로 시작하는 명령, `npm` 명령"처럼 접두어 규칙과 그 명령만인 규칙을 나눠 적는다. */
function bashLabel(patterns: BashPattern[]): string {
  const prefixes = patterns.filter((pattern) => !pattern.exact);
  const exacts = patterns.filter((pattern) => pattern.exact);
  const phrases: string[] = [];
  if (prefixes.length > 0) phrases.push(`${quoted(prefixes)}로 시작하는 명령`);
  if (exacts.length > 0) phrases.push(`${quoted(exacts)} 명령`);
  return phrases.join(", ");
}

/** 아직 allow 규칙에 맞지 않는 하위 명령마다 `Bash(<접두어> *)`. 최대 5개. */
function bashSuggestion(call: ToolCallView, existingAllow: ParsedRule[], ruleCtx: RuleContext): Suggestion | undefined {
  const command = call.input.command;
  if (typeof command !== "string") return undefined;
  const parts = splitBashCommand(command);
  if (parts === undefined) return undefined;

  const patterns: BashPattern[] = [];
  for (const part of parts) {
    // 명령 치환이 있는 명령은 allow 규칙으로 허용되지 않으므로 저장해도 소용이 없다.
    if (hasCommandSubstitution(part)) return undefined;
    const alreadyAllowed = rulesMatch(existingAllow, { toolName: "Bash", input: { command: part } }, "allow", ruleCtx);
    if (alreadyAllowed) continue;
    const pattern = bashPatternOf(part);
    if (pattern === undefined) return undefined;
    const duplicate = patterns.some((item) => item.prefix === pattern.prefix && item.exact === pattern.exact);
    if (!duplicate) patterns.push(pattern);
  }
  if (patterns.length === 0 || patterns.length > MAX_BASH_RULES) return undefined;

  return {
    rules: patterns.map((pattern) => (pattern.exact ? `Bash(${pattern.prefix})` : `Bash(${pattern.prefix} *)`)),
    label: bashLabel(patterns),
  };
}

/** 프로젝트 안이면 그 폴더 아래, 루트 바로 밑 파일이면 그 파일, 밖이면 절대 경로 하나. */
function editSuggestion(call: ToolCallView, ctx: RuleContext): Suggestion | undefined {
  const value = call.input.file_path ?? call.input.notebook_path;
  if (typeof value !== "string" || value === "") return undefined;
  const target = path.posix.resolve(ctx.cwd, value);
  const relative = path.posix.relative(ctx.projectRoot, target);
  const outside = relative === "" || relative === ".." || relative.startsWith("../") || path.posix.isAbsolute(relative);
  if (outside) return { rules: [`Edit(/${target})`], label: "이 파일 편집" };

  const folder = path.posix.dirname(relative);
  // 루트 바로 밑 파일에 폴더 규칙(`/**`)을 주면 프로젝트 전체 편집이 되므로 그 파일만 허용한다.
  if (folder === ".") return { rules: [`Edit(/${relative})`], label: "이 파일 편집" };
  return { rules: [`Edit(${folder}/**)`], label: `\`${folder}/\` 아래 파일 편집` };
}

function webFetchSuggestion(call: ToolCallView): Suggestion | undefined {
  const url = call.input.url;
  if (typeof url !== "string") return undefined;
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return undefined;
  }
  if (host === "") return undefined;
  return { rules: [`WebFetch(domain:${host})`], label: `\`${host}\`에서 가져오기` };
}

function suggestionFor(call: ToolCallView, ctx: AlwaysAllowContext): Suggestion | undefined {
  if (call.toolName === "Bash") return bashSuggestion(call, ctx.existingAllow, ctx);
  if (EDIT_TOOLS.includes(call.toolName)) return editSuggestion(call, ctx);
  if (call.toolName === "WebFetch") return webFetchSuggestion(call);
  return { rules: [call.toolName], label: "이 도구 전부" };
}

/**
 * 권한 카드의 "항상 허용"이 저장할 allow 규칙과 문구. 만들 수 없으면 undefined이고,
 * 그때 화면은 "항상 허용"을 보이지 않는다.
 */
export function buildAlwaysAllow(call: ToolCallView, ctx: AlwaysAllowContext): AlwaysAllow | undefined {
  const suggestion = suggestionFor(call, ctx);
  if (suggestion === undefined) return undefined;
  // 규칙 문법으로 읽히지 않는 규칙(경로의 괄호 등)은 저장해도 적용되지 않는다.
  if (suggestion.rules.some((rule) => "invalid" in parseRule(rule))) return undefined;
  return { rules: suggestion.rules, label: `${SCOPE_PREFIX[ctx.scope]}${suggestion.label}` };
}
