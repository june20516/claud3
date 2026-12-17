import { useEffect, useState } from "react";

import { editDiff } from "../../../diffModel.js";
import { DiffView } from "../chat/DiffView.js";
import { t } from "../messages.js";
import { relativePath } from "./fileTree.js";
import type { SideOpenRequest } from "./layout.js";
import { editsOf, type SidePanelState } from "./state.js";

interface DiffFile {
  path: string;
  count: number;
  added: number;
  removed: number;
  lastAt: number;
}

/**
 * 고친 파일 목록(최근순). 결과를 모르는 수정(running)도 넣는다(spec 4.3).
 * 그래서 running을 세지 않는 editedFiles 대신 여기서 센다.
 */
function diffFiles(state: SidePanelState): DiffFile[] {
  const byPath = new Map<string, DiffFile>();
  for (const edit of state.edits) {
    const diff = editDiff(edit.tool, edit.input);
    const row = byPath.get(edit.path) ?? { path: edit.path, count: 0, added: 0, removed: 0, lastAt: 0 };
    row.count += 1;
    row.added += diff?.added ?? 0;
    row.removed += diff?.removed ?? 0;
    row.lastAt = Math.max(row.lastAt, edit.at);
    byPath.set(edit.path, row);
  }
  return [...byPath.values()].sort((a, b) => b.lastAt - a.lastAt);
}

function timeLabel(at: number): string {
  return new Date(at).toLocaleTimeString("ko-KR", { hour: "numeric", minute: "2-digit" });
}

/** 고른 수정. path가 없으면 가장 최근 파일, toolUseId가 없으면 그 파일의 가장 최근 수정 */
interface Selection {
  path?: string;
  toolUseId?: string;
}

/** diff 탭: 위는 고친 파일 목록, 아래는 고른 파일의 수정을 하나씩 넘겨 본다 */
export function DiffTab({ state, request }: { state: SidePanelState; request?: SideOpenRequest }) {
  const [selection, setSelection] = useState<Selection>(() => fromRequest(request));

  // 새 열기 요청(새 객체)이 오면 그 파일·그 수정으로
  useEffect(() => {
    if (request !== undefined) setSelection(fromRequest(request));
  }, [request]);

  const files = diffFiles(state);
  if (files.length === 0) return <p className="side-empty">{t("sideEmpty")}</p>;

  const wanted = selection.path ?? state.edits.find((e) => e.toolUseId === selection.toolUseId)?.path;
  const path = files.some((f) => f.path === wanted) ? wanted : files[0]?.path;
  const edits = path === undefined ? [] : editsOf(state, path);
  const found = edits.findIndex((e) => e.toolUseId === selection.toolUseId);
  const index = found === -1 ? edits.length - 1 : found;
  const current = edits[index];
  const diff = current === undefined ? undefined : editDiff(current.tool, current.input);
  const step = (delta: number): void => {
    const next = edits[index + delta];
    if (next !== undefined) setSelection({ path: next.path, toolUseId: next.toolUseId });
  };

  return (
    <div className="side-diff">
      <ul className="side-list">
        {files.map((file) => (
          <li key={file.path}>
            <button type="button" className="side-row" data-testid="diff-file" aria-current={file.path === path}
              onClick={() => setSelection({ path: file.path })}>
              <span className="side-row-path" data-testid="diff-file-path">{relativePath(state.cwd, file.path)}</span>
              <span className="side-row-meta">{t("diffEditCount", { count: file.count })}</span>
              <span className="side-row-meta">{t("diffAdded", { added: file.added, removed: file.removed })}</span>
            </button>
          </li>
        ))}
      </ul>
      {current === undefined ? null : (
        <div className="side-diff-view">
          <div className="side-diff-nav">
            <button type="button" aria-label={t("diffPrev")} title={t("diffPrev")} disabled={index === 0} onClick={() => step(-1)}>‹</button>
            <span data-testid="diff-step">{t("diffStep", { index: index + 1, total: edits.length, time: timeLabel(current.at) })}</span>
            <button type="button" aria-label={t("diffNext")} title={t("diffNext")} disabled={index === edits.length - 1} onClick={() => step(1)}>›</button>
          </div>
          {diff === undefined ? null : <DiffView diff={diff} />}
        </div>
      )}
    </div>
  );
}

function fromRequest(request: SideOpenRequest | undefined): Selection {
  if (request === undefined) return {};
  return {
    ...(request.path === undefined ? {} : { path: request.path }),
    ...(request.toolUseId === undefined ? {} : { toolUseId: request.toolUseId }),
  };
}
