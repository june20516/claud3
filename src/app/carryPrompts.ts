// 이어가기 흐름이 앱이 넣는 턴으로 보내는 요청 글(spec 6.1절). I/O 없음

/** 요약과 인수인계 글에 똑같이 담을 것 */
const HANDOVER_ITEMS = [
  "- 목표",
  "- 내린 결정과 그 이유",
  "- 지금까지 한 일",
  "- 남은 일",
  "- 중요한 파일 경로와 명령",
].join("\n");

export const SUMMARY_REQUEST = `새 세션에서 이 일을 이어갈 수 있게 지금까지의 대화를 요약해 주세요.

담을 것:
${HANDOVER_ITEMS}

인사나 맺음말 없이 요약만 써 주세요. 도구는 쓰지 마세요.`;

export function handoffRequest(toDisplayName: string): string {
  return `${toDisplayName}에게 이 일을 넘깁니다. 인수인계 글을 써 주세요.

담을 것:
${HANDOVER_ITEMS}

받는 쪽에게 말하듯 쓰되 사실을 빠뜨리지 마세요. 도구는 쓰지 마세요.`;
}

export const GREETING_REQUEST =
  "시스템 지침에 있는 인수인계 글을 받았습니다. 받았다는 인사와 이어갈 일을 짧게 말해 주세요.";
