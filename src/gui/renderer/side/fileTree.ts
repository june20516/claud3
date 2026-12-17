/** 파일 탭의 순수 도우미: 상대 경로, 이 세션에서 본 파일 트리, 점 종류 (I/O 없음) */

export interface TouchedNode {
  name: string;
  path: string;
  isDir: boolean;
  children: TouchedNode[];
}

export type Dot = "read" | "edited";

/** 루트 안이면 루트 기준 상대 경로, 루트 자체면 ".", 밖이면 절대 경로 그대로 */
export function relativePath(root: string, path: string): string {
  if (path === root) return ".";
  const prefix = root.endsWith("/") ? root : `${root}/`;
  return path.startsWith(prefix) ? path.slice(prefix.length) : path;
}

/** 폴더 먼저, 그다음 이름순 */
function sortNodes(nodes: TouchedNode[]): TouchedNode[] {
  return nodes
    .map((node) => ({ ...node, children: sortNodes(node.children) }))
    .sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1));
}

/** 모은 경로로 트리를 만든다. 루트 밖 경로는 뺀다 */
export function buildTouchedTree(root: string, paths: Iterable<string>): TouchedNode[] {
  const top: TouchedNode[] = [];
  for (const path of paths) {
    const rel = relativePath(root, path);
    if (rel === "." || rel.startsWith("/")) continue;
    const parts = rel.split("/");
    let level = top;
    let current = root;
    parts.forEach((name, index) => {
      current = `${current}/${name}`;
      const isDir = index < parts.length - 1;
      let node = level.find((n) => n.name === name && n.isDir === isDir);
      if (node === undefined) {
        node = { name, path: current, isDir, children: [] };
        level.push(node);
      }
      level = node.children;
    });
  }
  return sortNodes(top);
}

/** 점 판정에 쓰는 모음: 읽은·고친 파일과 그 모든 상위 폴더 */
export interface TouchedMarks {
  read: Set<string>;
  edited: Set<string>;
  readDirs: Set<string>;
  editedDirs: Set<string>;
}

/** 경로들의 모든 상위 폴더(루트 "/"는 뺀다) */
export function touchedDirs(paths: Iterable<string>): Set<string> {
  const dirs = new Set<string>();
  for (const path of paths) {
    let cut = path.lastIndexOf("/");
    while (cut > 0) {
      const dir = path.slice(0, cut);
      if (dirs.has(dir)) break;
      dirs.add(dir);
      cut = dir.lastIndexOf("/");
    }
  }
  return dirs;
}

/** 파일은 고침이 읽음보다 앞. 폴더는 그 아래에 고친 파일이 있으면 edited, 읽은 파일만 있으면 read */
export function dotOf(path: string, isDir: boolean, marks: TouchedMarks): Dot | undefined {
  if (isDir) {
    return marks.editedDirs.has(path) ? "edited" : marks.readDirs.has(path) ? "read" : undefined;
  }
  return marks.edited.has(path) ? "edited" : marks.read.has(path) ? "read" : undefined;
}
