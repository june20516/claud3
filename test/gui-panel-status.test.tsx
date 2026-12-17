// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PersonaPanel } from "../src/gui/renderer/chat/PersonaPanel.js";
import { StatusBar, formatApproxUsd, nextCycleMode } from "../src/gui/renderer/chat/StatusBar.js";
import type { WindowState } from "../src/gui/shared/ipc.js";
import type { PersonaDisplay } from "../src/persona/display.js";

afterEach(cleanup);

const display: PersonaDisplay = {
  name: "yuri", displayName: "유리", summary: "요약", color: "hsl(10 55% 45%)",
  face: "(•‿•)", latestAction: "(고개를 끄덕인다)",
};

const panel = (over: Partial<Parameters<typeof PersonaPanel>[0]> = {}) => {
  const props = { display, collapsed: false, width: 300, showThinking: true, onResize: vi.fn(), onToggle: vi.fn(), ...over };
  return { props, ...render(<PersonaPanel {...props} />) };
};

describe("PersonaPanel", () => {
  it("수치·막대 없이 얼굴·이름·최근 행동만 보인다", () => {
    const { container } = panel();
    expect(screen.getByText("(•‿•)")).toBeTruthy();
    expect(screen.getByText("(고개를 끄덕인다)")).toBeTruthy();
    expect((container.textContent ?? "").replace("유리", "")).not.toMatch(/\d+/);
  });

  it("음량 표시는 비활성이고 title이 있다", () => {
    panel();
    const volume = screen.getByTitle("음성은 준비 중이에요");
    expect(volume.getAttribute("aria-disabled")).toBe("true");
  });

  it("혼잣말 말풍선은 showThinking일 때만 보인다", () => {
    panel({ monologueLine: "음…" });
    expect(screen.getByText("음…")).toBeTruthy();
    cleanup();
    panel({ monologueLine: "음…", showThinking: false });
    expect(screen.queryByText("음…")).toBeNull();
    cleanup();
    panel({ showThinking: true });
    expect(screen.queryByTestId("monologue-bubble")).toBeNull();
  });

  it("접히면 작은 초상화만 보이고 두 번 누르면 펼친다", () => {
    const { props } = panel({ collapsed: true });
    expect(screen.queryByText("(고개를 끄덕인다)")).toBeNull();
    const portrait = screen.getByTestId("persona-portrait");
    expect(portrait.textContent).toContain("유");
    // 테두리 인격 색은 변수로 넘기고 CSS가 팔레트와 섞는다
    expect(portrait.style.getPropertyValue("--persona-color")).toBe("hsl(10 55% 45%)");
    expect(portrait.style.borderColor).toBe("");
    fireEvent.doubleClick(portrait);
    expect(props.onToggle).toHaveBeenCalledTimes(1);
  });

  it("폭 끌기는 200~480으로 자른다", () => {
    const { props } = panel({ width: 300 });
    const handle = screen.getByTestId("panel-resize");
    expect(fireEvent.mouseDown(handle, { clientX: 300 })).toBe(false); // preventDefault 호출됨
    fireEvent.mouseMove(window, { clientX: 900 });
    expect(props.onResize).toHaveBeenLastCalledWith(480);
    fireEvent.mouseMove(window, { clientX: 0 });
    expect(props.onResize).toHaveBeenLastCalledWith(200);
    fireEvent.mouseUp(window);
  });
});

const state = (over: Partial<WindowState> = {}): WindowState => ({
  windowId: 1, cwd: "/a/b", cwdLabel: "~/b", branch: "main", persona: display,
  model: "claude-opus-5-5", mode: "default", 
  phase: "chat", migrating: false, busy: false, ...over,
});

describe("PersonaPanel 접힌 초상화 말풍선", () => {
  it("접혀 있어도 showThinking이고 monologueLine이 있으면 말풍선을 보인다", () => {
    render(<PersonaPanel display={display} collapsed width={300} showThinking monologueLine="음…" onResize={vi.fn()} onToggle={vi.fn()} />);
    expect(screen.getByTestId("monologue-bubble").textContent).toBe("음…");
    cleanup();
    render(<PersonaPanel display={display} collapsed width={300} showThinking={false} monologueLine="음…" onResize={vi.fn()} onToggle={vi.fn()} />);
    expect(screen.queryByTestId("monologue-bubble")).toBeNull();
  });
});

describe("StatusBar", () => {
  const setup = (over: Partial<WindowState> = {}) => {
    const onSetMode = vi.fn();
    const onSetModel = vi.fn();
    const listModels = vi.fn().mockResolvedValue([{ id: "m1", label: "모델1" }]);
    const view = render(<StatusBar state={state(over)} onOpenCost={vi.fn()} onSetMode={onSetMode} onSetModel={onSetModel} listModels={listModels} />);
    return { onSetMode, onSetModel, listModels, view };
  };

  it("nextCycleMode는 순환하고 bypass면 default", () => {
    expect(nextCycleMode("default")).toBe("acceptEdits");
    expect(nextCycleMode("acceptEdits")).toBe("plan");
    expect(nextCycleMode("plan")).toBe("auto");
    expect(nextCycleMode("auto")).toBe("default");
    expect(nextCycleMode("bypass")).toBe("default");
  });

  it("디렉터리·브랜치를 보인다", () => {
    setup();
    expect(screen.getByText("~/b")).toBeTruthy();
    expect(screen.getByText("main")).toBeTruthy();
  });

  it("formatApproxUsd는 ≈ $와 소수 둘째 자리", () => {
    expect(formatApproxUsd(0.4249)).toBe("≈ $0.42");
    expect(formatApproxUsd(3.1)).toBe("≈ $3.10");
    expect(formatApproxUsd(0)).toBe("≈ $0.00");
    expect(formatApproxUsd(-1)).toBe("≈ -$1.00");
    expect(formatApproxUsd(-0.004)).toBe("≈ $0.00");
  });

  it("비용 요약을 받기 전에는 ≈ $0.00 ▸", () => {
    setup();
    expect(screen.getByTestId("status-cost").textContent).toBe("≈ $0.00 ▸");
  });

  it("세션 금액과 오늘·잔액 툴팁을 보이고 누르면 비용 탭을 연다", () => {
    const onOpenCost = vi.fn();
    render(<StatusBar state={state()} cost={{ sessionUsd: 0.42, todayUsd: 3.1, remainingUsd: 81.2 }} onOpenCost={onOpenCost}
      onSetMode={vi.fn()} onSetModel={vi.fn()} listModels={vi.fn().mockResolvedValue([])} />);
    const button = screen.getByTestId("status-cost");
    expect(button.textContent).toBe("≈ $0.42 ▸");
    expect(button.getAttribute("title")).toBe("오늘 ≈ $3.10 · 잔액 ≈ $81.20");
    fireEvent.click(button);
    expect(onOpenCost).toHaveBeenCalledTimes(1);
  });

  it("모드 목록에 bypass가 없고 고르면 알린다", () => {
    const { onSetMode } = setup();
    fireEvent.click(screen.getByTestId("mode-button"));
    expect(screen.queryByText("bypass")).toBeNull();
    fireEvent.click(screen.getByText("plan"));
    expect(onSetMode).toHaveBeenCalledWith("plan");
  });

  it("bypass면 루트에 warning 클래스", () => {
    setup({ mode: "bypass" });
    expect(screen.getByTestId("status-bar").className).toContain("warning");
  });

  it("모델을 눌러 목록에서 고른다", async () => {
    const { onSetModel, listModels } = setup();
    fireEvent.click(screen.getByTestId("model-button"));
    fireEvent.click(await screen.findByText("모델1"));
    expect(listModels).toHaveBeenCalled();
    expect(onSetModel).toHaveBeenCalledWith("m1");
  });

  it("메뉴를 닫을 때는 listModels를 부르지 않는다", async () => {
    const { listModels } = setup();
    fireEvent.click(screen.getByTestId("model-button"));
    await screen.findByText("모델1");
    fireEvent.click(screen.getByTestId("model-button"));
    expect(listModels).toHaveBeenCalledTimes(1);
  });

  it("늦게 온 옛 응답이 새 결과를 덮지 않는다", async () => {
    const resolvers: Array<(models: { id: string; label: string }[]) => void> = [];
    const listModels = vi.fn(() => new Promise<{ id: string; label: string }[]>((resolve) => { resolvers.push(resolve); }));
    render(<StatusBar state={state()} onOpenCost={vi.fn()} onSetMode={vi.fn()} onSetModel={vi.fn()} listModels={listModels} />);
    const button = screen.getByTestId("model-button");
    fireEvent.click(button); // 열기 (요청 1)
    fireEvent.click(button); // 닫기
    fireEvent.click(button); // 다시 열기 (요청 2)
    expect(resolvers.length).toBe(2);
    await act(async () => { resolvers[1]([{ id: "new", label: "새모델" }]); });
    await act(async () => { resolvers[0]([{ id: "old", label: "옛모델" }]); });
    expect(screen.getByText("새모델")).toBeTruthy();
    expect(screen.queryByText("옛모델")).toBeNull();
  });

  it("목록을 불러오지 못하면 실패 문구, 비면 빈 목록 문구", async () => {
    const failing = vi.fn().mockRejectedValue(new Error("x"));
    render(<StatusBar state={state()} onOpenCost={vi.fn()} onSetMode={vi.fn()} onSetModel={vi.fn()} listModels={failing} />);
    fireEvent.click(screen.getByTestId("model-button"));
    expect(await screen.findByText("모델 목록을 불러오지 못했어요")).toBeTruthy();
    cleanup();
    const empty = vi.fn().mockResolvedValue([]);
    render(<StatusBar state={state()} onOpenCost={vi.fn()} onSetMode={vi.fn()} onSetModel={vi.fn()} listModels={empty} />);
    fireEvent.click(screen.getByTestId("model-button"));
    expect(await screen.findByText("고를 수 있는 모델이 없어요")).toBeTruthy();
  });

  it("Esc와 바깥 클릭으로 메뉴가 닫히고 role이 붙는다", async () => {
    setup();
    fireEvent.click(screen.getByTestId("mode-button"));
    expect(screen.getByRole("menu")).toBeTruthy();
    expect(screen.getAllByRole("menuitem").length).toBe(4);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.click(screen.getByTestId("mode-button"));
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole("menu")).toBeNull();
  });
});
