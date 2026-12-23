/** 하네스가 정의하는 도구(질문·계획·할 일·조사 결과). 실행기가 자기 방식으로 포장해 모델에게 준다. SDK를 import하지 않는다. */
import { join } from "node:path";
import { parseUserQuestions } from "../userQuestions.js";
import { parseSkillDocument } from "./config/skillDocument.js";
import { SKILL_FILE, type SkillInfo } from "./config/skills.js";
import { readTextOrWarn } from "./config/rulebook.js";
import { isRecord } from "./guards.js";
import type { PermissionMode } from "./events.js";
import type { PermissionPrompter, UserQuestionPrompter } from "./prompts.js";

export interface HarnessToolResult {
  text: string;
  isError?: boolean;
}

export interface HarnessTool {
  name: string;
  description: string;
  /** JSON Schema 객체 */
  inputSchema: Record<string, unknown>;
  handler(input: unknown, signal: AbortSignal): Promise<HarnessToolResult>;
}

export interface TodoItem {
  text: string;
  status: "pending" | "in_progress" | "done";
}

const TODO_STATUSES: readonly string[] = ["pending", "in_progress", "done"];

const QUESTION_UNANSWERED_MESSAGE = "사용자가 질문에 답하지 않았습니다";
const QUESTION_INVALID_MESSAGE = "질문 형식을 읽지 못했습니다";
const PLAN_APPROVED_MESSAGE = "계획이 승인되었습니다. 진행하세요";
const PLAN_DENIED_MESSAGE = "사용자가 계획을 승인하지 않았습니다. 계획을 계속 다듬어 주세요";
const RESEARCH_RECEIVED_MESSAGE = "조사 결과를 받았습니다";

function errorResult(text: string): HarnessToolResult {
  return { text, isError: true };
}

const QUESTIONS_SCHEMA = {
  type: "object",
  properties: {
    questions: {
      type: "array",
      description: "사용자에게 물을 질문 목록",
      items: {
        type: "object",
        properties: {
          question: { type: "string", description: "질문 문장" },
          header: { type: "string", description: "짧은 꼬리표(최대 12자)" },
          options: {
            type: "array",
            items: {
              type: "object",
              properties: { label: { type: "string" }, description: { type: "string" } },
              required: ["label", "description"],
              additionalProperties: false,
            },
          },
          multiSelect: { type: "boolean", description: "여러 개를 고를 수 있으면 true" },
        },
        required: ["question", "header", "options", "multiSelect"],
        additionalProperties: false,
      },
    },
  },
  required: ["questions"],
  additionalProperties: false,
};

export function createAskUserTool(ask: UserQuestionPrompter): HarnessTool {
  return {
    name: "ask_user",
    description:
      "작업 방향이나 선택이 애매해서 사용자에게 직접 물어야 할 때 쓴다. 선택지를 주고 답(고른 항목 또는 직접 쓴 글)을 돌려받는다.",
    inputSchema: QUESTIONS_SCHEMA,
    async handler(input, signal) {
      const questions = isRecord(input) ? parseUserQuestions(input) : undefined;
      if (questions === undefined) return errorResult(QUESTION_INVALID_MESSAGE);
      const answers = await ask({ questions, signal });
      if (answers === undefined) return errorResult(QUESTION_UNANSWERED_MESSAGE);
      const lines = questions.map((item) => `질문: ${item.question}\n답: ${answers[item.question] ?? ""}`);
      return { text: lines.join("\n\n") };
    },
  };
}

export interface SubmitPlanDeps {
  prompter: PermissionPrompter;
  setMode: (mode: PermissionMode) => Promise<void>;
  /** 승인 뒤 모드는 계획 모드일 때만 바꾼다 */
  currentMode: () => PermissionMode;
}

export function createSubmitPlanTool(deps: SubmitPlanDeps): HarnessTool {
  return {
    name: "submit_plan",
    description:
      "계획 모드에서 조사를 마치고 구현 계획이 정리되었을 때 쓴다. 계획을 사용자에게 보여 주고 승인을 받으면 구현을 시작할 수 있다.",
    inputSchema: {
      type: "object",
      properties: { plan: { type: "string", description: "사용자에게 보여 줄 구현 계획(마크다운)" } },
      required: ["plan"],
      additionalProperties: false,
    },
    async handler(input, signal) {
      if (!isRecord(input) || typeof input.plan !== "string") return errorResult("plan은 문자열이어야 합니다");
      const decision = await deps.prompter({
        toolName: "submit_plan",
        summary: "계획 승인",
        plan: { text: input.plan },
        signal,
      });
      if (decision === "deny") return { text: PLAN_DENIED_MESSAGE };
      // 계획 모드가 아닐 때 낸 계획은 승인해도 사용자가 고른 모드(auto 등)를 그대로 둔다.
      if (deps.currentMode() === "plan") {
        await deps.setMode(decision === "allowAcceptEdits" ? "acceptEdits" : "default");
      }
      return { text: PLAN_APPROVED_MESSAGE };
    },
  };
}

function parseTodoItems(input: unknown): TodoItem[] | undefined {
  if (!isRecord(input) || !Array.isArray(input.items)) return undefined;
  const items: TodoItem[] = [];
  for (const raw of input.items as unknown[]) {
    if (!isRecord(raw) || typeof raw.text !== "string") return undefined;
    const { status } = raw;
    if (status !== "pending" && status !== "in_progress" && status !== "done") return undefined;
    items.push({ text: raw.text, status });
  }
  return items;
}

export function createUpdateTodosTool(onUpdate: (items: TodoItem[]) => void): HarnessTool {
  return {
    name: "update_todos",
    description: "여러 단계 작업을 시작할 때와 단계를 끝낼 때마다 할 일 목록 전체를 보낸다.",
    inputSchema: {
      type: "object",
      properties: {
        items: {
          type: "array",
          description: "할 일 목록 전체(바뀐 것만이 아니라 전부)",
          items: {
            type: "object",
            properties: {
              text: { type: "string" },
              status: { type: "string", enum: [...TODO_STATUSES] },
            },
            required: ["text", "status"],
            additionalProperties: false,
          },
        },
      },
      required: ["items"],
      additionalProperties: false,
    },
    async handler(input) {
      const items = parseTodoItems(input);
      if (items === undefined) {
        return errorResult("items는 text와 status(pending·in_progress·done)를 가진 항목의 배열이어야 합니다");
      }
      onUpdate(items);
      return { text: `할 일 ${items.length}개를 갱신했습니다` };
    },
  };
}

/** 검증은 호출부 몫이다. 받은 입력을 그대로 넘긴다. */
export function createSubmitResearchTool(schema: Record<string, unknown>, onSubmit: (value: unknown) => void): HarnessTool {
  return {
    name: "submit_research",
    description: "조사를 마쳤을 때 정해진 형식으로 결과를 제출한다. 조사 끝에 한 번만 쓴다.",
    inputSchema: schema,
    async handler(input) {
      onSubmit(input);
      return { text: RESEARCH_RECEIVED_MESSAGE };
    },
  };
}

function unknownSkillMessage(skills: SkillInfo[]): string {
  const names = skills.map((skill) => skill.name);
  return `그런 스킬이 없습니다. 있는 스킬: ${names.length > 0 ? names.join(", ") : "(없음)"}`;
}

/** 스킬 목록에서 이름으로 골라 `SKILL.md` 본문(앞머리 제외)을 돌려준다. 목록은 부를 때마다 읽는다 */
export function createUseSkillTool(skills: () => SkillInfo[]): HarnessTool {
  return {
    name: "use_skill",
    description: "시스템 지침의 스킬 목록에 있는 스킬을 불러 그 지시(SKILL.md)를 읽는다. 할 일이 스킬과 맞으면 먼저 부른다.",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string", description: "스킬 이름" } },
      required: ["name"],
      additionalProperties: false,
    },
    async handler(input) {
      const list = skills();
      const name = isRecord(input) && typeof input.name === "string" ? input.name : undefined;
      const skill = list.find((item) => item.name === name);
      if (skill === undefined) return errorResult(unknownSkillMessage(list));
      let reason = "파일이 없습니다";
      const text = await readTextOrWarn(join(skill.dir, SKILL_FILE), (message) => {
        reason = message;
      });
      if (text === undefined) return errorResult(`스킬 "${skill.name}"의 ${SKILL_FILE}을 읽지 못했습니다: ${reason}`);
      return { text: `# ${skill.name}\n폴더: ${skill.dir}\n\n${parseSkillDocument(text).body.trim()}` };
    },
  };
}
