import { describe, expect, it, vi } from "vitest";
import {
  createAskUserTool,
  createSubmitPlanTool,
  createSubmitResearchTool,
  createUpdateTodosTool,
} from "../src/harness/tools.js";
import type { PermissionDecision, PermissionPrompter, UserQuestionPrompter } from "../src/harness/prompts.js";
import type { PermissionMode } from "../src/harness/events.js";

const signal = new AbortController().signal;

const QUESTIONS_INPUT = {
  questions: [
    {
      question: "어느 쪽으로 할까요?",
      header: "방향",
      options: [
        { label: "A", description: "첫째" },
        { label: "B", description: "둘째" },
      ],
      multiSelect: false,
    },
  ],
};

describe("ask_user", () => {
  it("이름·설명·입력 스키마를 가진다", () => {
    const tool = createAskUserTool(async () => ({}));
    expect(tool.name).toBe("ask_user");
    expect(tool.description).not.toBe("");
    expect(tool.inputSchema.type).toBe("object");
    expect(tool.inputSchema.required).toEqual(["questions"]);
  });

  it("질문을 묻고 답 요약을 돌려준다", async () => {
    const ask = vi.fn<UserQuestionPrompter>(async () => ({ "어느 쪽으로 할까요?": "A" }));
    const result = await createAskUserTool(ask).handler(QUESTIONS_INPUT, signal);
    expect(ask).toHaveBeenCalledWith({ questions: expect.any(Array), signal });
    expect(result).toEqual({ text: "질문: 어느 쪽으로 할까요?\n답: A" });
  });

  it("질문이 여러 개면 질문·답 쌍을 빈 줄로 나눠 돌려준다", async () => {
    const second = { ...QUESTIONS_INPUT.questions[0], question: "서두를까요?", header: "속도" };
    const input = { questions: [QUESTIONS_INPUT.questions[0], second] };
    const ask: UserQuestionPrompter = async () => ({ "어느 쪽으로 할까요?": "A", "서두를까요?": "직접 쓴 답" });
    const result = await createAskUserTool(ask).handler(input, signal);
    expect(result).toEqual({
      text: "질문: 어느 쪽으로 할까요?\n답: A\n\n질문: 서두를까요?\n답: 직접 쓴 답",
    });
  });

  it("취소하면 답하지 않았다고 알린다", async () => {
    const result = await createAskUserTool(async () => undefined).handler(QUESTIONS_INPUT, signal);
    expect(result).toEqual({ text: "사용자가 질문에 답하지 않았습니다", isError: true });
  });

  it("형식이 틀리면 오류 결과를 돌려주고 묻지 않는다", async () => {
    const ask = vi.fn<UserQuestionPrompter>(async () => ({}));
    const tool = createAskUserTool(ask);
    expect(await tool.handler({ questions: [] }, signal)).toEqual({
      text: "질문 형식을 읽지 못했습니다",
      isError: true,
    });
    expect(await tool.handler("문자열", signal)).toEqual({ text: "질문 형식을 읽지 못했습니다", isError: true });
    expect(ask).not.toHaveBeenCalled();
  });
});

describe("submit_plan", () => {
  function setup(decision: PermissionDecision, mode: PermissionMode = "plan") {
    const prompter = vi.fn<PermissionPrompter>(async () => decision);
    const setMode = vi.fn(async () => {});
    return { prompter, setMode, tool: createSubmitPlanTool({ prompter, setMode, currentMode: () => mode }) };
  }

  it("계획 승인 질문을 화면에 넘긴다", async () => {
    const { tool, prompter } = setup("allow");
    await tool.handler({ plan: "1. 고친다" }, signal);
    expect(prompter).toHaveBeenCalledWith({
      toolName: "submit_plan",
      summary: "계획 승인",
      plan: { text: "1. 고친다" },
      signal,
    });
  });

  it("allow는 default 모드로 바꾼다", async () => {
    const { tool, setMode } = setup("allow");
    expect(await tool.handler({ plan: "계획" }, signal)).toEqual({ text: "계획이 승인되었습니다. 진행하세요" });
    expect(setMode).toHaveBeenCalledWith("default");
  });

  it("allowAcceptEdits는 acceptEdits 모드로 바꾼다", async () => {
    const { tool, setMode } = setup("allowAcceptEdits");
    await tool.handler({ plan: "계획" }, signal);
    expect(setMode).toHaveBeenCalledWith("acceptEdits");
  });

  it("계획 모드가 아니면 승인해도 모드를 바꾸지 않는다", async () => {
    for (const mode of ["default", "acceptEdits", "auto"] as const) {
      const { tool, setMode } = setup("allowAcceptEdits", mode);
      expect(await tool.handler({ plan: "계획" }, signal)).toEqual({ text: "계획이 승인되었습니다. 진행하세요" });
      expect(setMode).not.toHaveBeenCalled();
    }
  });

  it("거절하면 모드를 바꾸지 않고 오류가 아닌 안내를 돌려준다", async () => {
    const { tool, setMode } = setup("deny");
    expect(await tool.handler({ plan: "계획" }, signal)).toEqual({
      text: "사용자가 계획을 승인하지 않았습니다. 계획을 계속 다듬어 주세요",
    });
    expect(setMode).not.toHaveBeenCalled();
  });

  it("plan이 문자열이 아니면 오류 결과", async () => {
    const { tool, prompter } = setup("allow");
    const result = await tool.handler({ plan: 3 }, signal);
    expect(result.isError).toBe(true);
    expect(prompter).not.toHaveBeenCalled();
  });
});

describe("update_todos", () => {
  it("목록 전체를 알리고 확인 문구를 돌려준다", async () => {
    const onUpdate = vi.fn();
    const items = [
      { text: "조사", status: "done" },
      { text: "구현", status: "in_progress" },
      { text: "검증", status: "pending" },
    ];
    const result = await createUpdateTodosTool(onUpdate).handler({ items }, signal);
    expect(onUpdate).toHaveBeenCalledWith(items);
    expect(result.isError).toBeUndefined();
    expect(result.text).toContain("3");
  });

  it("status가 없거나 모르는 값이면 오류 결과이고 알리지 않는다", async () => {
    const onUpdate = vi.fn();
    const tool = createUpdateTodosTool(onUpdate);
    expect((await tool.handler({ items: [{ text: "조사" }] }, signal)).isError).toBe(true);
    expect((await tool.handler({ items: [{ text: "조사", status: "끝" }] }, signal)).isError).toBe(true);
    expect((await tool.handler({}, signal)).isError).toBe(true);
    expect(onUpdate).not.toHaveBeenCalled();
  });
});

describe("submit_research", () => {
  it("받은 스키마를 쓰고 입력을 검증 없이 넘긴다", async () => {
    const schema = { type: "object", properties: { summary: { type: "string" } } };
    const onSubmit = vi.fn();
    const tool = createSubmitResearchTool(schema, onSubmit);
    expect(tool.name).toBe("submit_research");
    expect(tool.inputSchema).toBe(schema);
    const result = await tool.handler({ summary: "요약" }, signal);
    expect(onSubmit).toHaveBeenCalledWith({ summary: "요약" });
    expect(result).toEqual({ text: "조사 결과를 받았습니다" });
  });
});
