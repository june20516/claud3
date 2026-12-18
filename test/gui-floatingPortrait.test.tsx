// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CLICK_DELAY_MS, FloatingPortrait, type FloatingPortraitProps } from "../src/gui/renderer/persona/FloatingPortrait.js";
import { SNAP_INSET, SNAP_MS, toRatio, type Area } from "../src/gui/renderer/persona/portraitSnap.js";
import { t } from "../src/gui/renderer/messages.js";
import type { AgentView } from "../src/gui/renderer/side/state.js";
import type { PersonaDisplay } from "../src/persona/display.js";

const display: PersonaDisplay = {
  name: "yuri", displayName: "유리", summary: "요약", color: "hsl(10 55% 45%)",
  face: "(•‿•)", latestAction: "(고개를 끄덕인다)",
};
const area: Area = { width: 800, height: 600, inputTop: 480 };
const size = { width: 100, height: 40 };

// jsdom은 배치를 하지 않으므로 초상화 크기를 정해 둔다
beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(size.width);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(size.height);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const setup = (over: Partial<FloatingPortraitProps> = {}) => {
  const props: FloatingPortraitProps = {
    display, showThinking: true, ratio: { x: 0, y: 0 }, area,
    onMove: vi.fn(), onExpand: vi.fn(), ...over,
  };
  const view = render(<FloatingPortrait {...props} />);
  return { props, view, portrait: screen.getByTestId("persona-portrait") };
};

describe("FloatingPortrait 모양", () => {
  it("얼굴·첫 글자와 인격 색 변수를 보이고 저장된 비율 자리에 놓인다", () => {
    const { portrait } = setup({ ratio: { x: 1, y: 1 } });
    expect(portrait.textContent).toContain("유");
    expect(portrait.style.getPropertyValue("--persona-color")).toBe("hsl(10 55% 45%)");
    expect(portrait.style.left).toBe(`${area.width - size.width - SNAP_INSET}px`);
    // 아래 경계는 입력창 위
    expect(portrait.style.top).toBe(`${area.inputTop - size.height - SNAP_INSET}px`);
  });

  it("혼잣말 말풍선은 showThinking이고 줄이 있을 때만 보인다", () => {
    setup({ monologueLine: "음…" });
    expect(screen.getByTestId("monologue-bubble").textContent).toBe("음…");
    cleanup();
    setup({ monologueLine: "음…", showThinking: false });
    expect(screen.queryByTestId("monologue-bubble")).toBeNull();
  });

  it("진행 중인 서브에이전트 배지를 누르면 작업 탭만 열고 초상화 누르기로 세지 않는다", () => {
    vi.useFakeTimers();
    const onOpenSide = vi.fn();
    const agents = [{ status: "running" }, { status: "done" }] as AgentView[];
    const { props } = setup({ agents, onOpenSide, monologueLine: "음…" });
    const badge = screen.getByTestId("worker-badge");
    expect(badge.textContent).toBe(t("workerBadge", { count: 1 }));
    fireEvent.pointerDown(badge, { pointerId: 1, button: 0, clientX: 0, clientY: 0 });
    fireEvent.pointerUp(badge, { pointerId: 1, button: 0, clientX: 0, clientY: 0 });
    fireEvent.click(badge, { detail: 1 });
    fireEvent.doubleClick(badge);
    act(() => { vi.advanceTimersByTime(CLICK_DELAY_MS + 10); });
    expect(onOpenSide).toHaveBeenCalledWith({ tab: "work" });
    expect(screen.getByTestId("monologue-bubble")).toBeTruthy();
    expect(props.onExpand).not.toHaveBeenCalled();
  });
});

describe("FloatingPortrait 입력창 경계와 미끄러짐", () => {
  it("입력창 위가 올라오면(카드가 뜸) 놓인 초상화도 위로 밀려나고 미끄러지지 않는다", () => {
    const { props, view, portrait } = setup({ ratio: { x: 0, y: 1 } });
    expect(portrait.style.top).toBe(`${area.inputTop - size.height - SNAP_INSET}px`);
    view.rerender(<FloatingPortrait {...props} area={{ ...area, inputTop: 300 }} />);
    expect(portrait.style.top).toBe(`${300 - size.height - SNAP_INSET}px`);
    expect(portrait.style.transition).toBe("none");
    expect(props.onMove).not.toHaveBeenCalled();
  });

  it("놓은 직후에만 SNAP_MS 동안 미끄러지고 그 뒤에는 transition이 없다", () => {
    vi.useFakeTimers();
    const { portrait } = setup();
    expect(portrait.style.transition).toBe("none");
    fireEvent.pointerDown(portrait, { pointerId: 1, button: 0, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(portrait, { pointerId: 1, clientX: 200, clientY: 100 });
    expect(portrait.style.transition).toBe("none");
    fireEvent.pointerUp(portrait, { pointerId: 1, clientX: 200, clientY: 100 });
    expect(portrait.style.transition).toContain(`${SNAP_MS}ms`);
    act(() => { vi.advanceTimersByTime(SNAP_MS); });
    expect(portrait.style.transition).toBe("none");
  });

  it("pointer capture를 잃으면 끌기를 끝내고 놓은 자리로 저장한다", () => {
    const { props, portrait } = setup();
    fireEvent.pointerDown(portrait, { pointerId: 1, button: 0, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(portrait, { pointerId: 1, clientX: 200, clientY: 100, altKey: true });
    fireEvent.lostPointerCapture(portrait, { pointerId: 1 });
    expect(portrait.getAttribute("data-dragging")).toBeNull();
    expect(props.onMove).toHaveBeenLastCalledWith(toRatio({ x: SNAP_INSET + 200, y: SNAP_INSET + 100 }, area, size));
  });
});

describe("FloatingPortrait 누르기", () => {
  it("한 번 누르면 잠시 뒤 말풍선을 숨기고 다시 누르면 보인다", () => {
    vi.useFakeTimers();
    const { portrait } = setup({ monologueLine: "음…" });
    fireEvent.click(portrait, { detail: 1 });
    expect(screen.getByTestId("monologue-bubble")).toBeTruthy();
    act(() => { vi.advanceTimersByTime(CLICK_DELAY_MS); });
    expect(screen.queryByTestId("monologue-bubble")).toBeNull();
    fireEvent.click(portrait, { detail: 1 });
    act(() => { vi.advanceTimersByTime(CLICK_DELAY_MS); });
    expect(screen.getByTestId("monologue-bubble")).toBeTruthy();
  });

  it("두 번 누르면 패널을 펴고 말풍선은 그대로 둔다", () => {
    vi.useFakeTimers();
    const { props, portrait } = setup({ monologueLine: "음…" });
    fireEvent.click(portrait, { detail: 1 });
    fireEvent.click(portrait, { detail: 2 });
    fireEvent.doubleClick(portrait, { detail: 2 });
    act(() => { vi.advanceTimersByTime(CLICK_DELAY_MS + 10); });
    expect(props.onExpand).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("monologue-bubble")).toBeTruthy();
  });
});

describe("FloatingPortrait 키보드", () => {
  it("화살표는 16px 옮기고 비율로 저장한다", () => {
    const { props, portrait } = setup();
    fireEvent.keyDown(portrait, { key: "ArrowRight" });
    expect(props.onMove).toHaveBeenLastCalledWith(toRatio({ x: SNAP_INSET + 16, y: SNAP_INSET }, area, size));
    expect(portrait.style.left).toBe(`${SNAP_INSET + 16}px`);
    fireEvent.keyDown(portrait, { key: "ArrowDown" });
    expect(props.onMove).toHaveBeenLastCalledWith(toRatio({ x: SNAP_INSET + 16, y: SNAP_INSET + 16 }, area, size));
    // 영역 밖으로는 가지 않는다
    fireEvent.keyDown(portrait, { key: "ArrowUp" });
    fireEvent.keyDown(portrait, { key: "ArrowUp" });
    expect(props.onMove).toHaveBeenLastCalledWith(toRatio({ x: SNAP_INSET + 16, y: SNAP_INSET }, area, size));
  });

  it("⇧+화살표는 그 방향의 다음 붙는 자리로, 없으면 그대로", () => {
    const { props, portrait } = setup();
    fireEvent.keyDown(portrait, { key: "ArrowRight", shiftKey: true });
    expect(props.onMove).toHaveBeenLastCalledWith({ x: 0.5, y: 0 });
    fireEvent.keyDown(portrait, { key: "ArrowRight", shiftKey: true });
    expect(props.onMove).toHaveBeenLastCalledWith({ x: 1, y: 0 });
    fireEvent.keyDown(portrait, { key: "ArrowUp", shiftKey: true });
    expect(props.onMove).toHaveBeenCalledTimes(2);
  });

  it("Enter·Space는 패널을 편다", () => {
    const { props, portrait } = setup();
    fireEvent.keyDown(portrait, { key: "Enter" });
    fireEvent.keyDown(portrait, { key: " " });
    expect(props.onExpand).toHaveBeenCalledTimes(2);
  });

  it("⇧↓를 반복해도 입력창에 겹치지 않는다", () => {
    const { portrait } = setup();
    for (let i = 0; i < 6; i += 1) fireEvent.keyDown(portrait, { key: "ArrowDown", shiftKey: true });
    expect(Number.parseFloat(portrait.style.top) + size.height).toBeLessThanOrEqual(area.inputTop);
  });
});

describe("FloatingPortrait 끌기", () => {
  it("붙는 자리 가까이 끄는 동안 헤어라인을 보이고 놓으면 그 자리로 저장한다", () => {
    vi.useFakeTimers();
    const { props, portrait } = setup({ ratio: { x: 0.5, y: 0.5 }, monologueLine: "음…" });
    const start = { x: Number.parseFloat(portrait.style.left), y: Number.parseFloat(portrait.style.top) };
    fireEvent.pointerDown(portrait, { pointerId: 1, button: 0, clientX: 400, clientY: 300 });
    // 오른쪽 아래 귀퉁이 18px 앞까지 끈다
    const corner = { x: area.width - size.width - SNAP_INSET, y: area.inputTop - size.height - SNAP_INSET };
    fireEvent.pointerMove(portrait, { pointerId: 1, clientX: 400 + corner.x - start.x - 18, clientY: 300 + corner.y - start.y });
    expect(portrait.getAttribute("data-dragging")).toBe("true");
    const hint = screen.getByTestId("snap-hint");
    expect(hint.style.left).toBe(`${corner.x}px`);
    expect(hint.style.top).toBe(`${corner.y}px`);
    fireEvent.pointerUp(portrait, { pointerId: 1, clientX: 0, clientY: 0 });
    expect(screen.queryByTestId("snap-hint")).toBeNull();
    expect(props.onMove).toHaveBeenLastCalledWith({ x: 1, y: 1 });
    expect(portrait.style.left).toBe(`${corner.x}px`);
    // 끈 뒤의 click은 누르기로 세지 않는다
    fireEvent.click(portrait, { detail: 1 });
    act(() => { vi.advanceTimersByTime(CLICK_DELAY_MS + 10); });
    expect(screen.getByTestId("monologue-bubble")).toBeTruthy();
  });

  it("끈 뒤 click이 오지 않았어도(창 밖에서 놓음) 다음 누르기는 센다", () => {
    vi.useFakeTimers();
    const { portrait } = setup({ monologueLine: "음…" });
    fireEvent.pointerDown(portrait, { pointerId: 1, button: 0, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(portrait, { pointerId: 1, clientX: 200, clientY: 200 });
    fireEvent.pointerUp(portrait, { pointerId: 1, clientX: 200, clientY: 200 });
    fireEvent.pointerDown(portrait, { pointerId: 1, button: 0, clientX: 0, clientY: 0 });
    fireEvent.pointerUp(portrait, { pointerId: 1, clientX: 0, clientY: 0 });
    fireEvent.click(portrait, { detail: 1 });
    act(() => { vi.advanceTimersByTime(CLICK_DELAY_MS); });
    expect(screen.queryByTestId("monologue-bubble")).toBeNull();
  });

  it("⌥을 누른 채 끌면 붙지 않고 놓은 자리에 멈춘다", () => {
    const { props, portrait } = setup();
    fireEvent.pointerDown(portrait, { pointerId: 1, button: 0, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(portrait, { pointerId: 1, clientX: 10, clientY: 5, altKey: true });
    expect(screen.queryByTestId("snap-hint")).toBeNull();
    fireEvent.pointerUp(portrait, { pointerId: 1, clientX: 10, clientY: 5, altKey: true });
    expect(props.onMove).toHaveBeenLastCalledWith(toRatio({ x: SNAP_INSET + 10, y: SNAP_INSET + 5 }, area, size));
  });

  it("4px 이하로 움직이면 끌기가 아니고 저장하지 않는다", () => {
    const { props, portrait } = setup();
    fireEvent.pointerDown(portrait, { pointerId: 1, button: 0, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(portrait, { pointerId: 1, clientX: 3, clientY: 2 });
    expect(portrait.getAttribute("data-dragging")).toBeNull();
    fireEvent.pointerUp(portrait, { pointerId: 1, clientX: 3, clientY: 2 });
    expect(props.onMove).not.toHaveBeenCalled();
  });

  it("영역 밖으로 끌어도 안쪽에 멈춘다", () => {
    const { props, portrait } = setup();
    fireEvent.pointerDown(portrait, { pointerId: 1, button: 0, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(portrait, { pointerId: 1, clientX: -500, clientY: 5000, altKey: true });
    fireEvent.pointerUp(portrait, { pointerId: 1, clientX: -500, clientY: 5000, altKey: true });
    expect(props.onMove).toHaveBeenLastCalledWith({ x: 0, y: 1 });
  });
});
