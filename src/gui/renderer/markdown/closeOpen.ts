/** 받는 중인 마크다운을 그리기 전에 덜 쓰인 부분을 정리한다 (I/O 없음). */

const FENCE_PATTERN = /^\s{0,3}(`{3,}|~{3,})/;
const TABLE_HEADER_PATTERN = /^\s*\|.*\|\s*$/;
const TABLE_DIVIDER_PATTERN = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
/** 표 머리로 읽히지 않게 앞에 붙이는 폭 없는 공백 */
const ZERO_WIDTH_SPACE = "​";

/** 닫히지 않은 코드 울타리를 닫고, 아직 표가 되지 않은 머리 줄은 문단으로 그리게 한다. */
export function closeOpenMarkdown(text: string): string {
  const lines = text.split("\n");
  let openFence: string | undefined;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? "";
    const fence = FENCE_PATTERN.exec(line)?.[1];
    if (openFence === undefined) {
      if (fence !== undefined) openFence = fence;
      continue;
    }
    // 여는 울타리와 같은 글자이고 그 이상 길면 닫는 줄
    if (fence !== undefined && fence[0] === openFence[0] && fence.length >= openFence.length && line.trim() === fence) {
      openFence = undefined;
      continue;
    }
    // 코드 블록 안의 줄은 건드리지 않는다
  }
  if (openFence !== undefined) return `${text}\n${openFence}`;

  const markAt = unfinishedTableHeader(lines);
  if (markAt === undefined) return text;
  lines[markAt] = ZERO_WIDTH_SPACE + (lines[markAt] ?? "");
  return lines.join("\n");
}

/** 구분 줄이 아직 없거나 덜 쓰인 표 머리 줄의 위치. 없으면 undefined */
function unfinishedTableHeader(lines: string[]): number | undefined {
  const last = lines.length - 1;
  const lastLine = lines[last] ?? "";
  const previous = last >= 1 ? (lines[last - 1] ?? "") : undefined;
  // 마지막 줄이 머리 줄이고 앞에 표 줄이 이어지지 않으면 다음 줄이 아직 없는 것
  if (TABLE_HEADER_PATTERN.test(lastLine)) {
    const continuesTable = previous !== undefined && (TABLE_HEADER_PATTERN.test(previous) || TABLE_DIVIDER_PATTERN.test(previous));
    return continuesTable ? undefined : last;
  }
  // 머리 줄 다음 줄이 비었거나 구분 줄이 덜 쓰였다
  if (previous !== undefined && TABLE_HEADER_PATTERN.test(previous) && /^[\s|:-]*$/.test(lastLine)) {
    return isCompleteDivider(lastLine, previous) ? undefined : last - 1;
  }
  return undefined;
}

function columnCount(row: string): number {
  return row.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").length;
}

/** 구분 줄이 머리 줄과 같은 열 수로 끝까지 쓰였는지 */
function isCompleteDivider(divider: string, header: string): boolean {
  return TABLE_DIVIDER_PATTERN.test(divider) && columnCount(divider) === columnCount(header);
}
