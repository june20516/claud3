import { t } from "../messages.js";
import type { WorkerView } from "../side/workshop.js";

type SdCharacterProps = Pick<WorkerView, "shape" | "number" | "label" | "mood">;

export const MOOD_MESSAGE = { working: "workerWorking", done: "workerDone", failed: "workerFailed" } as const;

/** CSS로 그린 작은 SD 캐릭터. 모양은 `sd-shape-<n>`, 표정은 `sd-<mood>` 클래스가 정한다 */
export function SdCharacter({ shape, number, label, mood }: SdCharacterProps) {
  return (
    <span className={`sd-character sd-shape-${shape} sd-${mood}`}>
      <span className="sd-label">{label}</span>
      <span className="sd-body" aria-hidden="true">
        <span className="sd-head">
          <span className="sd-eyes">{mood === "failed" ? "✕ ✕" : mood === "done" ? "^ ^" : "• •"}</span>
        </span>
      </span>
      {number !== undefined && <span className="sd-number">{number}</span>}
      <span className="sd-status">{t(MOOD_MESSAGE[mood])}</span>
    </span>
  );
}
