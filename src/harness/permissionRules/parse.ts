// 권한 규칙 `도구` 또는 `도구(지정)` 해석 (spec 5절 규칙 문법, I/O 없음)

export interface ParsedRule {
  tool: string;
  specifier?: string;
  /** 설정에 적힌 원문 */
  text: string;
}

export type ParseResult = ParsedRule | { invalid: string };

const TOOL_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
// mcp__<서버>, mcp__<서버>__*, mcp__<서버>__<도구>. 서버 이름에는 `-`도 올 수 있다.
const MCP_NAME = /^mcp__[A-Za-z0-9_-]+(?:__\*)?$/;
const RULE_SHAPE = /^([^()]+?)(?:\((.*)\))?$/s;

// 지정을 받는 도구. 그 밖의 도구는 이름만 쓴다.
const SPECIFIER_TOOLS = new Set(["Bash", "Read", "Edit", "WebFetch"]);

/** 괄호가 짝을 이루는지. `Bash(a) b)`처럼 맞지 않으면 규칙 끝을 알 수 없다. */
function hasBalancedParens(text: string): boolean {
  let depth = 0;
  for (const ch of text) {
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    if (depth < 0) return false;
  }
  return depth === 0;
}

export function parseRule(text: string): ParseResult {
  const invalid = { invalid: text };
  const shape = RULE_SHAPE.exec(text.trim());
  if (!shape) return invalid;
  const tool = shape[1];
  const specifier = shape[2];

  if (tool.startsWith("mcp__")) {
    if (!MCP_NAME.test(tool) || specifier !== undefined) return invalid;
    return { tool, text };
  }
  if (!TOOL_NAME.test(tool)) return invalid;
  if (specifier === undefined) return { tool, text };
  if (!SPECIFIER_TOOLS.has(tool) || specifier.trim() === "") return invalid;
  if (!hasBalancedParens(specifier)) return invalid;
  if (tool === "WebFetch" && (!specifier.startsWith("domain:") || specifier === "domain:")) return invalid;
  return { tool, specifier, text };
}
