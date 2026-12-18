/**
 * 룰북 합치기 (spec 2 4절 "룰북 합치기"): 앱 룰북에 새 소스 룰북을 더할 때 모델이 합친 초안을 만든다.
 * 사용자는 초안을 보고 더하기·충돌마다 고르며, `applyMergeChoices`가 그 결과를 룰북 글로 만든다.
 */
import { isRecord } from "../guards.js";
import type { ModelClient } from "../model/client.js";

export interface MergeDraft {
  /** 이미 있어 넣지 않을 줄 */
  duplicates: string[];
  /** 더할 줄 */
  additions: string[];
  conflicts: { existing: string; incoming: string }[];
  /** 그 도구에서만 뜻이 있는 줄(표시만) */
  toolSpecific: string[];
}

export interface MergeRulebookParams {
  /** 지금 앱 룰북(`harness/AGENTS.md`) */
  current: string;
  /** 새 소스 원문 */
  incoming: string;
  /** 지난번에 가져온 원문(`imports/<소스>.md`). 처음이면 undefined */
  previous: string | undefined;
  /** 없으면(키 없음) 바로 fallback */
  model: ModelClient | undefined;
}

export interface MergeChoices {
  /** 더할 줄 묶음을 더하는지 */
  add: boolean;
  /** 충돌마다(초안 순서) 기존 유지 / 새것으로 */
  conflicts: ("keep" | "take")[];
}

const MERGE_MODEL = "claude-sonnet-5-5";
const MERGE_MAX_TOKENS = 8192;

const STRING_LIST = { type: "array", items: { type: "string" } };

/** API가 `maxItems`를 거부하므로 넣지 않는다(probe 경계 Step 4) */
export const MERGE_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    duplicates: STRING_LIST,
    additions: STRING_LIST,
    conflicts: {
      type: "array",
      items: {
        type: "object",
        properties: { existing: { type: "string" }, incoming: { type: "string" } },
        required: ["existing", "incoming"],
        additionalProperties: false,
      },
    },
    toolSpecific: STRING_LIST,
  },
  required: ["duplicates", "additions", "conflicts", "toolSpecific"],
  additionalProperties: false,
};

const SYSTEM = [
  "너는 코딩 에이전트의 룰북(지시 파일)을 합치는 도우미다.",
  "지금 룰북에 새 소스 룰북을 더하려 한다. 새 소스 룰북의 줄을 다음 넷으로 나눠라.",
  "- duplicates: 지금 룰북에 같은 뜻의 지시가 이미 있어 넣지 않을 줄",
  "- additions: 지금 룰북에 없어 더할 줄(원문 그대로, 순서 유지)",
  "- conflicts: 지금 룰북의 지시와 어긋나는 줄. existing은 지금 룰북에 있는 그 줄을 글자 그대로, incoming은 새 줄",
  "- toolSpecific: 특정 도구(다른 CLI의 명령·설정 이름 등)에서만 뜻이 있는 줄",
  "지난 원문이 주어지면 지난 원문에서 새로 생기거나 바뀐 줄만 나눠라. 그대로인 줄은 어디에도 넣지 않는다.",
  "제목·빈 줄은 따로 다루지 말고 내용 줄에 붙여라. 줄을 지어내거나 고쳐 쓰지 말라.",
].join("\n");

function buildPrompt({ current, incoming, previous }: MergeRulebookParams): string {
  const parts = [`<current>\n${current}\n</current>`];
  if (previous !== undefined) parts.push(`<previous>\n${previous}\n</previous>`);
  parts.push(`<incoming>\n${incoming}\n</incoming>`);
  return parts.join("\n\n");
}

function stringList(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every((item) => typeof item === "string") ? [...value] : undefined;
}

/** 모델 출력 → 초안. 모양이 틀리면 undefined */
export function parseMergeDraft(value: unknown): MergeDraft | undefined {
  if (!isRecord(value) || !Array.isArray(value.conflicts)) return undefined;
  const duplicates = stringList(value.duplicates);
  const additions = stringList(value.additions);
  const toolSpecific = stringList(value.toolSpecific);
  if (!duplicates || !additions || !toolSpecific) return undefined;
  const conflicts: MergeDraft["conflicts"] = [];
  for (const conflict of value.conflicts) {
    if (!isRecord(conflict) || typeof conflict.existing !== "string" || typeof conflict.incoming !== "string") return undefined;
    conflicts.push({ existing: conflict.existing, incoming: conflict.incoming });
  }
  return { duplicates, additions, conflicts, toolSpecific };
}

/**
 * 지금 룰북이 비었으면 모델 없이 새 원문 전체를 더할 줄로 낸다.
 * 모델이 없거나 호출이 실패하거나 출력 모양이 틀리면 `{ fallback: true }`("그대로 덧붙이기 / 건너뛰기"를 묻는다).
 */
export async function mergeRulebook(params: MergeRulebookParams): Promise<MergeDraft | { fallback: true }> {
  if (params.current.trim() === "") {
    return { duplicates: [], additions: [params.incoming], conflicts: [], toolSpecific: [] };
  }
  if (!params.model) return { fallback: true };
  try {
    const result = await params.model.structured({
      model: MERGE_MODEL,
      system: SYSTEM,
      prompt: buildPrompt(params),
      schema: MERGE_SCHEMA,
      maxTokens: MERGE_MAX_TOKENS,
      purpose: "rulebookMerge",
    });
    return parseMergeDraft(result.value) ?? { fallback: true };
  } catch {
    return { fallback: true };
  }
}

/** 끝에 줄들을 붙인다. 앞 글이 있으면 빈 줄 하나를 두고, 결과는 줄바꿈으로 끝난다 */
function appendLines(text: string, lines: string[]): string {
  if (lines.length === 0) return text;
  const body = text.replace(/\s+$/, "");
  const added = `${lines.join("\n")}\n`;
  return body === "" ? added : `${body}\n\n${added}`;
}

/** 사용자의 선택대로 룰북 글을 만든다: 충돌 "새것으로"는 기존 줄을 바꾸고(없으면 끝에), 더하기는 끝에 붙인다 */
export function applyMergeChoices(current: string, draft: MergeDraft, choices: MergeChoices): string {
  let text = current;
  const appended: string[] = [];
  draft.conflicts.forEach((conflict, index) => {
    if (choices.conflicts[index] !== "take") return;
    if (conflict.existing !== "" && text.includes(conflict.existing)) {
      text = text.replace(conflict.existing, () => conflict.incoming);
    } else {
      appended.push(conflict.incoming);
    }
  });
  if (choices.add) appended.push(...draft.additions);
  return appendLines(text, appended);
}
