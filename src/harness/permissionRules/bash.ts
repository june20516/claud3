// Bash 규칙용 명령 나누기·래퍼 벗기기·패턴 맞춰 보기 (spec 5절, I/O 없음)
// Bash 규칙은 보안 경계가 아니다. 셸 문법을 모두 해석하지 않고 규칙 판단에 필요한 만큼만 본다.
// `#` 주석과 heredoc 본문은 가려서 따옴표 상태·명령 나누기에 영향을 주지 않게 한다.
// heredoc 본문은 deny·ask에서만 줄마다 후보 명령으로 본다(`| sh`로 실행될 수 있으므로).
// 산술 `$(( ))`·`(( ))` 안은 괄호 짝과 치환(`$( )`·백틱)만 본다(`<<`는 비트 이동이지 heredoc이 아니다).
// 따옴표 밖 산술이 있으면 allow로 허용하지 않는다(나눌 수 없는 명령과 같게).
// `case … in a)` 같은 문법은 따로 해석하지 않는다(괄호가 있으면 allow로 허용하지 않을 뿐이다).

/**
 * 훑는 중 열려 있는 문맥: 따옴표, 치환(`$(`·`<(`·`>(`와 그 안의 괄호), 백틱,
 * 산술(`A`: `$((`·`((`, `a`: 산술 안의 괄호)
 */
type Context = "'" | '"' | "(" | "`" | "A" | "a";

interface ScanResult {
  /** 따옴표·치환이 모두 닫혔는지 */
  closed: boolean;
  /** 작은따옴표 밖에 명령 치환·프로세스 치환이 있는지 */
  hasSubstitution: boolean;
  /** 맨 바깥 치환들의 본문(안쪽 치환은 본문 안에 그대로). 닫히지 않은 치환은 끝까지 */
  substitutionBodies: string[];
  /** 따옴표 밖에 산술 `$(( ))`·`(( ))`이 있었는지 */
  hasArithmetic: boolean;
  /** heredoc(`<<`)이 있었는지 */
  hasHeredoc: boolean;
  /** heredoc 본문들(종료 표지 줄은 빼고) */
  heredocBodies: string[];
  /** 주석과 heredoc 본문(종료 표지 줄까지)을 공백으로 가린 명령. 글자 위치는 원문과 같다 */
  masked: string;
}

interface PendingHeredoc {
  delimiter: string;
  /** `<<-`면 본문 줄 앞의 탭을 무시하고 종료 표지를 찾는다 */
  stripTabs: boolean;
}

/** index 글자가 백슬래시로 이스케이프되었는지(바로 앞의 백슬래시가 홀수 개). */
function isEscaped(command: string, index: number): boolean {
  let count = 0;
  for (let k = index - 1; k >= 0 && command[k] === "\\"; k--) count++;
  return count % 2 === 1;
}

/**
 * 단어가 시작하는 자리인지(주석 `#`·`((` 판단용). `echo a#b`의 `#`은 단어 중간이고,
 * `echo \ #x`처럼 앞 글자가 이스케이프된 공백이면 그 공백은 단어의 일부라 단어 시작이 아니다.
 */
function isWordStart(command: string, index: number): boolean {
  if (index === 0) return true;
  return /[\s;&|()<>]/.test(command[index - 1]) && !isEscaped(command, index - 1);
}

/** `<<` 뒤의 종료 표지를 읽는다. 따옴표는 벗긴다. 끝난 위치와 함께 돌려준다. */
function readHeredocDelimiter(command: string, start: number): { heredoc: PendingHeredoc; end: number } | undefined {
  let i = start;
  const stripTabs = command[i] === "-";
  if (stripTabs) i++;
  while (command[i] === " " || command[i] === "\t") i++;

  let delimiter = "";
  let quote: "'" | '"' | undefined;
  for (; i < command.length; i++) {
    const ch = command[i];
    if (quote) {
      if (ch === quote) quote = undefined;
      else delimiter += ch;
      continue;
    }
    if (/[\s;&|<>()]/.test(ch)) break;
    if (ch === "'" || ch === '"') quote = ch;
    else if (ch !== "\\") delimiter += ch;
  }
  if (delimiter === "") return undefined;
  return { heredoc: { delimiter, stripTabs }, end: i };
}

/**
 * start 줄부터 heredoc 본문을 건너뛴다. 본문 끝(종료 표지 줄 시작)과 종료 표지 줄 다음 위치를 돌려준다.
 * 표지가 없으면 둘 다 끝까지.
 */
function skipHeredocBody(command: string, start: number, heredoc: PendingHeredoc): { bodyEnd: number; next: number } {
  let position = start;
  while (position < command.length) {
    const newline = command.indexOf("\n", position);
    const lineEnd = newline === -1 ? command.length : newline;
    const line = command.slice(position, lineEnd);
    if ((heredoc.stripTabs ? line.replace(/^\t+/, "") : line) === heredoc.delimiter) {
      return { bodyEnd: position, next: Math.min(lineEnd + 1, command.length) };
    }
    position = lineEnd + 1;
  }
  return { bodyEnd: command.length, next: command.length };
}

/** 따옴표·치환 밖(맨 위)의 글자 위치를 차례로 알려 준다. 콜백이 돌려준 수만큼 글자를 더 건너뛴다. */
function scanTopLevel(command: string, onTopLevel: (index: number) => number | void): ScanResult {
  const stack: Context[] = [];
  let hasSubstitution = false;
  let hasArithmetic = false;
  const substitutionBodies: string[] = [];
  const masked = command.split("");
  let pendingHeredocs: PendingHeredoc[] = [];
  let hasHeredoc = false;
  const heredocBodies: string[] = [];
  const mask = (from: number, to: number): void => {
    for (let k = from; k < to; k++) masked[k] = " ";
  };
  // 열려 있는 맨 바깥 치환: 여는 기호를 넣기 전 스택 길이와 본문 시작 위치
  let outer: { stackLength: number; start: number } | undefined;

  const openSubstitution = (context: Context, bodyStart: number): void => {
    hasSubstitution = true;
    if (outer === undefined) outer = { stackLength: stack.length, start: bodyStart };
    stack.push(context);
  };
  const close = (index: number): void => {
    stack.pop();
    if (outer !== undefined && stack.length === outer.stackLength) {
      substitutionBodies.push(masked.slice(outer.start, index).join(""));
      outer = undefined;
    }
  };

  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    const next = command[i + 1];
    const context = stack.at(-1);

    if (context === "'") {
      if (ch === "'") close(i);
      continue;
    }
    if (context === "A" || context === "a") {
      // 산술 안에서도 `$(`·백틱은 명령 치환이라 실제로 실행된다.
      if (ch === "\\") i++;
      else if (ch === "$" && next === "(" && command[i + 2] === "(") {
        stack.push("A");
        i += 2;
      } else if (ch === "$" && next === "(") {
        openSubstitution("(", i + 2);
        i++;
      } else if (ch === "`") openSubstitution("`", i + 1);
      else if (ch === "(") stack.push("a");
      else if (ch === ")") {
        stack.pop();
        if (context === "A" && next === ")") i++;
      }
      continue;
    }
    if (ch === "\\") {
      i++;
      continue;
    }
    if (context === "`") {
      if (ch === "`") close(i);
      continue;
    }
    if (ch === "`") {
      openSubstitution("`", i + 1);
      continue;
    }
    if (context === '"') {
      if (ch === '"') close(i);
      else if (ch === "$" && next === "(") {
        openSubstitution("(", i + 2);
        i++;
      }
      continue;
    }
    // 여기부터는 맨 위이거나 치환 안이다.
    if (ch === "$" && next === "(" && command[i + 2] === "(") {
      hasArithmetic = true;
      stack.push("A");
      i += 2;
      continue;
    }
    if (ch === "(" && next === "(" && isWordStart(command, i)) {
      hasArithmetic = true;
      stack.push("A");
      i++;
      continue;
    }
    if (ch === "#" && isWordStart(command, i)) {
      const newline = command.indexOf("\n", i);
      const commentEnd = newline === -1 ? command.length : newline;
      mask(i, commentEnd);
      i = commentEnd - 1;
      continue;
    }
    if (ch === "<" && next === "<" && command[i + 2] !== "<") {
      const read = readHeredocDelimiter(command, i + 2);
      if (read) {
        pendingHeredocs.push(read.heredoc);
        hasHeredoc = true;
        i = read.end - 1;
        continue;
      }
    }
    if (ch === "\n" && pendingHeredocs.length > 0) {
      // 줄바꿈 자체는 구분자로 알리고, 그다음 줄부터 heredoc 본문을 가린다.
      if (context === undefined) onTopLevel(i);
      let position = i + 1;
      for (const heredoc of pendingHeredocs) {
        const body = skipHeredocBody(command, position, heredoc);
        heredocBodies.push(command.slice(position, body.bodyEnd));
        position = body.next;
      }
      mask(i + 1, position);
      pendingHeredocs = [];
      i = position - 1;
      continue;
    }
    if (ch === "'" || ch === '"') {
      stack.push(ch);
      continue;
    }
    if ((ch === "$" || ch === "<" || ch === ">") && next === "(") {
      openSubstitution("(", i + 2);
      i++;
      continue;
    }
    if (context === "(") {
      if (ch === "(") stack.push("(");
      else if (ch === ")") close(i);
      continue;
    }
    const skip = onTopLevel(i);
    if (typeof skip === "number") i += skip;
  }
  if (outer !== undefined) substitutionBodies.push(masked.slice(outer.start).join(""));
  return {
    closed: stack.length === 0,
    hasSubstitution,
    hasArithmetic,
    substitutionBodies,
    hasHeredoc,
    heredocBodies,
    masked: masked.join(""),
  };
}

/** index 위치에서 시작하는 구분자의 길이. 구분자가 아니면 0. */
function separatorLength(command: string, index: number): number {
  const ch = command[index];
  const next = command[index + 1];
  const prev = command[index - 1];
  if (ch === "\n" || ch === ";") return 1;
  if (ch === "&") {
    if (next === "&") return 2;
    // 2>&1, >&, &> 같은 리다이렉션은 구분자가 아니다.
    if (prev === ">" || prev === "<" || next === ">") return 0;
    return 1;
  }
  if (ch === "|") {
    if (next === "|" || next === "&") return 2;
    if (prev === ">") return 0; // >| 덮어쓰기 리다이렉션
    return 1;
  }
  return 0;
}

interface RawSplit {
  parts: string[];
  closed: boolean;
  /** 맨 위에 서브셸 괄호 `(`·`)`가 있었는지 */
  hasSubshell: boolean;
  hasArithmetic: boolean;
  hasHeredoc: boolean;
  substitutionBodies: string[];
  heredocBodies: string[];
}

/** 맨 위의 구분자와 서브셸 괄호에서 나눈다. 조각은 다듬기만 하고 빈 것도 남긴다. */
function splitRaw(command: string): RawSplit {
  // 조각 경계만 모았다가, 주석·heredoc 본문을 가린 명령에서 자른다.
  const ranges: Array<[number, number]> = [];
  let start = 0;
  let hasSubshell = false;
  const scan = scanTopLevel(command, (i) => {
    const ch = command[i];
    const length = ch === "(" || ch === ")" ? 1 : separatorLength(command, i);
    if (length === 0) return;
    if (ch === "(" || ch === ")") hasSubshell = true;
    ranges.push([start, i]);
    start = i + length;
    return length - 1;
  });
  ranges.push([start, command.length]);
  const parts = ranges.map(([from, to]) => scan.masked.slice(from, to).trim());
  return {
    parts,
    closed: scan.closed,
    hasSubshell,
    hasArithmetic: scan.hasArithmetic,
    hasHeredoc: scan.hasHeredoc,
    substitutionBodies: scan.substitutionBodies,
    heredocBodies: scan.heredocBodies,
  };
}

const BRACE_WORD = /^[{}](?:\s|$)/;

/**
 * `&&`·`||`·`;`·`|`·`|&`·`&`·줄바꿈으로 나눈다. 따옴표·치환 안은 나누지 않는다.
 * 빈 하위 명령, 닫히지 않은 따옴표·치환, 서브셸 `( )`·묶음 `{ }`·heredoc·따옴표 밖 산술이 있으면
 * 나눌 수 없다고 보고 undefined.
 * 주석은 빼고 나눈다.
 */
export function splitBashCommand(command: string): string[] | undefined {
  const { parts, closed, hasSubshell, hasArithmetic, hasHeredoc } = splitRaw(command);
  if (!closed || hasSubshell || hasArithmetic || hasHeredoc) return undefined;
  if (parts.some((part) => part === "" || BRACE_WORD.test(part))) return undefined;
  return parts;
}

/**
 * deny·ask용 관대한 나누기. 서브셸 괄호에서도 나누고, 묶음의 `{`·`}`를 벗기고, 빈 조각은 버린다.
 * 닫히지 않은 따옴표가 있어도 그 앞까지 나눈 조각을 쓴다. 조각이 없으면 명령 전체 하나.
 * 명령 치환·프로세스 치환 안의 명령과 heredoc 본문의 각 줄(`| sh`로 실행될 수 있음)도
 * 재귀로 나눠 뒤에 덧붙인다. 본문 줄 안의 `$( )`도 이때 꺼낸다.
 */
export function splitBashCommandLoose(command: string): string[] {
  const { parts, substitutionBodies, heredocBodies } = splitRaw(command);
  const pieces = parts
    .map((part) => {
      let piece = part;
      while (BRACE_WORD.test(piece)) piece = piece.slice(1).trim();
      return piece;
    })
    .filter((piece) => piece !== "");
  const ownPieces = pieces.length > 0 ? pieces : [command.trim()];
  const innerPieces = substitutionBodies
    .filter((body) => body.trim() !== "")
    .flatMap((body) => splitBashCommandLoose(body));
  const heredocPieces = heredocBodies
    .flatMap((body) => body.split("\n"))
    .filter((line) => line.trim() !== "")
    .flatMap((line) => splitBashCommandLoose(line));
  return [...ownPieces, ...innerPieces, ...heredocPieces];
}

/** 작은따옴표 밖의 명령 치환(`$( )`·백틱)·프로세스 치환(`<( )`·`>( )`)이 있는지. */
export function hasCommandSubstitution(command: string): boolean {
  return scanTopLevel(command, () => undefined).hasSubstitution;
}

interface Token {
  /** 따옴표를 벗긴 값 */
  value: string;
  /** 원문에서 토큰이 끝난 위치 */
  end: number;
}

/** position부터 공백을 건너뛰고 셸 단어 하나를 읽는다. */
function readToken(command: string, position: number): Token | undefined {
  let i = position;
  while (i < command.length && /\s/.test(command[i])) i++;
  if (i >= command.length) return undefined;

  let value = "";
  let quote: "'" | '"' | undefined;
  for (; i < command.length; i++) {
    const ch = command[i];
    if (quote) {
      if (ch === quote) quote = undefined;
      else value += ch;
      continue;
    }
    if (/\s/.test(ch)) break;
    if (ch === "'" || ch === '"') quote = ch;
    else if (ch === "\\" && i + 1 < command.length) value += command[++i];
    else value += ch;
  }
  return { value, end: i };
}

// allow 규칙에서도 벗기는 환경 변수 (동작을 크게 바꾸지 않는 것만)
const ALLOW_SAFE_ENV = new Set(["LANG", "LC_ALL", "TZ", "NODE_ENV", "CI", "FORCE_COLOR", "NO_COLOR"]);
const ENV_ASSIGNMENT = /^([A-Za-z_][A-Za-z0-9_]*)=/;

// 래퍼마다 값을 따로 받는 플래그
const FLAGS_WITH_VALUE: Record<string, Set<string>> = {
  timeout: new Set(["-s", "--signal", "-k", "--kill-after"]),
  nice: new Set(["-n", "--adjustment"]),
  stdbuf: new Set(["-i", "-o", "-e", "--input", "--output", "--error"]),
  time: new Set(["-o", "--output", "-f", "--format"]),
};
// 플래그 없이만 벗기는 래퍼
const NO_FLAG_WRAPPERS = new Set(["nohup", "builtin", "noglob", "xargs"]);

/** 래퍼 하나를 벗긴 나머지의 시작 위치. 벗길 수 없으면 undefined. */
function skipWrapper(command: string, start: number, forAllow: boolean): number | undefined {
  const first = readToken(command, start);
  if (!first) return undefined;

  const env = ENV_ASSIGNMENT.exec(first.value);
  if (env) {
    if (forAllow && !ALLOW_SAFE_ENV.has(env[1])) return undefined;
    return first.end;
  }

  const name = first.value;
  if (NO_FLAG_WRAPPERS.has(name)) {
    const next = readToken(command, first.end);
    if (next?.value.startsWith("-")) return undefined;
    return first.end;
  }
  if (name === "command") {
    // command -v·-V는 찾아보기만 하고 실행하지 않으므로 벗기지 않는다.
    let position = first.end;
    let next = readToken(command, position);
    while (next?.value === "-p") {
      position = next.end;
      next = readToken(command, position);
    }
    if (next?.value.startsWith("-")) return undefined;
    return position;
  }
  const valueFlags = FLAGS_WITH_VALUE[name];
  if (!valueFlags) return undefined;

  let position = first.end;
  let next = readToken(command, position);
  while (next?.value.startsWith("-") && next.value !== "--") {
    position = next.end;
    // `--signal=KILL`처럼 값이 붙어 있으면 다음 단어를 값으로 읽지 않는다.
    if (valueFlags.has(next.value)) {
      const flagValue = readToken(command, position);
      if (!flagValue) return undefined;
      position = flagValue.end;
    }
    next = readToken(command, position);
  }
  if (next?.value === "--") {
    position = next.end;
    next = readToken(command, position);
  }
  // timeout은 실행할 명령 앞에 시간 값을 받는다.
  if (name === "timeout") {
    if (!next) return undefined;
    position = next.end;
  }
  return position;
}

/**
 * 맞춰 보기 전에 앞쪽 래퍼와 환경 변수 대입을 벗긴다.
 * 환경 변수는 deny·ask에서 모두, allow에서는 ALLOW_SAFE_ENV만 벗긴다.
 */
export function stripWrappers(command: string, forAllow: boolean): string {
  let position = 0;
  for (;;) {
    const next = skipWrapper(command, position, forAllow);
    if (next === undefined) break;
    position = next;
  }
  return command.slice(position).trim();
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Bash 지정 맞춰 보기. 끝의 `:*`는 ` *`와 같고, `*`는 공백을 포함한 모든 글자와 맞는다.
 * 끝이 ` *`이면 인자 없는 명령 자체와도 맞는다.
 */
export function matchBashPattern(pattern: string, command: string): boolean {
  const normalized = pattern.endsWith(":*") ? `${pattern.slice(0, -2)} *` : pattern;
  const target = command.trim();
  if (normalized.endsWith(" *") && target === normalized.slice(0, -2)) return true;

  const body = normalized.split("*").map(escapeRegExp).join("[\\s\\S]*");
  return new RegExp(`^${body}$`).test(target);
}
