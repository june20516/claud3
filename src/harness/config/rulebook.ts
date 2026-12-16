/** 룰북 찾기·읽기·`@경로` 펼치기 (spec 2 3절) */
import { readFile, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

/** 앱 설정 `rulebookNames`가 없을 때 디렉터리마다 읽는 룰북 파일 이름 */
export const DEFAULT_RULEBOOK_NAMES: readonly string[] = ["AGENTS.md", "CLAUDE.md"];

/** `@경로`를 펼치는 최대 깊이 */
export const MAX_IMPORT_DEPTH = 5;

function errorCode(error: unknown): unknown {
  return error instanceof Error && "code" in error ? error.code : undefined;
}

/** 파일 글. 없거나 폴더면 undefined */
export async function readOptionalText(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    const code = errorCode(error);
    // ENAMETOOLONG: 룰북 글의 긴 `@토큰`은 파일 경로가 아닌 것으로 본다
    if (code === "ENOENT" || code === "ENOTDIR" || code === "EISDIR" || code === "ENAMETOOLONG") return undefined;
    throw error;
  }
}

export type Warn = (message: string) => void;

/**
 * 파일 글. 없거나 폴더면 조용히 undefined, 그 밖의 읽기 오류(EACCES 등)는 경고하고 undefined.
 * 파일 하나를 읽지 못해도 구성 해석 전체가 실패하지 않게 한다(spec 2절).
 */
export async function readTextOrWarn(path: string, onWarning?: Warn): Promise<string | undefined> {
  try {
    return await readOptionalText(path);
  } catch (error) {
    const code = errorCode(error);
    const reason = typeof code === "string" ? code : String(error);
    onWarning?.(`${path}을 읽지 못해 건너뜁니다: ${reason}`);
    return undefined;
  }
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/** cwd에서 위로 올라가 `.git`(파일이든 폴더든)이 있는 첫 디렉터리. 없으면 cwd */
export async function findProjectRoot(cwd: string): Promise<string> {
  let dir = resolve(cwd);
  for (;;) {
    if (await pathExists(join(dir, ".git"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return resolve(cwd);
    dir = parent;
  }
}

/** child가 parent 안(같은 경로 포함)인지 */
export function isInsideDir(child: string, parent: string): boolean {
  const rel = relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** 한 디렉터리에서 볼 룰북 파일 경로(목록 순서, `CLAUDE.md`가 있으면 바로 뒤에 `.claude/CLAUDE.md`) */
export function rulebookCandidates(dir: string, names: readonly string[]): string[] {
  const paths: string[] = [];
  for (const name of names) {
    paths.push(join(dir, name));
    if (name === "CLAUDE.md") paths.push(join(dir, ".claude", "CLAUDE.md"));
  }
  return paths;
}

/** from부터 to까지(둘 다 포함) 바깥에서 안쪽 순서의 디렉터리. to가 from 안이 아니면 [to] */
export function dirsBetween(from: string, to: string): string[] {
  if (!isInsideDir(to, from)) return [to];
  const rel = relative(from, to);
  const dirs = [from];
  if (rel === "") return dirs;
  let current = from;
  for (const part of rel.split(sep)) {
    current = join(current, part);
    dirs.push(current);
  }
  return dirs;
}

export interface RulebookPiece {
  file: string;
  text: string;
}

/** 파일들을 읽어 `@경로`를 펼친다. 없는 파일과 빈 파일은 뺀다 */
export async function readRulebookFiles(paths: string[], homeDir: string, onWarning?: Warn): Promise<RulebookPiece[]> {
  const pieces: RulebookPiece[] = [];
  for (const file of paths) {
    const raw = await readTextOrWarn(file, onWarning);
    if (raw === undefined) continue;
    const text = (await expandImports(raw, dirname(file), homeDir, 0, onWarning)).trim();
    if (text !== "") pieces.push({ file, text });
  }
  return pieces;
}

export interface RulebookChainParams {
  /** 전역 룰북 파일 경로(`harness/AGENTS.md`) */
  globalRulebook: string;
  projectRoot: string;
  cwd: string;
  names: readonly string[];
  /** `@~/경로`를 펼칠 홈 디렉터리 */
  homeDir: string;
  /** 읽지 못한 파일 경고 */
  onWarning?: Warn;
}

/** 전역 룰북 → 프로젝트 루트부터 cwd까지 디렉터리마다 룰북 파일. 본문은 빈 줄로 잇는다 */
export async function readRulebookChain(params: RulebookChainParams): Promise<{ text: string; files: string[] }> {
  const paths = [params.globalRulebook];
  for (const dir of dirsBetween(params.projectRoot, params.cwd)) {
    paths.push(...rulebookCandidates(dir, params.names));
  }
  const pieces = await readRulebookFiles(paths, params.homeDir, params.onWarning);
  return { text: pieces.map((piece) => piece.text).join("\n\n"), files: pieces.map((piece) => piece.file) };
}

/** 코드 블록 울타리(``` 또는 ~~~) 줄이면 그 표시 */
function fenceOf(line: string): string | undefined {
  const match = /^\s*(`{3,}|~{3,})/.exec(line);
  return match?.[1];
}

/** `@경로`가 가리키는 파일. `~/`는 홈 기준, 그 밖은 baseDir 기준 */
export function importTarget(spec: string, baseDir: string, homeDir: string): string {
  if (spec.startsWith("~/")) return join(homeDir, spec.slice(2));
  return resolve(baseDir, spec);
}

/** 줄 시작이나 공백 뒤의 `@경로` */
const IMPORT_PATTERN = /(^|\s)@(\S+)/g;
/** 인라인 코드: 같은 개수의 백틱으로 닫는 구간 */
const INLINE_CODE_PATTERN = /(`+)[\s\S]*?\1/g;

/** 인라인 코드 구간([시작, 끝)) */
function inlineCodeRanges(line: string): [number, number][] {
  return [...line.matchAll(INLINE_CODE_PATTERN)].map((match) => [match.index, match.index + match[0].length]);
}

async function expandLine(line: string, baseDir: string, homeDir: string, depth: number, onWarning?: Warn): Promise<string> {
  const codeRanges = inlineCodeRanges(line);
  const inCode = (index: number) => codeRanges.some(([start, end]) => index >= start && index < end);
  const matches = [...line.matchAll(IMPORT_PATTERN)].filter((match) => !inCode(match.index + (match[1] ?? "").length));
  if (matches.length === 0) return line;
  let result = "";
  let last = 0;
  for (const match of matches) {
    const lead = match[1] ?? "";
    const spec = match[2] ?? "";
    const start = match.index + lead.length;
    const file = importTarget(spec, baseDir, homeDir);
    const content = await readTextOrWarn(file, onWarning);
    result += line.slice(last, start);
    result +=
      content === undefined ? `@${spec}` : (await expandImports(content, dirname(file), homeDir, depth + 1, onWarning)).trim();
    last = start + 1 + spec.length;
  }
  return result + line.slice(last);
}

/** 글에 적힌 `@경로`들(`@` 뺀 원문, 처음 나온 순서, 중복 없음). 코드 블록과 인라인 코드 안은 뺀다 */
export function findImportSpecs(text: string): string[] {
  const specs: string[] = [];
  let openFence: string | undefined;
  for (const line of text.split("\n")) {
    const fence = fenceOf(line);
    if (openFence !== undefined) {
      if (fence !== undefined && fence[0] === openFence[0] && fence.length >= openFence.length) openFence = undefined;
      continue;
    }
    if (fence !== undefined) {
      openFence = fence;
      continue;
    }
    const codeRanges = inlineCodeRanges(line);
    for (const match of line.matchAll(IMPORT_PATTERN)) {
      const start = match.index + (match[1] ?? "").length;
      if (codeRanges.some(([from, to]) => start >= from && start < to)) continue;
      const spec = match[2] ?? "";
      if (!specs.includes(spec)) specs.push(spec);
    }
  }
  return specs;
}

/**
 * 글에 적힌 `@경로`의 경로 부분을 `replace`가 돌려준 글로 바꾼다(undefined면 그대로).
 * `findImportSpecs`와 같이 코드 블록과 인라인 코드 안은 건드리지 않는다. 가져오기가 참조 경로를 옮길 때 쓴다.
 */
export function mapImportSpecs(text: string, replace: (spec: string) => string | undefined): string {
  let openFence: string | undefined;
  const result: string[] = [];
  for (const line of text.split("\n")) {
    const fence = fenceOf(line);
    if (openFence !== undefined) {
      if (fence !== undefined && fence[0] === openFence[0] && fence.length >= openFence.length) openFence = undefined;
      result.push(line);
      continue;
    }
    if (fence !== undefined) {
      openFence = fence;
      result.push(line);
      continue;
    }
    const codeRanges = inlineCodeRanges(line);
    result.push(
      line.replace(IMPORT_PATTERN, (whole: string, lead: string, spec: string, offset: number) => {
        const start = offset + lead.length;
        if (codeRanges.some(([from, to]) => start >= from && start < to)) return whole;
        const next = replace(spec);
        return next === undefined ? whole : `${lead}@${next}`;
      }),
    );
  }
  return result.join("\n");
}

/**
 * 룰북 글의 `@경로`를 그 파일 내용으로 바꾼다. 경로는 baseDir 기준(`~/`·절대 경로 포함).
 * 코드 블록과 인라인 코드 안은 펼치지 않고, 없는 파일은 그대로 둔다(읽기 오류는 경고). 깊이 5까지 펼친다.
 */
export async function expandImports(
  text: string,
  baseDir: string,
  homeDir: string,
  depth = 0,
  onWarning?: Warn,
): Promise<string> {
  if (depth >= MAX_IMPORT_DEPTH) return text;
  const lines = text.split("\n");
  let openFence: string | undefined;
  const result: string[] = [];
  for (const line of lines) {
    const fence = fenceOf(line);
    if (openFence !== undefined) {
      if (fence !== undefined && fence[0] === openFence[0] && fence.length >= openFence.length) openFence = undefined;
      result.push(line);
      continue;
    }
    if (fence !== undefined) {
      openFence = fence;
      result.push(line);
      continue;
    }
    result.push(await expandLine(line, baseDir, homeDir, depth, onWarning));
  }
  return result.join("\n");
}
