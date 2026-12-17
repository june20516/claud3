import { useEffect, useRef, useState } from "react";
import type { PermissionDecision } from "../../../harness/prompts.js";
import type { PermissionCardRequest } from "../../shared/ipc.js";
import { Markdown } from "../markdown/Markdown.js";
import { t } from "../messages.js";
import { focusUnlessTyping } from "../sheets/keys.js";

/** 접힌 상태에서 보이는 줄 수 */
const PREVIEW_LINES = 8;

export interface PlanCardProps {
  request: PermissionCardRequest;
  onDecide(decision: PermissionDecision): void;
  /** 보조 패널 계획 탭에서 전체를 본다. 없으면 버튼을 그리지 않는다 */
  onOpenFull?(): void;
}

const CHOICES: { key: string; label: "planApprove" | "planApproveEdits" | "planKeep"; decision: PermissionDecision }[] = [
  { key: "1", label: "planApprove", decision: "allow" },
  { key: "2", label: "planApproveEdits", decision: "allowAcceptEdits" },
  { key: "3", label: "planKeep", decision: "deny" },
];

export function PlanCard({ request, onDecide, onOpenFull }: PlanCardProps) {
  const [expanded, setExpanded] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { focusUnlessTyping(ref.current); }, []);

  const lines = (request.plan?.text ?? "").split("\n");
  const long = lines.length > PREVIEW_LINES;
  const shown = long && !expanded ? lines.slice(0, PREVIEW_LINES).join("\n") : lines.join("\n");

  const onKeyDown = (event: React.KeyboardEvent): void => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === "Escape") {
      event.preventDefault();
      onDecide("deny");
      return;
    }
    const choice = CHOICES.find((c) => c.key === event.key);
    if (choice !== undefined) {
      event.preventDefault();
      onDecide(choice.decision);
    }
  };

  return (
    <div ref={ref} tabIndex={-1} data-testid="card" className="card plan-card" onKeyDown={onKeyDown}>
      <div className="card-title">{t("planTitle")}</div>
      <div className="plan-body"><Markdown text={shown} /></div>
      {long && <button type="button" onClick={() => setExpanded(!expanded)}>{t(expanded ? "planCollapse" : "planExpand")}</button>}
      {onOpenFull !== undefined && <button type="button" onClick={onOpenFull}>{t("planOpenFull")}</button>}
      <div className="card-actions">
        {CHOICES.map((choice) => (
          <button key={choice.decision} type="button" className={choice.decision === "allow" ? "primary" : undefined} onClick={() => onDecide(choice.decision)}>
            <span className="card-key">{choice.key}</span>
            <span className="card-label">{t(choice.label)}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
