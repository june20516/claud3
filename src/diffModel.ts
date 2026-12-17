import { diffLines } from "diff";
import { isRecord } from "./harness/guards.js";

export type DiffLine = {
  kind: "add" | "remove" | "context";
  text: string;
  oldNo?: number;
  newNo?: number;
};

export interface EditDiff {
  path: string;
  lines: DiffLine[];
  added: number;
  removed: number;
}

/** 줄 단위로 나눈다. 끝의 줄바꿈이 만드는 빈 조각은 줄로 세지 않는다. */
function splitLines(value: string): string[] {
  const lines = value.split("\n");
  if (lines[lines.length - 1] === "") {
    lines.pop();
  }
  return lines;
}

/** 이전 글과 새 글의 줄 차이. 줄 번호는 1부터, 앞뒤 문맥은 따로 붙이지 않는다. */
function diffText(oldText: string, newText: string): DiffLine[] {
  const lines: DiffLine[] = [];
  let oldNo = 1;
  let newNo = 1;
  for (const part of diffLines(oldText, newText)) {
    for (const text of splitLines(part.value)) {
      if (part.added) {
        lines.push({ kind: "add", text, newNo: newNo++ });
      } else if (part.removed) {
        lines.push({ kind: "remove", text, oldNo: oldNo++ });
      } else {
        lines.push({ kind: "context", text, oldNo: oldNo++, newNo: newNo++ });
      }
    }
  }
  return lines;
}

function countOf(lines: DiffLine[], kind: DiffLine["kind"]): number {
  return lines.filter((line) => line.kind === kind).length;
}

function result(path: string, lines: DiffLine[]): EditDiff {
  return { path, lines, added: countOf(lines, "add"), removed: countOf(lines, "remove") };
}

function stringPair(value: unknown): [string, string] | undefined {
  if (!isRecord(value) || typeof value.old_string !== "string" || typeof value.new_string !== "string") {
    return undefined;
  }
  return [value.old_string, value.new_string];
}

/** Edit·MultiEdit·Write 도구 입력을 diff 줄로 바꾼다. 그 밖의 도구나 틀린 입력은 undefined. */
export function editDiff(toolName: string, input: Record<string, unknown>): EditDiff | undefined {
  const path = input.file_path;
  if (typeof path !== "string") {
    return undefined;
  }
  switch (toolName) {
    case "Edit": {
      const pair = stringPair(input);
      return pair === undefined ? undefined : result(path, diffText(...pair));
    }
    case "MultiEdit": {
      if (!Array.isArray(input.edits)) {
        return undefined;
      }
      const lines: DiffLine[] = [];
      for (const edit of input.edits) {
        const pair = stringPair(edit);
        if (pair === undefined) {
          return undefined;
        }
        lines.push(...diffText(...pair));
      }
      return result(path, lines);
    }
    case "Write":
      // 기존 파일과의 비교는 하지 않고 내용 전체를 추가로 본다.
      return typeof input.content === "string" ? result(path, diffText("", input.content)) : undefined;
    default:
      return undefined;
  }
}
