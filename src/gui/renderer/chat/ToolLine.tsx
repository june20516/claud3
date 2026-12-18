import { useContext, useState } from "react";
import { editDiff } from "../../../diffModel.js";
import { t } from "../messages.js";
import { OpenSideContext } from "../side/layout.js";
import { DiffView } from "./DiffView.js";
import { groupLabel } from "./state.js";
import type { ToolView } from "./state.js";

const STATUS_MARK = { running: "…", ok: "✓", error: "✗" } as const;

function statusLabel(status: ToolView["status"]): string {
  return status === "ok" ? t("toolOk") : status === "error" ? t("toolError") : t("toolRunning");
}

function ToolRow({ tool }: { tool: ToolView }) {
  const [open, setOpen] = useState(false);
  const diff = editDiff(tool.name, tool.input);
  const openSide = useContext(OpenSideContext);
  return (
    <div className="tool">
      <div className="tool-row">
        <button type="button" className={`tool-line ${tool.status}`} aria-expanded={open} onClick={() => setOpen(!open)}>
          <span className="tool-name">{tool.name}</span>
          <span className="tool-target">{tool.summary}</span>
          {diff === undefined ? null : (
            <span className="tool-diff-count">{t("diffAdded", { added: diff.added, removed: diff.removed })}</span>
          )}
          <span className="tool-status" role="img" aria-label={statusLabel(tool.status)}>
            {STATUS_MARK[tool.status]}
          </span>
        </button>
        {/* 수정 도구면 보조 패널 diff 탭에서 그 파일·그 수정을 연다 */}
        {diff !== undefined && openSide !== undefined ? (
          <button type="button" className="tool-open-side"
            onClick={() => openSide({ tab: "diff", path: diff.path, toolUseId: tool.toolUseId })}>
            {t("toolOpenDiff")}
          </button>
        ) : null}
      </div>
      {open ? (
        <div className="tool-detail">
          {diff === undefined ? (
            <>
              <div className="tool-section">{t("toolInput")}</div>
              <pre>{JSON.stringify(tool.input, null, 2)}</pre>
            </>
          ) : (
            <DiffView diff={diff} />
          )}
          <div className="tool-section">{t("toolResult")}</div>
          <pre>{tool.result ?? t("toolNoResult")}</pre>
        </div>
      ) : null}
    </div>
  );
}

/** 도구 호출 묶음. 읽기·검색만 모였으면 한 줄 요약으로 접고, 누르면 각 도구를 보인다. */
export function ToolLine({ tools }: { tools: ToolView[] }) {
  const label = groupLabel(tools);
  const [expanded, setExpanded] = useState(false);
  if (label === undefined) {
    return (
      <div className="tools">
        {tools.map((tool) => (
          <ToolRow key={tool.toolUseId} tool={tool} />
        ))}
      </div>
    );
  }
  const failed = tools.some((tool) => tool.status === "error");
  return (
    <div className="tools">
      <button type="button" className={`tool-group ${failed ? "error" : ""}`} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {label}
      </button>
      {expanded ? tools.map((tool) => <ToolRow key={tool.toolUseId} tool={tool} />) : null}
    </div>
  );
}
