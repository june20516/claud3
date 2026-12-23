// 보조 패널의 프로젝트 파일 접근. 화면이 넘긴 경로는 모두 프로젝트 루트 안인지 확인한 뒤에만 읽고 연다.
// Electron을 모른다: shell은 주입받는다.
import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { lstat, open, readdir, readlink, realpath, stat } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { DirEntry, DirListing, FileView } from "../shared/ipc.js";

export const LIST_DIR_MAX = 2000;
export const FILE_VIEW_MAX_BYTES = 1_048_576;
/** 이 앞부분에 NUL이 있으면 이진 파일로 본다 */
const BINARY_SNIFF_BYTES = 8000;
const HIDDEN_NAMES = new Set([".git"]);
const IMAGE_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
};

/** 열면 실행될 수 있는 확장자. 이런 항목은 기본 앱으로 열지 않고 Finder에서 위치만 보인다 */
const EXECUTABLE_EXTENSIONS = new Set([
  "app", "command", "terminal", "tool", "sh", "bash", "zsh", "csh", "ksh",
  "pkg", "mpkg", "dmg", "scpt", "scptd", "applescript", "workflow", "action", "jar",
  "webloc", "inetloc", "fileloc", "py", "pyw",
]);

export interface FileShell {
  /** Electron shell.openPath: 실패하면 오류 문구, 성공하면 빈 문자열 */
  openPath(path: string): Promise<string>;
  showItemInFolder(path: string): void;
}

export type CheckIgnored = (root: string, paths: string[]) => Promise<Set<string>>;

export interface FileAccess {
  listDir(path: string): Promise<DirListing | { error: "outside" | "unreadable" }>;
  readFile(path: string): Promise<FileView>;
  openPath(path: string): Promise<boolean>;
  revealPath(path: string): Promise<boolean>;
  pathsExist(paths: string[]): Promise<boolean[]>;
}

/** `git check-ignore`로 무시된 경로(root 기준 상대 경로)를 찾는다. git 저장소가 아니거나 실패하면 빈 집합 */
export const gitCheckIgnored: CheckIgnored = (root, paths) =>
  new Promise((resolvePromise) => {
    if (paths.length === 0) {
      resolvePromise(new Set());
      return;
    }
    const child = execFile("git", ["check-ignore", "--stdin", "-z"], { cwd: root }, (error, stdout) => {
      // 종료 코드 1은 무시된 것이 없음, 그 밖의 실패도 흐리게 하지 않는다
      if (error) {
        resolvePromise(new Set());
        return;
      }
      resolvePromise(new Set(stdout.split("\0").filter((path) => path !== "")));
    });
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(paths.map((path) => `${path}\0`).join(""));
  });

function isMissing(error: unknown): boolean {
  const code = typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
  return code === "ENOENT" || code === "ENOTDIR";
}

/** 링크 단계 상한(순환 링크) */
const MAX_LINK_HOPS = 40;

/**
 * 링크를 모두 푼 경로. 없는 경로면 가장 가까운 있는 부모의 realpath에 나머지를 붙인다.
 * 가리키는 곳이 없는 링크는 링크 대상을 따라간다(부모 기준으로 안쪽이라고 잘못 보지 않게)
 */
export async function realOrNearest(path: string, hops = 0): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    if (!isMissing(error)) throw error;
    const parent = dirname(path);
    if (parent === path) return path;
    const realParent = await realOrNearest(parent, hops);
    const here = join(realParent, basename(path));
    const link = await lstat(here).then((info) => info.isSymbolicLink(), () => false);
    if (!link) return here;
    if (hops >= MAX_LINK_HOPS) throw new Error("링크가 너무 깊습니다");
    return realOrNearest(resolve(realParent, await readlink(here)), hops + 1);
  }
}

export function isWithin(root: string, path: string): boolean {
  const rel = relative(root, path);
  // "..foo" 같은 이름은 안쪽이다
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/** 확장자 소문자(점 없이). 없으면 undefined */
function extensionOf(path: string): string | undefined {
  const ext = extname(path).slice(1).toLowerCase();
  return ext === "" ? undefined : ext;
}

/**
 * 보통 파일이면 앞 `limit`바이트까지 읽는다. 파일이 아니면 undefined.
 * FIFO 등은 열면 쓰는 쪽을 기다리며 멈추므로 열기 전에 거르고, 그 사이 바뀌어도 멈추지 않게 O_NONBLOCK으로 연다
 */
export async function readHead(path: string, limit: number): Promise<Buffer | undefined> {
  if (!(await stat(path)).isFile()) return undefined;
  const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    if (!(await handle.stat()).isFile()) return undefined;
    const buffer = Buffer.alloc(limit);
    let filled = 0;
    while (filled < limit) {
      const { bytesRead } = await handle.read(buffer, filled, limit - filled, filled);
      if (bytesRead === 0) break;
      filled += bytesRead;
    }
    return buffer.subarray(0, filled);
  } finally {
    await handle.close();
  }
}

/** 실행될 수 있는 항목인지: 확장자, 또는 폴더가 아닌데 실행 비트가 있음. 링크를 푼 실제 경로로 부른다(룰북 열기도 씀) */
export async function isExecutable(path: string): Promise<boolean> {
  const ext = extensionOf(path);
  if (ext !== undefined && EXECUTABLE_EXTENSIONS.has(ext)) return true;
  const info = await stat(path);
  return !info.isDirectory() && (info.mode & 0o111) !== 0;
}

function compareEntries(a: DirEntry, b: DirEntry): number {
  if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
  return a.name.localeCompare(b.name);
}

export function createFileAccess(params: { root: string; checkIgnored?: CheckIgnored; shell: FileShell }): FileAccess {
  const { root, shell } = params;
  const checkIgnored = params.checkIgnored ?? gitCheckIgnored;

  /** 프로젝트 루트 안이면 화면이 준 경로를 절대 경로로, 밖이면 undefined. 판정은 링크를 푼 실제 경로로 한다 */
  async function inside(path: string): Promise<{ path: string; real: string; root: string } | undefined> {
    const absolute = resolve(root, path);
    try {
      const realRoot = await realpath(root);
      const real = await realOrNearest(absolute);
      return isWithin(realRoot, real) ? { path: absolute, real, root: realRoot } : undefined;
    } catch {
      return undefined;
    }
  }

  async function exists(path: string): Promise<boolean> {
    try {
      await stat(path);
      return true;
    } catch {
      return false;
    }
  }

  async function ignoredNames(realRoot: string, realDir: string, names: string[]): Promise<Set<string>> {
    const byRelative = new Map(names.map((name) => [relative(realRoot, join(realDir, name)), name]));
    try {
      const ignored = await checkIgnored(realRoot, [...byRelative.keys()]);
      return new Set([...ignored].flatMap((rel) => byRelative.get(rel) ?? []));
    } catch {
      return new Set();
    }
  }

  return {
    async listDir(path) {
      const target = await inside(path);
      if (target === undefined) return { error: "outside" };
      let dirents;
      try {
        dirents = await readdir(target.path, { withFileTypes: true });
      } catch {
        return { error: "unreadable" };
      }
      const entries: DirEntry[] = await Promise.all(
        dirents
          .filter((dirent) => !HIDDEN_NAMES.has(dirent.name))
          .map(async (dirent) => {
            const entryPath = join(target.path, dirent.name);
            // 링크도 목록에는 보인다(가리키는 곳은 열 때 판정한다). 폴더인지는 링크를 따라 본다
            let isDir = dirent.isDirectory();
            if (dirent.isSymbolicLink()) isDir = await stat(entryPath).then((info) => info.isDirectory(), () => false);
            return { name: dirent.name, path: entryPath, isDir, ignored: false };
          }),
      );
      entries.sort(compareEntries);
      const shown = entries.slice(0, LIST_DIR_MAX);
      const ignored = await ignoredNames(target.root, target.real, shown.map((entry) => entry.name));
      for (const entry of shown) entry.ignored = ignored.has(entry.name);
      return { entries: shown, more: entries.length - shown.length };
    },

    async readFile(path) {
      const target = await inside(path);
      if (target === undefined) return { kind: "error", reason: "outside" };
      try {
        // 판정한 실제 경로로 읽는다. 상한 + 1바이트까지만 읽어 넘으면 크기 초과
        const data = await readHead(target.real, FILE_VIEW_MAX_BYTES + 1);
        if (data === undefined) return { kind: "error", reason: "unreadable" };
        if (data.length > FILE_VIEW_MAX_BYTES) return { kind: "hidden", reason: "tooLarge" };
        const ext = extensionOf(target.path);
        const imageType = ext === undefined ? undefined : IMAGE_TYPES[ext];
        if (imageType !== undefined) {
          return { kind: "image", dataUrl: `data:${imageType};base64,${data.toString("base64")}` };
        }
        if (data.subarray(0, BINARY_SNIFF_BYTES).includes(0)) return { kind: "hidden", reason: "binary" };
        const text = data.toString("utf8");
        return ext === undefined ? { kind: "text", text } : { kind: "text", text, language: ext };
      } catch {
        return { kind: "error", reason: "unreadable" };
      }
    },

    async openPath(path) {
      const target = await inside(path);
      if (target === undefined) return false;
      try {
        // 실행될 수 있는 항목은 열지 않고 위치만 보인다
        if (await isExecutable(target.real)) {
          shell.showItemInFolder(target.real);
          return true;
        }
        return (await shell.openPath(target.real)) === "";
      } catch {
        return false;
      }
    },

    async revealPath(path) {
      const target = await inside(path);
      if (target === undefined || !(await exists(target.real))) return false;
      shell.showItemInFolder(target.real);
      return true;
    },

    pathsExist(paths) {
      return Promise.all(
        paths.map(async (path) => {
          const target = await inside(path);
          return target !== undefined && (await exists(target.real));
        }),
      );
    },
  };
}
