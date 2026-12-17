import { useEffect, useState } from "react";

import { t } from "../messages.js";
import type { SideFileApi } from "./fileApi.js";
import { FileViewer } from "./FileViewer.js";
import { relativePath } from "./fileTree.js";
import type { SidePanelState } from "./state.js";

/** 생성물 탭: 이 세션에서 새로 만든 파일(최근순). 열 때 아직 있는지 묻고, 없으면 흐리게 "지금은 없어요" */
export function GeneratedTab({ state, api }: { state: SidePanelState; api: SideFileApi }) {
  const items = [...state.generated].sort((a, b) => b.at - a.at);
  const paths = items.map((item) => item.path);
  const key = paths.join("\n");
  const [missing, setMissing] = useState<Set<string>>(() => new Set());
  const [viewing, setViewing] = useState<string | undefined>(undefined);

  // 탭을 열 때와 목록이 바뀔 때 main에 있는지 묻는다
  useEffect(() => {
    if (paths.length === 0) return undefined;
    let alive = true;
    api.pathsExist(paths).then(
      (exists) => { if (alive) setMissing(new Set(paths.filter((_, i) => exists[i] === false))); },
      () => undefined,
    );
    return () => { alive = false; };
  }, [api, key]); // paths는 매번 새 배열이라 key(경로를 이은 글)로 비교한다

  if (viewing !== undefined) {
    return <FileViewer api={api} root={state.root} path={viewing} openLabel={t("generatedOpen")} onBack={() => setViewing(undefined)} />;
  }
  if (items.length === 0) return <p className="side-empty">{t("sideEmpty")}</p>;

  return (
    <ul className="side-list">
      {items.map((item) => {
        const gone = missing.has(item.path);
        return (
          <li key={item.path}>
            <button type="button" data-testid="generated-item" className={`side-row${gone ? " missing" : ""}`} disabled={gone}
              onClick={() => setViewing(item.path)}>
              <span className="side-row-path" data-testid="generated-path">{relativePath(state.root, item.path)}</span>
              {gone ? <span className="side-row-meta">{t("generatedMissing")}</span> : null}
            </button>
          </li>
        );
      })}
    </ul>
  );
}
