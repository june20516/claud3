// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PermissionCard } from "../src/gui/renderer/cards/PermissionCard.js";
import { PlanCard } from "../src/gui/renderer/cards/PlanCard.js";
import { QuestionCard } from "../src/gui/renderer/cards/QuestionCard.js";
import { reduceRequests, type PendingRequest } from "../src/gui/renderer/cards/queue.js";
import type { PermissionCardRequest, QuestionCardRequest } from "../src/gui/shared/ipc.js";
import { joinLabels, parseQuestionAnswer } from "../src/userQuestions.js";

afterEach(cleanup);

const question = (n: number, multi = false) => ({
  question: `질문${n}`, header: `h${n}`, multiSelect: multi,
  options: [{ label: "A", description: "" }, { label: "B", description: "" }, { label: "C", description: "" }],
});
const qRequest = (qs = [question(1), question(2), question(3)]): QuestionCardRequest => ({ questions: qs, source: "ask_user" });
const key = (k: string) => fireEvent.keyDown(screen.getByTestId("card"), { key: k });

describe("QuestionCard", () => {
  const setup = (request = qRequest(), typedAnswer?: string) => {
    const onAnswer = vi.fn();
    const view = render(<QuestionCard request={request} position={{ index: 0, total: 1 }} variant="card" onAnswer={onAnswer} typedAnswer={typedAnswer} />);
    return { onAnswer, view };
  };

  it("진행 표시, 숫자 키로 단일 선택하면 다음 질문, 끝나면 답을 낸다", () => {
    const { onAnswer } = setup();
    expect(screen.getByText("1/3")).toBeTruthy();
    key("1");
    expect(screen.getByText("2/3")).toBeTruthy();
    key("2"); key("3");
    expect(onAnswer).toHaveBeenCalledWith({ 질문1: "A", 질문2: "B", 질문3: "C" });
  });

  it("뒤로 버튼은 앞 질문으로 돌아가 다시 답할 수 있다", () => {
    const { onAnswer } = setup(qRequest([question(1), question(2)]));
    key("1");
    fireEvent.click(screen.getByText("뒤로"));
    expect(screen.getByText("1/2")).toBeTruthy();
    key("3"); key("2");
    expect(onAnswer).toHaveBeenCalledWith({ 질문1: "C", 질문2: "B" });
  });

  it("여러 개 고르기는 체크 후 확인에서 ', '로 잇는다", () => {
    const { onAnswer } = setup(qRequest([question(1, true)]));
    key("1"); key("3");
    expect(onAnswer).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("확인"));
    expect(onAnswer).toHaveBeenCalledWith({ 질문1: "A, C" });
  });

  it("Esc는 undefined", () => {
    const { onAnswer } = setup();
    key("Escape");
    expect(onAnswer).toHaveBeenCalledWith(undefined);
  });

  it("한글 조합 중 Esc는 닫지 않는다", () => {
    const { onAnswer } = setup();
    fireEvent.keyDown(screen.getByTestId("card"), { key: "Escape", isComposing: true });
    fireEvent.keyDown(screen.getByTestId("card"), { key: "Escape", keyCode: 229 });
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it("typedAnswer는 지금 질문의 답이 되고 다음 질문으로 간다", () => {
    const { onAnswer, view } = setup(qRequest([question(1), question(2)]), undefined);
    view.rerender(<QuestionCard request={qRequest([question(1), question(2)])} position={{ index: 0, total: 1 }} variant="card" onAnswer={onAnswer} typedAnswer="직접" />);
    expect(screen.getByText("2/2")).toBeTruthy();
    key("1");
    expect(onAnswer).toHaveBeenCalledWith({ 질문1: "직접", 질문2: "A" });
  });

  it("같은 직접 답이 undefined를 거쳐 다시 와도 다음 질문의 답이 된다", () => {
    const req = qRequest([question(1), question(2)]);
    const onAnswer = vi.fn();
    const el = (typed?: string) => <QuestionCard request={req} position={{ index: 0, total: 1 }} variant="card" onAnswer={onAnswer} typedAnswer={typed} />;
    const view = render(el());
    view.rerender(el("네"));
    view.rerender(el(undefined));
    view.rerender(el("네"));
    expect(onAnswer).toHaveBeenCalledWith({ 질문1: "네", 질문2: "네" });
  });

  it("구분자는 터미널 joinLabels와 같다", () => {
    const q = question(1, true);
    const { onAnswer } = setup(qRequest([q]));
    key("2"); key("3"); fireEvent.click(screen.getByText("확인"));
    expect(onAnswer).toHaveBeenCalledWith({ 질문1: joinLabels(["B", "C"]) });
  });

  it("터미널의 답 해석과 같은 결과를 낸다", () => {
    const q = question(1, true);
    const { onAnswer } = setup(qRequest([q]));
    key("1"); key("3"); fireEvent.click(screen.getByText("확인"));
    expect(onAnswer).toHaveBeenCalledWith({ 질문1: parseQuestionAnswer("1,3", q) });
  });
});

const pRequest = (over: Partial<PermissionCardRequest> = {}): PermissionCardRequest => ({ toolName: "Bash", summary: "ls", ...over });

describe("QuestionCard 시트 모양 직접 입력칸", () => {
  const sheet = (request = qRequest([question(1), question(2)])) => {
    const onAnswer = vi.fn();
    render(<QuestionCard request={request} position={{ index: 0, total: 1 }} variant="sheet" onAnswer={onAnswer} />);
    return onAnswer;
  };
  it("시트 모양이면 카드 안 입력칸의 글이 지금 질문의 답이 된다", () => {
    const onAnswer = sheet();
    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "직접 1" } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "직접 2" } });
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
    expect(onAnswer).toHaveBeenCalledWith({ [question(1).question]: "직접 1", [question(2).question]: "직접 2" });
  });
  it("조합 중 Enter·빈 글은 답으로 보내지 않는다", () => {
    const onAnswer = sheet(qRequest([question(1)]));
    const input = screen.getByRole("textbox");
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.change(input, { target: { value: "한" } });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
    expect(onAnswer).not.toHaveBeenCalled();
  });
  it("카드 모양에는 입력칸이 없다", () => {
    render(<QuestionCard request={qRequest()} position={{ index: 0, total: 1 }} variant="card" onAnswer={vi.fn()} />);
    expect(screen.queryByRole("textbox")).toBeNull();
  });
});

describe("PermissionCard", () => {
  const setup = (request: PermissionCardRequest) => {
    const onDecide = vi.fn();
    render(<PermissionCard request={request} position={{ index: 0, total: 1 }} onDecide={onDecide} />);
    return onDecide;
  };

  it("1 허용, 2 항상 허용, 3 거절", () => {
    for (const [k, d] of [["1", "allow"], ["2", "always"], ["3", "deny"]] as const) {
      const onDecide = setup(pRequest({ alwaysAllow: { label: "프로젝트에 Bash(ls) 허용" } }));
      expect(screen.getByText("프로젝트에 Bash(ls) 허용")).toBeTruthy();
      key(k);
      expect(onDecide).toHaveBeenCalledWith(d);
      cleanup();
    }
  });

  it("Esc는 deny", () => {
    const onDecide = setup(pRequest());
    key("Escape");
    expect(onDecide).toHaveBeenCalledWith("deny");
  });

  it("alwaysAllow가 없으면 버튼 2개이고 2가 거절", () => {
    const onDecide = setup(pRequest());
    expect(screen.getAllByRole("button", { name: /허용|거절/ }).length).toBe(2);
    key("2");
    expect(onDecide).toHaveBeenCalledWith("deny");
  });

  it("askReason을 보이고, Bash 자세히는 명령 전문", () => {
    setup(pRequest({ askReason: "규칙이 확인을 요청했어요", input: { command: "echo 가나다\nrm x" } }));
    expect(screen.getByText("규칙이 확인을 요청했어요")).toBeTruthy();
    fireEvent.click(screen.getByText("자세히"));
    expect(screen.getByTestId("detail").textContent).toBe("echo 가나다\nrm x");
  });

  it("Edit 자세히는 diff", () => {
    setup(pRequest({ toolName: "Edit", summary: "a.ts", input: { file_path: "a.ts", old_string: "x", new_string: "y" } }));
    fireEvent.click(screen.getByText("자세히"));
    expect(document.querySelector(".diff-view")).not.toBeNull();
  });

  it("그 밖의 도구는 JSON", () => {
    setup(pRequest({ toolName: "WebFetch", input: { url: "u" } }));
    fireEvent.click(screen.getByText("자세히"));
    expect(screen.getByTestId("detail").textContent).toBe(JSON.stringify({ url: "u" }, null, 2));
  });
});

describe("PlanCard", () => {
  const lines = Array.from({ length: 10 }, (_, i) => `줄${i + 1}`).join("\n");
  it("8줄만 보이고 펼치면 전체, 키 2는 allowAcceptEdits", () => {
    const onDecide = vi.fn();
    render(<PlanCard request={pRequest({ plan: { text: lines } })} onDecide={onDecide} />);
    expect(screen.queryByText(/줄9/)).toBeNull();
    expect(screen.getByText(/줄8/)).toBeTruthy();
    fireEvent.click(screen.getByText("펼치기"));
    expect(screen.getByText(/줄10/)).toBeTruthy();
    key("2");
    expect(onDecide).toHaveBeenCalledWith("allowAcceptEdits");
  });
  it("펼친 뒤 다시 누르면 8줄로 접힌다", () => {
    render(<PlanCard request={pRequest({ plan: { text: lines } })} onDecide={vi.fn()} />);
    fireEvent.click(screen.getByText("펼치기"));
    fireEvent.click(screen.getByText("접기"));
    expect(screen.queryByText(/줄9/)).toBeNull();
  });
  it("1은 allow, 3은 deny", () => {
    const onDecide = vi.fn();
    render(<PlanCard request={pRequest({ plan: { text: "a" } })} onDecide={onDecide} />);
    key("1"); key("3");
    expect(onDecide.mock.calls).toEqual([["allow"], ["deny"]]);
  });
});

describe("reduceRequests", () => {
  const item = (id: number): PendingRequest => ({ id, kind: "permission", request: pRequest() });
  it("add는 뒤에 붙이고 remove는 순서를 지킨다", () => {
    let list: PendingRequest[] = [];
    for (const id of [1, 2, 3]) list = reduceRequests(list, { type: "add", item: item(id) });
    list = reduceRequests(list, { type: "remove", id: 2 });
    expect(list.map((i) => i.id)).toEqual([1, 3]);
  });
});
