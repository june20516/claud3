import { charCount, sliceChars } from "../text.js";
import { pathLabel } from "./changes.js";
import type { ChangeOp } from "./changes.js";
import type { ChangeSet, GrowthFile } from "./ledger.js";
import type { Conflict } from "./project.js";

const MESSAGE_PREVIEW_CHARS = 20;

export function growthDisabledMessage(reason: string): string {
  return `성장 기능이 꺼져 있어요: ${reason}`;
}

/** 로컬 시간 기준 `MM-DD`. */
export function shortDate(iso: string): string {
  const date = new Date(iso);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${month}-${day}`;
}

/** 메시지 앞 20자. 넘으면 …을 붙인다. */
export function messagePreview(message: string): string {
  return charCount(message) > MESSAGE_PREVIEW_CHARS ? `${sliceChars(message, MESSAGE_PREVIEW_CHARS)}…` : message;
}

/** 연산을 경로 라벨별로(처음 나온 순서) 묶어 한 문장으로 줄인다. */
function summarizeOps(ops: readonly ChangeOp[]): string {
  const groups = new Map<string, { set: boolean; add: number; remove: number }>();
  for (const op of ops) {
    const label = pathLabel(op.path);
    const group = groups.get(label) ?? { set: false, add: 0, remove: 0 };
    if (op.op === "set") group.set = true;
    else group[op.op] += 1;
    groups.set(label, group);
  }
  const parts: string[] = [];
  for (const [label, group] of groups) {
    if (group.set) parts.push(`${label} 바뀜`);
    if (group.add > 0) parts.push(`${label} ${group.add}개 추가`);
    if (group.remove > 0) parts.push(`${label} ${group.remove}개 삭제`);
  }
  return parts.join(", ");
}

function changeLine(change: ChangeSet): string {
  return `  ${shortDate(change.approvedAt)} "${messagePreview(change.message)}" — ${summarizeOps(change.ops)}`;
}

export function formatGrowthReport(file: GrowthFile, conflicts: readonly Conflict[], displayName: string): string {
  const active = file.changes.filter((change) => change.revertedAt === undefined);
  const lines = ["성장", ...(active.length === 0 ? ["  아직 달라진 곳이 없어요."] : active.map(changeLine))];
  if (conflicts.length > 0) {
    const labels = conflicts.map((conflict) => pathLabel(conflict.path)).join(", ");
    lines.push(`  원본과 다른 곳: ${labels} — ${displayName}에게 전해 두었어요`);
  }
  return lines.join("\n");
}
