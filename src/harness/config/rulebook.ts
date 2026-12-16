/** 룰북 찾기·읽기·`@경로` 펼치기 (spec 2 3절) */
import { readFile, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

/** 앱 설정 `rulebookNames`가 없을 때 디렉터리마다 읽는 룰북 파일 이름 */
export const DEFAULT_RULEBOOK_NAMES: readonly string[] = ["AGENTS.md", "CLAUDE.md"];

/** `@경로`를 펼치는 최대 깊이 */
const MAX_IMPORT_DEPTH = 5;

function errorCode(error: unknown): unknown {
  return error instanceof Error && "code" in error ? error.code : undefined;
}

/** 파일 글. 없거나 폴더면 undefined */
export async function readOptionalText(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    const code = errorCode(error);
    if (code === "ENOENT" || code === "ENOTDIR" || code === "EISDIR") return undefined;
    throw error;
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
export async function readRulebookFiles(paths: string[], homeDir: string): Promise<RulebookPiece[]> {
  const pieces: RulebookPiece[] = [];
  for (const file of paths) {
    const raw = await readOptionalText(file);
    if (raw === undefined) continue;
    const text = (await expandImports(raw, dirname(file), homeDir)).trim();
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
}

/** 전역 룰북 → 프로젝트 루트부터 cwd까지 디렉터리마다 룰북 파일. 본문은 빈 줄로 잇는다 */
export async function readRulebookChain(params: RulebookChainParams): Promise<{ text: string; files: string[] }> {
  const paths = [params.globalRulebook];
  for (const dir of dirsBetween(params.projectRoot, params.cwd)) {
    paths.push(...rulebookCandidates(dir, params.names));
  }
  const pieces = await readRulebookFiles(paths, params.homeDir);
  return { text: pieces.map((piece) => piece.text).join("\n\n"), files: pieces.map((piece) => piece.file) };
}

/** 코드 블록 울타리(``` 또는 ~~~) 줄이면 그 표시 */
function fenceOf(line: string): string | undefined {
  const match = /^\s*(`{3,}|~{3,})/.exec(line);
  return match?.[1];
}

function importTarget(spec: string, baseDir: string, homeDir: string): string {
  if (spec.startsWith("~/")) return join(homeDir, spec.slice(2));
  return resolve(baseDir, spec);
}

/** 줄 시작이나 공백 뒤의 `@경로` */
const IMPORT_PATTERN = /(^|\s)@(\S+)/g;

async function expandLine(line: string, baseDir: string, homeDir: string, depth: number): Promise<string> {
  const matches = [...line.matchAll(IMPORT_PATTERN)];
  if (matches.length === 0) return line;
  let result = "";
  let last = 0;
  for (const match of matches) {
    const lead = match[1] ?? "";
    const spec = match[2] ?? "";
    const start = match.index + lead.length;
    const file = importTarget(spec, baseDir, homeDir);
    const content = await readOptionalText(file);
    result += line.slice(last, start);
    result += content === undefined ? `@${spec}` : (await expandImports(content, dirname(file), homeDir, depth + 1)).trim();
    last = start + 1 + spec.length;
  }
  return result + line.slice(last);
}

/**
 * 룰북 글의 `@경로`를 그 파일 내용으로 바꾼다. 경로는 baseDir 기준(`~/`·절대 경로 포함).
 * 코드 블록 안은 펼치지 않고, 없는 파일은 그대로 둔다. 깊이 5까지 펼친다.
 */
export async function expandImports(text: string, baseDir: string, homeDir: string, depth = 0): Promise<string> {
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
    result.push(await expandLine(line, baseDir, homeDir, depth));
  }
  return result.join("\n");
}
