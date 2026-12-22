/** 이전 세션에서 이어받은 글 (spec 3b-2 4.3절). I/O 없음 */
import { isRecord } from "./guards.js";

export type CarryOver = {
  kind: "summary" | "handoff";
  fromSessionId: string;
  /** 표시 이름이 아니라 인격 이름 */
  fromPersona?: string;
  /** 카드·문단 문구용 */
  fromDisplayName?: string;
  text: string;
};

const HANGUL_FIRST = 0xac00;
const HANGUL_LAST = 0xd7a3;
/** 한글 음절에서 받침이 되풀이되는 간격 */
const HANGUL_FINAL_COUNT = 28;

/** 이름 뒤 주격 조사. 받침이 있는 한글 음절로 끝나면 "이", 그 밖(영문·숫자 포함)은 "가" */
export function subjectParticle(name: string): "이" | "가" {
  const code = name.charCodeAt(name.length - 1);
  const isHangul = code >= HANGUL_FIRST && code <= HANGUL_LAST;
  return isHangul && (code - HANGUL_FIRST) % HANGUL_FINAL_COUNT !== 0 ? "이" : "가";
}

function carryOverBody(carryOver: CarryOver): string {
  if (carryOver.kind === "summary") {
    return `이전 세션에서 이어지는 대화입니다. 아래는 이전 대화의 요약입니다.\n\n${carryOver.text}`;
  }
  const name = carryOver.fromDisplayName ?? carryOver.fromPersona ?? "이전 담당";
  return `${name}${subjectParticle(name)} 남긴 인수인계 글입니다. 이 글을 바탕으로 일을 이어받습니다.\n\n${carryOver.text}`;
}

/** 시스템 지침 끝에 붙일 문단 */
export function carryOverSection(carryOver: CarryOver): string {
  return `## 이어받은 대화\n\n${carryOverBody(carryOver)}`;
}

/** 필수 필드가 틀리면 undefined. 글이 아닌 선택 필드는 그 필드만 버린다 */
export function parseCarryOver(value: unknown): CarryOver | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const { kind, fromSessionId, fromPersona, fromDisplayName, text } = value;
  if ((kind !== "summary" && kind !== "handoff") || typeof fromSessionId !== "string" || typeof text !== "string") {
    return undefined;
  }
  return {
    kind,
    fromSessionId,
    text,
    ...(typeof fromPersona === "string" ? { fromPersona } : {}),
    ...(typeof fromDisplayName === "string" ? { fromDisplayName } : {}),
  };
}
