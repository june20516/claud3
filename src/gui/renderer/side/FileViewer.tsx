import { useEffect, useState } from "react";

import type { FileView } from "../../shared/ipc.js";
import { Markdown } from "../markdown/Markdown.js";
import { t } from "../messages.js";
import type { SideFileApi } from "./fileApi.js";
import { relativePath } from "./fileTree.js";

export interface FileViewerProps {
  api: SideFileApi;
  /** 상대 경로를 보일 기준(프로젝트 루트) */
  root: string;
  path: string;
  /** 머리의 기본 앱 열기 문구. 생성물 탭은 "열기" */
  openLabel?: string;
  /** 있으면 머리에 "목록으로" */
  onBack?(): void;
}

/** 글 안의 가장 긴 backtick 줄보다 긴 펜스로 감싸 코드 블록 하나로 그린다(Markdown 하이라이트 재사용) */
function asCodeBlock(text: string, language: string | undefined): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  // 펜스 info 줄을 깨뜨리지 않는 언어 이름만 넣는다
  const info = language !== undefined && /^[\w+-]+$/.test(language) ? language : "";
  return `${fence}${info}\n${text}\n${fence}`;
}

/** 파일 하나를 읽기 전용으로 본다. 텍스트는 하이라이트, 이미지는 미리보기, 그 밖은 기본 앱으로 열기 */
export function FileViewer({ api, root, path, openLabel, onBack }: FileViewerProps) {
  const [view, setView] = useState<FileView | undefined>(undefined);
  const [openFailed, setOpenFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    setView(undefined);
    setOpenFailed(false);
    api.readFile(path).then(
      (result) => { if (alive) setView(result); },
      () => { if (alive) setView({ kind: "error", reason: "unreadable" }); },
    );
    return () => { alive = false; };
  }, [api, path]);

  /** 열기·Finder 보기 결과가 false거나 실패하면 알림 한 줄 */
  const run = (action: (target: string) => Promise<boolean>): void => {
    setOpenFailed(false);
    action(path).then(
      (ok) => { if (!ok) setOpenFailed(true); },
      () => setOpenFailed(true),
    );
  };
  const openButton = (
    <button type="button" onClick={() => run((p) => api.openPath(p))}>{openLabel ?? t("fileOpenDefault")}</button>
  );

  return (
    <div className="file-viewer">
      <div className="file-viewer-head">
        {onBack === undefined ? null : (
          <button type="button" className="file-back" aria-label={t("fileBack")} title={t("fileBack")} onClick={onBack}>‹</button>
        )}
        <span className="file-viewer-path">{relativePath(root, path)}</span>
        {openButton}
        <button type="button" onClick={() => run((p) => api.revealPath(p))}>{t("fileReveal")}</button>
      </div>
      {openFailed ? <p className="side-notice" role="status">{t("fileOpenFailed")}</p> : null}
      <div className="file-viewer-body">{renderBody(view, relativePath(root, path), openButton)}</div>
    </div>
  );
}

function renderBody(view: FileView | undefined, label: string, openButton: React.ReactNode) {
  if (view === undefined) return <p className="side-empty">{t("fileLoading")}</p>;
  switch (view.kind) {
    case "text":
      return <Markdown text={asCodeBlock(view.text, view.language)} />;
    case "image":
      return <img className="file-image" src={view.dataUrl} alt={label} />;
    case "hidden":
      return (
        <div className="file-hidden">
          <p className="side-empty">{t("fileHidden")}</p>
          {openButton}
        </div>
      );
    case "error":
      return <p className="side-empty">{view.reason === "outside" ? t("fileOutside") : t("fileUnreadable")}</p>;
  }
}
