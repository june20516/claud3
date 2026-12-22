// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { t } from "../src/gui/renderer/messages.js";
import { OpenSideContext, type SideOpenRequest } from "../src/gui/renderer/side/layout.js";
import { initialSideState, type EditRecord, type SidePanelState } from "../src/gui/renderer/side/state.js";
import { SummaryTab } from "../src/gui/renderer/side/SummaryTab.js";
import { defaultPanels, type CostBrief, type PanelsState } from "../src/gui/shared/ipc.js";

afterEach(cleanup);

function edit(id: string, path: string, at: number): EditRecord {
  return { toolUseId: id, path, at, tool: "Edit", input: { file_path: path, old_string: "a", new_string: "b\nc" }, status: "ok" };
}

function setup(options: { state?: SidePanelState; panels?: PanelsState; cost?: CostBrief } = {}) {
  const onPanels = vi.fn<(next: PanelsState, save: boolean) => void>();
  const openSide = vi.fn<(request: SideOpenRequest) => void>();
  const panels = options.panels ?? defaultPanels();
  render(
    <OpenSideContext.Provider value={openSide}>
      <SummaryTab state={options.state ?? initialSideState("/p")} panels={panels} onPanels={onPanels}
        {...(options.cost === undefined ? {} : { cost: options.cost })} />
    </OpenSideContext.Provider>,
  );
  return { onPanels, openSide, panels };
}

const block = (id: string): HTMLElement => screen.getByTestId(`summary-block-${id}`);
const titleButton = (id: string): HTMLElement => within(block(id)).getByTestId(`summary-title-${id}`);
const ids = (): string[] => screen.getAllByTestId(/^summary-block-/).map((el) => el.dataset.blockId ?? "");

describe("요약 탭", () => {
  it("저장된 순서대로 블록을 그린다", () => {
    const panels = defaultPanels();
    panels.summaryBlocks = [...panels.summaryBlocks].reverse();
    setup({ panels });
    expect(ids()).toEqual(["plan", "files", "generated", "cost", "work", "diff"]);
  });

  it("내용이 없는 블록은 '아직 없어요'를 보이고 낮게 그린다", () => {
    setup();
    for (const id of ["diff", "work", "cost", "generated", "files", "plan"]) {
      expect(within(block(id)).getByText(t("sideEmpty"))).toBeTruthy();
      expect(block(id).dataset.empty).toBe("true");
    }
  });

  it("제목 줄을 누르면 접고 펼친 상태를 저장한다", () => {
    const { onPanels, panels } = setup();
    fireEvent.click(titleButton("diff"));
    expect(onPanels).toHaveBeenCalledTimes(1);
    const [next, save] = onPanels.mock.calls[0] ?? [];
    expect(save).toBe(true);
    expect(next?.summaryBlocks.find((b) => b.id === "diff")?.collapsed).toBe(true);
    expect(next?.summaryBlocks.map((b) => b.id)).toEqual(panels.summaryBlocks.map((b) => b.id));
  });

  it("접힌 블록은 내용을 숨긴다", () => {
    const panels = defaultPanels();
    panels.summaryBlocks = panels.summaryBlocks.map((b) => (b.id === "diff" ? { ...b, collapsed: true } : b));
    const state: SidePanelState = { ...initialSideState("/p"), edits: [edit("e1", "/p/a.ts", 1)] };
    setup({ panels, state });
    expect(titleButton("diff").getAttribute("aria-expanded")).toBe("false");
    expect(within(block("diff")).queryByText("a.ts")).toBeNull();
  });

  it("⌥↓로 블록을 한 칸 아래로 옮기고 저장하며 포커스가 제목에 남는다", () => {
    const { onPanels } = setup();
    titleButton("diff").focus();
    fireEvent.keyDown(titleButton("diff"), { key: "ArrowDown", altKey: true });
    const [next, save] = onPanels.mock.calls[0] ?? [];
    expect(save).toBe(true);
    expect(next?.summaryBlocks.map((b) => b.id)).toEqual(["work", "diff", "cost", "generated", "files", "plan"]);
  });

  it("⌥↑는 맨 위 블록에서는 아무것도 하지 않는다", () => {
    const { onPanels } = setup();
    fireEvent.keyDown(titleButton("diff"), { key: "ArrowUp", altKey: true });
    expect(onPanels).not.toHaveBeenCalled();
  });

  it("옮긴 뒤 포커스가 그 블록 제목에 남는다", () => {
    const panels = defaultPanels();
    const onPanels = vi.fn();
    const view = render(<SummaryTab state={initialSideState("/p")} panels={panels} onPanels={onPanels} />);
    const button = within(view.container).getByTestId("summary-title-diff");
    button.focus();
    fireEvent.keyDown(button, { key: "ArrowDown", altKey: true });
    const next = onPanels.mock.calls[0]?.[0] as PanelsState;
    view.rerender(<SummaryTab state={initialSideState("/p")} panels={next} onPanels={onPanels} />);
    expect(document.activeElement).toBe(within(view.container).getByTestId("summary-title-diff"));
  });

  it("제목 줄을 끌어 다른 블록 위에 놓으면 순서를 바꿔 저장한다", () => {
    const { onPanels } = setup();
    const data = { setData: vi.fn(), effectAllowed: "" };
    fireEvent.dragStart(within(block("plan")).getByTestId("summary-head"), { dataTransfer: data });
    fireEvent.dragOver(block("diff"), { dataTransfer: data });
    fireEvent.drop(block("diff"), { dataTransfer: data });
    const [next, save] = onPanels.mock.calls[0] ?? [];
    expect(save).toBe(true);
    expect(next?.summaryBlocks.map((b) => b.id)).toEqual(["plan", "diff", "work", "cost", "generated", "files"]);
  });

  it("끌지 않고 놓으면 아무것도 바꾸지 않는다", () => {
    const { onPanels } = setup();
    fireEvent.drop(block("diff"));
    expect(onPanels).not.toHaveBeenCalled();
  });

  it("'크게 보기'는 그 탭을 연다", () => {
    const { openSide } = setup();
    fireEvent.click(within(block("generated")).getByRole("button", { name: t("summaryOpenFull") }));
    expect(openSide).toHaveBeenCalledWith({ tab: "generated" });
    fireEvent.click(within(block("cost")).getByRole("button", { name: t("summaryOpenFull") }));
    expect(openSide).toHaveBeenLastCalledWith({ tab: "cost" });
  });

  it("diff 블록은 바뀐 파일 수와 최근 3개의 +/− 줄 수를 보인다", () => {
    const state: SidePanelState = {
      ...initialSideState("/p"),
      edits: [edit("e1", "/p/a.ts", 1), edit("e2", "/p/b.ts", 2), edit("e3", "/p/c.ts", 3), edit("e4", "/p/d.ts", 4)],
    };
    setup({ state });
    const diff = block("diff");
    expect(within(diff).getByText(t("summaryDiffCount", { count: 4 }))).toBeTruthy();
    expect(within(diff).getAllByTestId("summary-row")).toHaveLength(3);
    expect(within(diff).getByText("d.ts")).toBeTruthy();
    expect(within(diff).queryByText("a.ts")).toBeNull();
    expect(within(diff).getAllByText(t("diffAdded", { added: 2, removed: 1 }))).toHaveLength(3);
  });

  it("작업 블록은 진행 중인 할 일과 일하는 서브에이전트를 보인다", () => {
    const state: SidePanelState = {
      ...initialSideState("/p"),
      todos: [
        { text: "끝난 일", status: "done" },
        { text: "지금 하는 일", status: "in_progress" },
        { text: "나중 일", status: "pending" },
      ],
      agents: [
        { agentId: "a1", description: "조사하는 중", status: "running", startedAt: 0, tools: [] },
        { agentId: "a2", description: "끝난 조사", status: "done", startedAt: 0, tools: [] },
      ],
    };
    setup({ state });
    const work = block("work");
    expect(within(work).getByText(t("workTodoSummary", { total: 3, done: 1 }))).toBeTruthy();
    expect(within(work).getByText("지금 하는 일")).toBeTruthy();
    expect(within(work).queryByText("나중 일")).toBeNull();
    expect(within(work).getByText("조사하는 중")).toBeTruthy();
    expect(within(work).queryByText("끝난 조사")).toBeNull();
  });

  it("비용 블록은 두 줄을 보이고 없으면 '아직 없어요'", () => {
    setup({ cost: { sessionUsd: 1.234, today: { usd: 5.6 }, remaining: { usd: 10, confirmed: false } } });
    const cost = block("cost");
    expect(within(cost).getByText(t("summaryCostSession", { amount: "≈ $1.23" }))).toBeTruthy();
    expect(within(cost).getByText(t("summaryCostToday", { amount: "≈ $5.60" }))).toBeTruthy();
    expect(cost.textContent).toContain("이 세션 ≈ $1.23");
    expect(cost.textContent).not.toContain("≈ ≈");
    expect(cost.dataset.empty).toBe("false");
  });

  it("생성물은 개수와 최근 3개, 파일은 본 파일 수, 계획은 첫 3줄", () => {
    const state: SidePanelState = {
      ...initialSideState("/p"),
      generated: [1, 2, 3, 4].map((n) => ({ path: `/p/g${n}.md`, at: n })),
      read: ["/p/x.ts", "/p/y.ts"],
      edits: [edit("e1", "/p/x.ts", 1)],
      plan: "1줄\n2줄\n3줄\n4줄",
    };
    setup({ state });
    const gen = block("generated");
    expect(within(gen).getByText(t("summaryGeneratedCount", { count: 4 }))).toBeTruthy();
    expect(within(gen).getAllByTestId("summary-row")).toHaveLength(3);
    expect(within(gen).getByText("g4.md")).toBeTruthy();
    expect(within(block("files")).getByText(t("summaryFilesCount", { count: 2 }))).toBeTruthy();
    const plan = block("plan").textContent ?? "";
    expect(plan).toContain("3줄");
    expect(plan).not.toContain("4줄");
  });
});
