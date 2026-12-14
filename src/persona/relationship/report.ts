import { localDateKey } from "../condition/dates.js";
import type { Experience } from "../memory/experience.js";
import { charCount, signed, sliceChars } from "../text.js";
import { formatValueChange } from "./compute.js";
import type { RelationshipEntry, RelationshipFile, RelationshipSnapshot } from "./ledger.js";
import { approvedFor } from "./proposal.js";
import { describeRuleOverrides } from "./rules.js";

export const NO_PENDING_MESSAGE = "대기 중인 제안이 없어요.";

const STAGE_TEXT_PREVIEW_CHARS = 24;
const RECENT_ENTRY_COUNT = 3;

/** 시작할 때 관계 파일을 읽지 못해 관계 없이 연 경우. */
export function relationshipDisabledMessage(reason: string): string {
  return `관계 파일을 읽지 못해 이번 실행은 관계 없이 시작했어요: ${reason}`;
}

export interface RelationshipReportInput {
  file: RelationshipFile;
  experiences: readonly Experience[];
}

/** 로컬 `MM-DD`. */
function monthDay(isoTime: string): string {
  return localDateKey(new Date(isoTime)).slice(5);
}

/** 서술이 길면 앞 24자(끝 공백 제거)와 `…`. */
function previewStageText(text: string): string {
  if (charCount(text) <= STAGE_TEXT_PREVIEW_CHARS) return text;
  return `${sliceChars(text, STAGE_TEXT_PREVIEW_CHARS).trimEnd()}…`;
}

/** `친밀도 38 (2단계까지 7) · 신뢰 52`. 다음 경계가 없으면 괄호를 뺀다. */
function gaugeLine(snapshot: RelationshipSnapshot): string {
  const nextBoundary = snapshot.rules.stages[snapshot.stage];
  const intimacy =
    nextBoundary === undefined
      ? `친밀도 ${Math.floor(snapshot.intimacy)}`
      : `친밀도 ${Math.floor(snapshot.intimacy)} (${snapshot.stage + 1}단계까지 ${Math.ceil(nextBoundary - snapshot.intimacy)})`;
  return `  ${intimacy} · 신뢰 ${Math.floor(snapshot.trust)}`;
}

function stageLine(file: RelationshipFile): string {
  const { stage } = file.snapshot;
  const approved = approvedFor(file, stage);
  return approved ? `  단계 ${stage}: ${previewStageText(approved.text)}` : `  단계 ${stage}: 확정된 서술 없음`;
}

function pendingLine(file: RelationshipFile): string {
  const { pending } = file.stages;
  return pending ? `  대기 중인 제안: ${pending.stage}단계 (/relationship review)` : "  대기 중인 제안: 없음";
}

function entryLine(entry: RelationshipEntry, experiences: readonly Experience[]): string {
  const summary = experiences.find((experience) => experience.id === entry.id)?.summary ?? "(지워진 기억)";
  return `    ${monthDay(entry.at)} ${summary} (친밀도 ${signed(entry.intimacy)}, 신뢰 ${signed(entry.trust)})`;
}

function recentEntryLines(file: RelationshipFile, experiences: readonly Experience[]): string[] {
  const recent = file.entries.slice(-RECENT_ENTRY_COUNT).reverse();
  if (recent.length === 0) return ["  최근 관계를 움직인 기억: 없음"];
  return ["  최근 관계를 움직인 기억", ...recent.map((entry) => entryLine(entry, experiences))];
}

function rulesLine(file: RelationshipFile): string {
  const overrides = describeRuleOverrides(file.snapshot.rules);
  if (overrides.length === 0) return "  적용 중인 규칙: 기본값";
  const lastChange = file.history.filter((event) => event.kind === "rulesChanged").at(-1);
  const since = lastChange ? ` (${monthDay(lastChange.at)}부터)` : "";
  return `  적용 중인 규칙: 기본값 + ${overrides.join(", ")}${since}`;
}

/** `/relationship`이 출력할 관계 화면. 사용자가 직접 보므로 숫자를 모두 보인다. */
export function formatRelationshipReport(input: RelationshipReportInput): string {
  const { file, experiences } = input;
  return [
    "관계",
    gaugeLine(file.snapshot),
    stageLine(file),
    pendingLine(file),
    ...recentEntryLines(file, experiences),
    rulesLine(file),
  ].join("\n");
}

/** `/relationship recompute`가 확인을 받기 전에 보이는 미리보기. */
export function formatRecomputePreview(before: RelationshipSnapshot, after: RelationshipSnapshot): string {
  return [
    "처음부터 다시 계산한 결과",
    `  ${formatValueChange(before, after)}`,
    '  "지금부터만"으로 적용했던 이전 규칙들은 무시하고 원장 전체를 지금 규칙으로 계산해요.',
  ].join("\n");
}
