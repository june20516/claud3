import { useEffect, useRef, useState } from "react";
import type { PermissionDecision } from "../../../harness/prompts.js";
import { editDiff } from "../../../diffModel.js";
import type { PermissionCardRequest } from "../../shared/ipc.js";
import { DiffView } from "../chat/DiffView.js";
import { t } from "../messages.js";
import { focusUnlessTyping } from "../sheets/keys.js";

export interface PermissionCardProps {
  request: PermissionCardRequest;
  position: { index: number; total: number };
  onDecide(decision: PermissionDecision): void;
}

/** "자세히"에 보일 내용: Bash는 명령 전문, Edit·Write는 diff, 그 밖은 JSON */
function Detail({ request }: { request: PermissionCardRequest }) {
  const input = request.input ?? {};
  if (request.toolName === "Bash" && typeof input.command === "string") {
    return <pre data-testid="detail">{input.command}</pre>;
  }
  const diff = editDiff(request.toolName, input);
  if (diff !== undefined) return <DiffView diff={diff} />;
  return <pre data-testid="detail">{JSON.stringify(input, null, 2)}</pre>;
}

export function PermissionCard({ request, position, onDecide }: PermissionCardProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { focusUnlessTyping(ref.current); }, []);

  const choices: { key: string; label: string; decision: PermissionDecision }[] = [
    { key: "1", label: t("permAllow"), decision: "allow" },
    ...(request.alwaysAllow === undefined ? [] : [{ key: "2", label: t("permAlways"), decision: "always" as const }]),
    { key: request.alwaysAllow === undefined ? "2" : "3", label: t("permDeny"), decision: "deny" },
  ];

  const onKeyDown = (event: React.KeyboardEvent): void => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === "Escape") {
      event.preventDefault();
      onDecide("deny");
      return;
    }
    const choice = choices.find((c) => c.key === event.key);
    if (choice !== undefined) {
      event.preventDefault();
      onDecide(choice.decision);
    }
  };

  return (
    <div ref={ref} tabIndex={-1} data-testid="card" className="card permission-card" onKeyDown={onKeyDown}>
      {position.total > 1 && <div className="card-queue">{t("cardQueue", { index: position.index + 1, total: position.total })}</div>}
      <div className="card-title">{t("permTitle", { tool: request.toolName, summary: request.summary })}</div>
      {request.askReason !== undefined && <div className="card-reason">{request.askReason}</div>}
      <div className="card-actions">
        {choices.map((choice) => (
          <button key={choice.decision} type="button" className={choice.decision === "allow" ? "primary" : undefined} onClick={() => onDecide(choice.decision)}>
            <span className="card-key">{choice.key}</span>
            <span className="card-label">{choice.label}</span>
            {choice.decision === "always" && request.alwaysAllow !== undefined && <span className="card-desc">{request.alwaysAllow.label}</span>}
          </button>
        ))}
        {request.input !== undefined && (
          <button type="button" className="card-more" onClick={() => setOpen(!open)}>{t("permDetail")}</button>
        )}
      </div>
      {open && <Detail request={request} />}
    </div>
  );
}
