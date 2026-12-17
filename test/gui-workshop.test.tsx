// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PersonaPanel } from "../src/gui/renderer/chat/PersonaPanel.js";
import { t } from "../src/gui/renderer/messages.js";
import { initialSideState, reduceSide, type AgentView } from "../src/gui/renderer/side/state.js";
import { Workshop } from "../src/gui/renderer/persona/Workshop.js";
import type { PersonaDisplay } from "../src/persona/display.js";

beforeEach(() => vi.useFakeTimers());
afterEach(() => { cleanup(); vi.useRealTimers(); });

function agent(id: string, over: Partial<AgentView> = {}): AgentView {
  return { agentId: id, description: `일 ${id}`, status: "running", startedAt: 0, tools: [], ...over };
}

const display: PersonaDisplay = {
  name: "yuri", displayName: "유리", summary: "요약", color: "hsl(10 55% 45%)", face: "(•‿•)",
};

describe("Workshop", () => {
  it("진행 중인 서브에이전트가 없으면 아무것도 그리지 않는다", () => {
    const { container } = render(<Workshop agents={[]} onOpenSide={vi.fn()} />);
    expect(container.innerHTML).toBe("");
  });

  it("캐릭터마다 button이고 label과 상태 문구가 aria-label에 든다", () => {
    render(<Workshop agents={[agent("a", { description: "파일 찾기" })]} onOpenSide={vi.fn()} />);
    const button = screen.getByRole("button", { name: `파일 찾기 ${t("workerWorking")}` });
    expect(button.querySelector(".sd-shape-0.sd-working")).not.toBeNull();
  });

  it("누르면 그 서브에이전트의 작업 탭을 요청한다", () => {
    const onOpenSide = vi.fn();
    render(<Workshop agents={[agent("a"), agent("b", { description: "둘째" })]} onOpenSide={onOpenSide} />);
    fireEvent.click(screen.getByRole("button", { name: `둘째 ${t("workerWorking")}` }));
    expect(onOpenSide).toHaveBeenCalledWith({ tab: "work", agentId: "b" });
  });

  it("끝나면 표정이 바뀌고 2초 뒤 사라지며 모두 사라지면 닫힌다", () => {
    const view = (agents: AgentView[]) => <Workshop agents={agents} onOpenSide={vi.fn()} />;
    const { container, rerender } = render(view([agent("a"), agent("b")]));
    rerender(view([agent("a", { status: "done" }), agent("b", { status: "failed" })]));
    expect(screen.getByRole("button", { name: `일 a ${t("workerDone")}` })).toBeTruthy();
    expect(screen.getByRole("button", { name: `일 b ${t("workerFailed")}` }).querySelector(".sd-failed")).not.toBeNull();
    act(() => { vi.advanceTimersByTime(1999); });
    expect(screen.getAllByRole("button")).toHaveLength(2);
    act(() => { vi.advanceTimersByTime(1); });
    expect(container.innerHTML).toBe("");
  });

  it("끝난 것만 사라지고 일하는 중인 것은 남는다", () => {
    const view = (agents: AgentView[]) => <Workshop agents={agents} onOpenSide={vi.fn()} />;
    const { rerender } = render(view([agent("a"), agent("b")]));
    rerender(view([agent("a", { status: "done" }), agent("b")]));
    act(() => { vi.advanceTimersByTime(2000); });
    expect(screen.getAllByRole("button")).toHaveLength(1);
    expect(screen.getByRole("button", { name: `일 b ${t("workerWorking")}` })).toBeTruthy();
  });

  it("턴이 끝나 리듀서가 done으로 바꾼 캐릭터도 2초 뒤 정리된다", () => {
    let state = initialSideState("/p");
    state = { ...state, agents: [agent("a")], turnOpen: true };
    const { container, rerender } = render(<Workshop agents={state.agents} onOpenSide={vi.fn()} />);
    state = reduceSide(state, { type: "event", at: 5, event: { type: "turn_result", costUsd: 0, totalUsd: 0, isError: false, model: "m", inputTokens: 0, outputTokens: 0 } as never });
    expect(state.agents[0]?.status).toBe("done");
    rerender(<Workshop agents={state.agents} onOpenSide={vi.fn()} />);
    expect(screen.getByRole("button")).toBeTruthy();
    act(() => { vi.advanceTimersByTime(2000); });
    expect(container.innerHTML).toBe("");
  });

  it("대화가 reset돼 agents가 비면 처음 본 순서도 비운다", () => {
    const view = (agents: AgentView[]) => <Workshop agents={agents} onOpenSide={vi.fn()} />;
    const { rerender } = render(view([agent("a"), agent("b")]));
    rerender(view([]));
    rerender(view([agent("c")]));
    expect(screen.getByRole("button").querySelector(".sd-shape-0")).not.toBeNull();
  });

  it("언마운트하면 타이머를 정리한다", () => {
    const { rerender, unmount } = render(<Workshop agents={[agent("a")]} onOpenSide={vi.fn()} />);
    rerender(<Workshop agents={[agent("a", { status: "done" })]} onOpenSide={vi.fn()} />);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("넘치면 끝에 개수를 보인다", () => {
    const many = Array.from({ length: 6 }, (_, i) => agent(`a${i}`));
    render(<Workshop agents={many} onOpenSide={vi.fn()} />);
    expect(screen.getByText(t("workshopCount", { count: 6 }))).toBeTruthy();
  });
});

describe("PersonaPanel의 작업장과 배지", () => {
  const props = { display, showThinking: true, width: 300, onResize: vi.fn(), onToggle: vi.fn() };

  it("펼친 패널에는 작업장이 보이고 배지는 없다", () => {
    render(<PersonaPanel {...props} collapsed={false} agents={[agent("a")]} onOpenSide={vi.fn()} />);
    expect(screen.getByTestId("workshop")).toBeTruthy();
    expect(screen.queryByTestId("worker-badge")).toBeNull();
  });

  it("접힌 초상화에는 작업장 대신 진행 중 수 배지가 보이고 누르면 작업 탭을 연다", () => {
    const onOpenSide = vi.fn();
    render(<PersonaPanel {...props} collapsed agents={[agent("a"), agent("b"), agent("c", { status: "done" })]} onOpenSide={onOpenSide} />);
    expect(screen.queryByTestId("workshop")).toBeNull();
    const badge = screen.getByTestId("worker-badge");
    expect(badge.textContent).toBe(t("workerBadge", { count: 2 }));
    fireEvent.click(badge);
    expect(onOpenSide).toHaveBeenCalledWith({ tab: "work" });
  });

  it("진행 중이 없으면 배지가 없다", () => {
    render(<PersonaPanel {...props} collapsed agents={[agent("a", { status: "done" })]} onOpenSide={vi.fn()} />);
    expect(screen.queryByTestId("worker-badge")).toBeNull();
  });
});
