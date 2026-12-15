/** 도구 입력의 한 줄 요약 (I/O 없음). 실행기가 이벤트·권한 질문에 넣고, 화면이 이전 대화를 그릴 때 쓴다. */
import { isRecord } from "./guards.js";

const SUMMARY_MAX_LENGTH = 80;

function truncate(text: string): string {
  return text.length <= SUMMARY_MAX_LENGTH ? text : `${text.slice(0, SUMMARY_MAX_LENGTH - 1)}…`;
}

function firstLine(text: string): string {
  return text.split("\n", 1)[0] ?? "";
}

function stringField(input: Record<string, unknown>, key: string): string {
  const value = input[key];
  return typeof value === "string" ? value : "";
}

function summarizeQuestions(questions: unknown): string {
  if (!Array.isArray(questions)) return "";
  const [first]: unknown[] = questions;
  const firstQuestion = isRecord(first) ? stringField(first, "question") : "";
  return questions.length > 1 ? `질문 ${questions.length}개: ${firstQuestion}` : firstQuestion;
}

/** 도구 입력을 한 줄 요약으로. 이름은 하네스에 내는 이름(실행기 접두어를 뗀 것)이다. */
export function summarizeToolInput(toolName: string, input: Record<string, unknown>): string {
  switch (toolName) {
    case "Bash":
      return truncate(firstLine(stringField(input, "command")));
    case "Read":
    case "Edit":
    case "Write":
      return truncate(stringField(input, "file_path"));
    case "Grep":
    case "Glob":
      return truncate(stringField(input, "pattern"));
    case "AskUserQuestion":
    case "ask_user":
      return truncate(summarizeQuestions(input.questions));
    default:
      return truncate(JSON.stringify(input));
  }
}
