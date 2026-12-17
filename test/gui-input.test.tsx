// @vitest-environment jsdom
import { cleanup, createEvent, fireEvent, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { InputBox, type InputBoxProps } from "../src/gui/renderer/input/InputBox.js";
import { historyNavigator } from "../src/gui/renderer/input/history.js";
import { isImagePath, SLASH_COMMANDS, slashSuggestions } from "../src/gui/renderer/input/slash.js";

afterEach(cleanup);

const setup = (over: Partial<InputBoxProps> = {}) => {
  const props: InputBoxProps = {
    busy: false, locked: false, onSubmit: vi.fn(), onEditQueued: vi.fn(), onInterrupt: vi.fn(),
    history: [], commands: SLASH_COMMANDS, pathForFile: (f) => `/x/${f.name}`, ...over,
  };
  render(<InputBox {...props} />);
  return { props, box: screen.getByRole("textbox") as HTMLTextAreaElement };
};

describe("순수 도우미", () => {
  it("기록 이동: 위로 갈수록 오래된 것, 아래 끝에서 쓰던 글로 돌아온다", () => {
    const nav = historyNavigator(["b", "a"]);
    expect(nav.down("쓰는 중")).toBeUndefined();
    expect(nav.up("쓰는 중")).toBe("b");
    expect(nav.up("b")).toBe("a");
    expect(nav.up("a")).toBeUndefined();
    expect(nav.down("a")).toBe("b");
    expect(nav.down("b")).toBe("쓰는 중");
    nav.reset();
    expect(nav.up("x")).toBe("b");
  });
  it("슬래시 제안과 이미지 경로 판별", () => {
    expect(slashSuggestions("/re", SLASH_COMMANDS).map((c) => c.name).sort()).toEqual(["relationship", "resume"]);
    expect(slashSuggestions("hello", SLASH_COMMANDS)).toEqual([]);
    expect(slashSuggestions("/resume x", SLASH_COMMANDS)).toEqual([]);
    expect(isImagePath("/a/B.PNG")).toBe(true);
    expect(isImagePath("/a/b.txt")).toBe(false);
  });
});

describe("InputBox", () => {
  it("IME 조합 중 Enter는 보내지 않는다", async () => {
    const { props, box } = setup();
    await userEvent.type(box, "안녕");
    fireEvent.compositionStart(box);
    fireEvent.keyDown(box, { key: "Enter", isComposing: true });
    expect(props.onSubmit).not.toHaveBeenCalled();
    fireEvent.compositionEnd(box);
    fireEvent.keyDown(box, { key: "Enter", keyCode: 229 });
    expect(props.onSubmit).not.toHaveBeenCalled();
    await new Promise((resolve) => setTimeout(resolve, 0));
    fireEvent.keyDown(box, { key: "Enter", keyCode: 13 });
    expect(props.onSubmit).toHaveBeenCalledTimes(1);
    expect(props.onSubmit).toHaveBeenCalledWith("안녕", []);
  });
  it("Shift+Enter는 줄바꿈, 빈 글은 보내지 않는다", async () => {
    const { props, box } = setup();
    await userEvent.type(box, "{Enter}");
    expect(props.onSubmit).not.toHaveBeenCalled();
    await userEvent.type(box, "a{Shift>}{Enter}{/Shift}b");
    expect(box.value).toBe("a\nb");
    expect(props.onSubmit).not.toHaveBeenCalled();
    await userEvent.type(box, "{Enter}");
    expect(props.onSubmit).toHaveBeenCalledWith("a\nb", []);
    expect(box.value).toBe("");
  });
  it("↑↓는 첫 줄·마지막 줄에서만 기록을 넘긴다", async () => {
    const { box } = setup({ history: ["new", "old"] });
    await userEvent.click(box);
    await userEvent.keyboard("{ArrowUp}");
    expect(box.value).toBe("new");
    await userEvent.keyboard("{ArrowUp}");
    expect(box.value).toBe("old");
    box.setSelectionRange(box.value.length, box.value.length);
    await userEvent.keyboard("{ArrowDown}");
    expect(box.value).toBe("new");
  });
  it("여러 줄 중간에서 ↑는 기록을 바꾸지 않는다", async () => {
    const { box } = setup({ history: ["old"] });
    await userEvent.type(box, "a{Shift>}{Enter}{/Shift}b");
    await userEvent.keyboard("{ArrowUp}");
    expect(box.value).toBe("a\nb");
  });
  it("/re 제안을 Tab과 Enter로 고르면 '/resume '이 된다", async () => {
    const { props, box } = setup();
    await userEvent.type(box, "/re");
    expect(screen.getByText("relationship")).toBeTruthy();
    const names = screen.getAllByRole("option").map((o) => o.getAttribute("data-name"));
    const idx = names.indexOf("resume");
    for (let i = 0; i < idx; i++) await userEvent.keyboard("{ArrowDown}");
    await userEvent.keyboard("{Tab}");
    expect(box.value).toBe("/resume ");
    await userEvent.clear(box);
    await userEvent.type(box, "/re");
    for (let i = 0; i < idx; i++) await userEvent.keyboard("{ArrowDown}");
    await userEvent.keyboard("{Enter}");
    expect(box.value).toBe("/resume ");
    expect(props.onSubmit).not.toHaveBeenCalled();
  });
  it("busy면 보내도 onSubmit이 불리고 대기 칩과 ■가 보이며 Esc는 중단", async () => {
    const { props, box } = setup({ busy: true, queued: "다음 할 일" });
    expect(screen.getByText("다음 할 일")).toBeTruthy();
    expect(screen.getByText("대기 중")).toBeTruthy();
    expect(screen.queryByLabelText("보내기")).toBeNull();
    expect(screen.getByLabelText("중단")).toBeTruthy();
    await userEvent.type(box, "또{Enter}");
    expect(props.onSubmit).toHaveBeenCalledWith("또", []);
    await userEvent.click(screen.getByLabelText("대기 취소"));
    expect(props.onEditQueued).toHaveBeenCalledWith(undefined);
    await userEvent.type(box, "{Escape}");
    expect(props.onInterrupt).toHaveBeenCalled();
  });
  it("파일을 끌어 놓으면 칩이 생기고 이미지는 보내지 않는다", async () => {
    const { props, box } = setup();
    const area = box.parentElement as HTMLElement;
    const ev = createEvent.drop(area);
    Object.defineProperty(ev, "dataTransfer", {
      value: { files: [new File(["x"], "a.png"), new File(["x"], "b.txt")] },
    });
    fireEvent(area, ev);
    expect(screen.getByText("b.txt")).toBeTruthy();
    expect(screen.getByText("이미지 첨부는 아직 지원하지 않아요")).toBeTruthy();
    await userEvent.type(box, "봐줘{Enter}");
    expect(props.onSubmit).toHaveBeenCalledWith("봐줘", ["/x/b.txt"]);
  });
  it("locked면 파일을 놓아도 칩이 생기지 않는다", () => {
    const { box } = setup({ locked: true });
    const area = box.parentElement as HTMLElement;
    const ev = createEvent.drop(area);
    Object.defineProperty(ev, "dataTransfer", { value: { files: [new File(["x"], "b.txt")] } });
    fireEvent(area, ev);
    expect(screen.queryByText("b.txt")).toBeNull();
  });
  it("글 없이 첨부만 있으면 이유 문구를 보인다", () => {
    const { box } = setup();
    const area = box.parentElement as HTMLElement;
    expect(screen.queryByText("메시지를 함께 써 주세요")).toBeNull();
    const ev = createEvent.drop(area);
    Object.defineProperty(ev, "dataTransfer", { value: { files: [new File(["x"], "b.txt")] } });
    fireEvent(area, ev);
    expect(screen.getByText("메시지를 함께 써 주세요")).toBeTruthy();
  });
  it("hint 문구와 locked", () => {
    const { box } = setup({ hint: "question", locked: true });
    expect(screen.getByText("질문에 대한 답으로 보내집니다")).toBeTruthy();
    expect(box.disabled).toBe(true);
    cleanup();
    setup({ hint: "permission" });
    expect(screen.getByText("거절하고 지시로 보내집니다")).toBeTruthy();
    cleanup();
    setup({ hint: "plan" });
    expect(screen.getByText("거절하고 계획 수정 요청으로 보내집니다")).toBeTruthy();
  });
});
