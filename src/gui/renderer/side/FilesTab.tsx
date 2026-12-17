import { useEffect, useState } from "react";

import type { DirListing } from "../../shared/ipc.js";
import { t } from "../messages.js";
import type { SideFileApi } from "./fileApi.js";
import { FileViewer } from "./FileViewer.js";
import { buildTouchedTree, dotOf, type Dot, type TouchedNode } from "./fileTree.js";
import type { SideOpenRequest } from "./layout.js";
import { touched, type SidePanelState } from "./state.js";

/** 폴더 하나의 목록 상태 */
type Listing = "loading" | DirListing | { error: "outside" | "unreadable" };

const HIDDEN_NAMES = new Set([".git"]);

interface FilesTabProps {
  state: SidePanelState;
  api: SideFileApi;
  /** path가 있으면 그 파일 보기를 연다 */
  request?: SideOpenRequest;
}

/** 파일 탭: 프로젝트 폴더 트리(펼칠 때 읽음), 읽음·고침 점, "이 세션에서 본 파일만", 누르면 읽기 전용 보기 */
export function FilesTab({ state, api, request }: FilesTabProps) {
  const root = state.cwd;
  const [listings, setListings] = useState<Record<string, Listing>>({});
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [touchedOnly, setTouchedOnly] = useState(false);
  const [viewing, setViewing] = useState<string | undefined>(request?.path);
  const marks = touched(state);

  useEffect(() => {
    if (request?.path !== undefined) setViewing(request.path);
  }, [request]);

  const load = (dir: string): void => {
    setListings((prev) => ({ ...prev, [dir]: "loading" }));
    api.listDir(dir).then(
      (result) => setListings((prev) => ({ ...prev, [dir]: result })),
      () => setListings((prev) => ({ ...prev, [dir]: { error: "unreadable" } })),
    );
  };

  // 루트는 탭을 열 때(또는 cwd가 바뀌면) 한 번 읽는다
  useEffect(() => {
    setListings({});
    setExpanded(new Set());
    load(root);
  }, [api, root]); // load는 api·root만 쓴다

  if (viewing !== undefined) {
    return <FileViewer api={api} root={root} path={viewing} onBack={() => setViewing(undefined)} />;
  }

  const toggleDir = (dir: string): void => {
    const next = new Set(expanded);
    if (next.has(dir)) {
      next.delete(dir);
    } else {
      next.add(dir);
      if (listings[dir] === undefined) load(dir);
    }
    setExpanded(next);
  };

  const renderListing = (dir: string, depth: number) => {
    const listing = listings[dir];
    if (listing === undefined || listing === "loading") return <p className="side-empty tree-note" style={{ paddingLeft: indent(depth) }}>{t("fileLoading")}</p>;
    if ("error" in listing) {
      return <p className="side-empty tree-note" style={{ paddingLeft: indent(depth) }}>{listing.error === "outside" ? t("fileOutside") : t("fileUnreadable")}</p>;
    }
    return (
      <>
        {listing.entries.filter((entry) => !HIDDEN_NAMES.has(entry.name)).map((entry) => (
          <div key={entry.path}>
            <TreeRow name={entry.name} isDir={entry.isDir} open={expanded.has(entry.path)} ignored={entry.ignored} depth={depth}
              dot={dotOf(entry.path, entry.isDir, marks)}
              onClick={() => (entry.isDir ? toggleDir(entry.path) : setViewing(entry.path))} />
            {entry.isDir && expanded.has(entry.path) ? renderListing(entry.path, depth + 1) : null}
          </div>
        ))}
        {listing.more > 0 ? <p className="side-empty tree-note" style={{ paddingLeft: indent(depth) }}>{t("filesMore", { count: listing.more })}</p> : null}
      </>
    );
  };

  const renderTouched = (nodes: TouchedNode[], depth: number) =>
    nodes.map((node) => (
      <div key={node.path}>
        <TreeRow name={node.name} isDir={node.isDir} open ignored={false} depth={depth} dot={dotOf(node.path, node.isDir, marks)}
          onClick={() => { if (!node.isDir) setViewing(node.path); }} />
        {renderTouched(node.children, depth + 1)}
      </div>
    ));

  const touchedTree = touchedOnly ? buildTouchedTree(root, [...marks.read, ...marks.edited]) : [];

  return (
    <div className="side-files">
      <label className="side-toggle">
        <input type="checkbox" checked={touchedOnly} onChange={(event) => setTouchedOnly(event.target.checked)} />
        {t("filesTouchedOnly")}
      </label>
      <div className="file-tree" role="tree">
        {touchedOnly
          ? touchedTree.length === 0 ? <p className="side-empty">{t("sideEmpty")}</p> : renderTouched(touchedTree, 0)
          : renderListing(root, 0)}
      </div>
    </div>
  );
}

/** 트리 들여쓰기(px) */
function indent(depth: number): number {
  return 4 + depth * 14;
}

interface TreeRowProps {
  name: string;
  isDir: boolean;
  open: boolean;
  ignored: boolean;
  depth: number;
  dot: Dot | undefined;
  onClick(): void;
}

function TreeRow({ name, isDir, open, ignored, depth, dot, onClick }: TreeRowProps) {
  return (
    <button type="button" role="treeitem" className="tree-row" data-ignored={ignored} data-dot={dot ?? "none"}
      style={{ paddingLeft: indent(depth) }} {...(isDir ? { "aria-expanded": open } : {})} onClick={onClick}>
      <span className="tree-twisty" aria-hidden="true">{isDir ? (open ? "⌄" : "›") : ""}</span>
      <span className="tree-name">{name}</span>
      {dot === undefined ? null : (
        <span className={`tree-dot ${dot}`} role="img" aria-label={dot === "edited" ? t("filesDotEdited") : t("filesDotRead")} />
      )}
    </button>
  );
}
