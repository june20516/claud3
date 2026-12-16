// 경로 패턴 맞춰 보기 (gitignore 문법, spec 5절, I/O 없음)
import path from "node:path";

export interface PathMatchContext {
  projectRoot: string;
  homeDir: string;
  kind: "allow" | "ask" | "deny";
}

interface ResolvedPattern {
  /** 패턴이 기준으로 삼는 폴더 */
  base: string;
  /** base 기준 glob */
  glob: string;
  /** base 아래 어느 깊이에서 시작해도 맞는지 */
  anyDepth: boolean;
}

function resolvePattern(pattern: string, ctx: PathMatchContext): ResolvedPattern {
  if (pattern.startsWith("//")) return { base: "/", glob: pattern.slice(2), anyDepth: false };
  if (pattern === "~") return { base: ctx.homeDir, glob: "**", anyDepth: false };
  if (pattern.startsWith("~/")) return { base: ctx.homeDir, glob: pattern.slice(2), anyDepth: false };
  if (pattern.startsWith("/")) return { base: ctx.projectRoot, glob: pattern.slice(1), anyDepth: false };

  const relative = pattern.startsWith("./") ? pattern.slice(2) : pattern;
  // 슬래시 없는 이름은 어느 깊이와도 맞고, deny·ask의 상대 패턴도 어느 깊이의 같은 폴더와 맞는다.
  const hasSlash = relative.replace(/\/$/, "").includes("/");
  const anyDepth = !hasSlash || ctx.kind !== "allow";
  return { base: ctx.projectRoot, glob: relative, anyDepth };
}

/** glob(`**`·`*`·`?`만)을 정규식 본문으로. */
function globToRegExpBody(glob: string): string {
  let body = "";
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i];
    if (ch === "*" && glob[i + 1] === "*") {
      const followedBySlash = glob[i + 2] === "/";
      body += followedBySlash ? "(?:.*/)?" : ".*";
      i += followedBySlash ? 2 : 1;
    } else if (ch === "*") {
      body += "[^/]*";
    } else if (ch === "?") {
      body += "[^/]";
    } else {
      body += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  return body;
}

/** base 기준 상대 경로. base 밖이면 undefined. */
function relativeTo(base: string, absPath: string): string | undefined {
  const relative = path.posix.relative(base, path.posix.resolve(absPath));
  if (relative === ".." || relative.startsWith("../") || path.posix.isAbsolute(relative)) {
    return undefined;
  }
  return relative;
}

/**
 * absPath가 경로 패턴과 맞는지. gitignore처럼 폴더와 맞으면 그 아래 파일도 맞는다.
 * `//경로`는 절대, `~/경로`는 홈, `/경로`·`경로`·`./경로`는 프로젝트 루트 기준이다.
 */
export function matchPathPattern(pattern: string, absPath: string, ctx: PathMatchContext): boolean {
  const resolved = resolvePattern(pattern, ctx);
  const relative = relativeTo(resolved.base, absPath);
  if (relative === undefined) return false;

  // 끝의 `/`는 폴더를 뜻하므로 그 아래 모든 파일로 본다.
  const glob = resolved.glob.endsWith("/") ? `${resolved.glob}**` : resolved.glob;
  const prefix = resolved.anyDepth ? "(?:.*/)?" : "";
  const regExp = new RegExp(`^${prefix}${globToRegExpBody(glob)}(?:/.*)?$`, "s");
  return regExp.test(relative);
}
