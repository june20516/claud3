import { askOne, errorReason } from "../create.js";
import type { PersonaCreateIo } from "../create.js";
import { formatGrowthReport, growthDisabledMessage, messagePreview, shortDate } from "./report.js";
import type { ChangeSet } from "./ledger.js";
import type { GrowthTracker } from "./tracker.js";

// 되돌리기(undo)는 숨은 비상구다(spec 4.6). /help·/growth 출력·사용법에 내지 않는다.

export interface PersonaGrowth {
  report(): string;
  undo(changeId: string, io: PersonaCreateIo): Promise<void>;
}

export interface GrowthCommandsDeps {
  tracker: Pick<GrowthTracker, "current" | "sessionConflicts" | "undo" | "readChange">;
  displayName: string;
}

const HEADER = "성장";
const CONFIRM = "되돌리기";
const CANCEL = "취소";
const MISSING_MESSAGE = "그런 변경이 없어요.";

export function createGrowthCommands(deps: GrowthCommandsDeps): PersonaGrowth {
  const { tracker, displayName } = deps;

  async function undo(changeId: string, io: PersonaCreateIo): Promise<void> {
    // 다른 창이 승인·되돌린 것도 보이게 디스크에서 찾는다.
    let change: ChangeSet | undefined;
    try {
      change = await tracker.readChange(changeId);
    } catch (error) {
      io.print(`되돌리지 못했어요: ${errorReason(error)}`);
      return;
    }
    if (change === undefined || change.revertedAt !== undefined) {
      io.print(MISSING_MESSAGE);
      return;
    }
    const answer = await askOne(io, HEADER, `이 변경을 되돌릴까요? ${shortDate(change.approvedAt)} "${messagePreview(change.message)}"`, [CONFIRM, CANCEL]);
    if (answer !== CONFIRM) {
      io.print("취소했어요.");
      return;
    }
    try {
      const result = await tracker.undo(changeId);
      if (result.ok) io.print("되돌렸어요. 다음 세션부터 반영돼요.");
      else io.print(result.kind === "missing" ? MISSING_MESSAGE : `되돌리지 못했어요: ${result.reason}`);
    } catch (error) {
      io.print(`되돌리지 못했어요: ${errorReason(error)}`);
    }
  }

  return {
    report: () => formatGrowthReport(tracker.current(), tracker.sessionConflicts(), displayName),
    undo,
  };
}

export function disabledGrowthCommands(reason: string): PersonaGrowth {
  const message = growthDisabledMessage(reason);
  return {
    report: () => message,
    undo: async (_changeId, io) => {
      io.print(message);
    },
  };
}
