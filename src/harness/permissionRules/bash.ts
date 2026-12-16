// Bash 규칙용 명령 나누기·래퍼 벗기기·패턴 맞춰 보기 (spec 5절, I/O 없음)
// Bash 규칙은 보안 경계가 아니다. 셸 문법을 모두 해석하지 않고 규칙 판단에 필요한 만큼만 본다.

/** 따옴표·`$( )`·백틱 밖에서 본 글자의 위치를 차례로 알려 준다. 닫히지 않은 것이 있으면 false. */
function scanTopLevel(command: string, onTopLevel: (index: number) => number | void): boolean {
  let quote: "'" | '"' | undefined;
  let substitutionDepth = 0;
  let inBacktick = false;

  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (quote === "'") {
      if (ch === "'") quote = undefined;
      continue;
    }
    if (ch === "\\") {
      i++;
      continue;
    }
    if (ch === "`") {
      inBacktick = !inBacktick;
      continue;
    }
    if (inBacktick) continue;
    if (ch === "$" && command[i + 1] === "(") {
      substitutionDepth++;
      i++;
      continue;
    }
    if (substitutionDepth > 0) {
      if (ch === "(") substitutionDepth++;
      else if (ch === ")") substitutionDepth--;
      continue;
    }
    if (ch === '"') {
      quote = quote === '"' ? undefined : '"';
      continue;
    }
    if (quote === '"') continue;
    if (ch === "'") {
      quote = "'";
      continue;
    }
    const skip = onTopLevel(i);
    if (typeof skip === "number") i += skip;
  }
  return quote === undefined && substitutionDepth === 0 && !inBacktick;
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

/** `&&`·`||`·`;`·`|`·`|&`·`&`·줄바꿈으로 나눈다. 빈 하위 명령이나 닫히지 않은 따옴표가 있으면 undefined. */
export function splitBashCommand(command: string): string[] | undefined {
  const parts: string[] = [];
  let start = 0;
  const closed = scanTopLevel(command, (i) => {
    const length = separatorLength(command, i);
    if (length === 0) return;
    parts.push(command.slice(start, i));
    start = i + length;
    return length - 1;
  });
  if (!closed) return undefined;
  parts.push(command.slice(start));

  const trimmed = parts.map((part) => part.trim());
  if (trimmed.some((part) => part === "")) return undefined;
  return trimmed;
}

/** 따옴표 밖의 `$( )`·백틱(명령 치환)이 있는지. */
export function hasCommandSubstitution(command: string): boolean {
  let quote: "'" | '"' | undefined;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (quote === "'") {
      if (ch === "'") quote = undefined;
      continue;
    }
    if (ch === "\\") {
      i++;
      continue;
    }
    if (ch === "`" || (ch === "$" && command[i + 1] === "(")) return true;
    if (ch === '"') quote = quote === '"' ? undefined : '"';
    else if (ch === "'" && quote === undefined) quote = "'";
  }
  return false;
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
