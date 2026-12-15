import { createHash } from "node:crypto";
import { validateProfile } from "../profile.js";
import type { PersonaProfile } from "../profile.js";
import { applyOps, canonicalJson, readText } from "./changes.js";
import type { ChangeOp, TextPath } from "./changes.js";
import type { GrowthFile } from "./ledger.js";

export interface Conflict {
  path: TextPath;
  original: string;
  grown: string;
}

export function profileFingerprint(profile: PersonaProfile): string {
  return createHash("sha256").update(canonicalJson(profile)).digest("hex");
}

/** 되돌리지 않은 묶음의 연산을 승인 순으로 편다. */
function activeOps(file: GrowthFile): ChangeOp[] {
  return file.changes.filter((change) => change.revertedAt === undefined).flatMap((change) => change.ops);
}

/** 경로마다 마지막 set의 base가 지금 원본 값과 다르면 충돌이다. */
function findConflicts(original: PersonaProfile, ops: readonly ChangeOp[]): Conflict[] {
  const lastSets = new Map<TextPath, { base: string; after: string }>();
  for (const op of ops) {
    if (op.op === "set") {
      lastSets.set(op.path, { base: op.base, after: op.after });
    }
  }
  const conflicts: Conflict[] = [];
  for (const [path, { base, after }] of lastSets) {
    const current = readText(original, path);
    if (base !== current) {
      conflicts.push({ path, original: current, grown: after });
    }
  }
  return conflicts;
}

/** 원본 구조가 깨져 있으면 적용 중에 던질 수 있어 실패로 본다. */
function tryApply(original: PersonaProfile, ops: readonly ChangeOp[]): PersonaProfile | undefined {
  try {
    return applyOps(original, ops);
  } catch {
    return undefined;
  }
}

/**
 * 원본 위에 승인된 묶음을 덧씌운 현재 프로필과 충돌을 계산한다.
 * 결과가 프로필 검증을 통과하지 못하면 원본을 그대로 돌려주고 valid는 false다.
 */
export function projectProfile(
  original: PersonaProfile,
  file: GrowthFile,
): { profile: PersonaProfile; conflicts: Conflict[]; valid: boolean } {
  const ops = activeOps(file);
  const projected = tryApply(original, ops);
  if (projected === undefined || !validateProfile(projected).ok) {
    return { profile: original, conflicts: [], valid: false };
  }
  return { profile: projected, conflicts: findConflicts(original, ops), valid: true };
}

export function needsProjectionWrite(original: PersonaProfile, file: GrowthFile): boolean {
  const projection = file.projection;
  return (
    projection === null ||
    projection.baseFingerprint !== profileFingerprint(original) ||
    projection.revision !== file.revision
  );
}
