import type { Experience } from "../memory/experience.js";
import { formatMemoryDate } from "../prompt.js";
import { describeOp, pathLabel } from "./changes.js";
import type { GrowthFile } from "./ledger.js";
import type { Conflict } from "./project.js";

/** 시스템 append의 "마음에 담아 둔 변화" 단락에 들어갈 문구 모음. */
export interface GrowthPromptContext {
  note: string | null;
  changes: string[];
  evidence: string[];
  conflicts: string[];
}

function evidenceLine(experience: Experience): string {
  const feeling = experience.feeling.trim() === "" ? "" : ` (${experience.feeling})`;
  return `${formatMemoryDate(experience.at)} ${experience.summary}${feeling}`;
}

/** 대기 초안과 원본 충돌을 문구로 만든다. 둘 다 없으면 null. */
export function buildGrowthPromptContext(
  file: GrowthFile,
  conflicts: readonly Conflict[],
  experiences: readonly Experience[],
): GrowthPromptContext | null {
  const { draft } = file;
  if (draft === null && conflicts.length === 0) {
    return null;
  }
  const byId = new Map(experiences.map((experience) => [experience.id, experience]));
  const evidence: string[] = [];
  for (const id of draft?.evidence ?? []) {
    const experience = byId.get(id);
    if (experience !== undefined) {
      evidence.push(evidenceLine(experience));
    }
  }
  return {
    note: draft?.note ?? null,
    changes: (draft?.ops ?? []).map(describeOp),
    evidence,
    conflicts: conflicts.map(
      (conflict) => `${pathLabel(conflict.path)}: 원본은 "${conflict.original}", 지금은 "${conflict.grown}"`,
    ),
  };
}
