// @vitest-environment jsdom
import { cleanup, createEvent, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { InputBox, type InputBoxProps } from "../src/gui/renderer/input/InputBox.js";
import { historyNavigator } from "../src/gui/renderer/input/history.js";
import { SLASH_COMMANDS, slashSuggestions } from "../src/gui/renderer/input/slash.js";
import { ATTACHMENT_MAX_SOURCE_BYTES, type AttachmentResult } from "../src/gui/shared/ipc.js";

afterEach(cleanup);

/** 이름(붙여넣기는 "clip")으로 id를 만드는 가짜 준비 */
const prepared = () => {
  let count = 0;
  return vi.fn(async (input: { name?: string; bytes: Uint8Array }): Promise<AttachmentResult> => {
    count += 1;
    return { ok: true, kind: "image", id: `id${count}`, name: input.name ?? "붙여넣은 그림", thumb: "data:image/png;base64,AA" };
  });
};

const setup = (over: Partial<InputBoxProps> = {}) => {
  const props: InputBoxProps = {
    busy: false, locked: false, onSubmit: vi.fn(), onEditQueued: vi.fn(), onInterrupt: vi.fn(),
    history: [], commands: SLASH_COMMANDS, pathForFile: (f) => `/x/${f.name}`,
    prepareAttachment: prepared(), convertToPng: vi.fn(async () => new Uint8Array([9])), ...over,
  };
  const view = render(<InputBox {...props} />);
  return { props, view, box: screen.getByRole("textbox") as HTMLTextAreaElement };
};

const png = (name = "a.png") => new File([new Uint8Array([1, 2])], name, { type: "image/png" });

function drop(box: HTMLTextAreaElement, files: File[]) {
  const area = box.parentElement as HTMLElement;
  const ev = createEvent.drop(area);
  Object.defineProperty(ev, "dataTransfer", { value: { files } });
  fireEvent(area, ev);
}

/** 기본 동작(글 붙여넣기)을 막았으면 false */
const paste = (box: HTMLTextAreaElement, files: File[], text = "") =>
  fireEvent.paste(box, { clipboardData: { files, getData: (type: string) => (type === "text/plain" ? text : "") } });

const thumbs = () => document.querySelectorAll(".input-chip img");
const enter = (box: HTMLTextAreaElement) => fireEvent.keyDown(box, { key: "Enter" });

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
  it("슬래시 제안", () => {
    expect(slashSuggestions("/re", SLASH_COMMANDS).map((c) => c.name).sort()).toEqual(["relationship", "resume"]);
    expect(slashSuggestions("hello", SLASH_COMMANDS)).toEqual([]);
    expect(slashSuggestions("/resume x", SLASH_COMMANDS)).toEqual([]);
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
    expect(props.onSubmit).toHaveBeenCalledWith("안녕", [], []);
  });
  it("Shift+Enter는 줄바꿈, 빈 글은 보내지 않는다", async () => {
    const { props, box } = setup();
    await userEvent.type(box, "{Enter}");
    expect(props.onSubmit).not.toHaveBeenCalled();
    await userEvent.type(box, "a{Shift>}{Enter}{/Shift}b");
    expect(box.value).toBe("a\nb");
    expect(props.onSubmit).not.toHaveBeenCalled();
    await userEvent.type(box, "{Enter}");
    expect(props.onSubmit).toHaveBeenCalledWith("a\nb", [], []);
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
    expect(props.onSubmit).toHaveBeenCalledWith("또", [], []);
    await userEvent.click(screen.getByLabelText("대기 취소"));
    expect(props.onEditQueued).toHaveBeenCalledWith(undefined);
    await userEvent.type(box, "{Escape}");
    expect(props.onInterrupt).toHaveBeenCalled();
  });
  it("끌어 놓은 그림은 준비해 id로, 그 밖의 파일은 경로로 보낸다", async () => {
    const { props, box } = setup();
    drop(box, [png("a.png"), new File(["x"], "b.txt")]);
    expect(screen.getByText("b.txt")).toBeTruthy();
    await waitFor(() => expect(thumbs().length).toBe(1));
    expect(screen.getByText("a.png")).toBeTruthy();
    expect(props.prepareAttachment).toHaveBeenCalledWith({ name: "a.png", bytes: new Uint8Array([1, 2]) });
    await userEvent.type(box, "봐줘{Enter}");
    expect(props.onSubmit).toHaveBeenCalledWith("봐줘", ["/x/b.txt"], ["id1"]);
    expect(document.querySelectorAll(".input-chip").length).toBe(0);
  });
  it("MIME이 비어 있어도 확장자로 그림을 알아보고, heic는 경로 칩이다", async () => {
    const { props, box } = setup();
    drop(box, [new File(["x"], "A.JPEG"), new File(["x"], "c.heic", { type: "image/heic" })]);
    await waitFor(() => expect(thumbs().length).toBe(1));
    expect(props.prepareAttachment).toHaveBeenCalledTimes(1);
    expect(props.convertToPng).not.toHaveBeenCalled();
  });
  it("붙여넣은 그림은 이름 없이 넘기고 '붙여넣은 그림'으로 보이며, 두 번 붙이면 칩이 둘이다", async () => {
    const { props, box } = setup();
    expect(paste(box, [png("image.png")])).toBe(false);
    paste(box, [png("image.png")]);
    await waitFor(() => expect(thumbs().length).toBe(2));
    expect(screen.getAllByText("붙여넣은 그림").length).toBe(2);
    expect(vi.mocked(props.prepareAttachment).mock.calls[0]?.[0]).not.toHaveProperty("name");
  });
  it("그림이 없는 붙여넣기는 그대로 둔다", () => {
    const { props, box } = setup();
    expect(paste(box, [])).toBe(true);
    expect(props.prepareAttachment).not.toHaveBeenCalled();
  });
  it("글과 그림이 함께 있는 붙여넣기는 글만 붙이고 그림은 붙이지 않는다", () => {
    const { props, box } = setup();
    expect(paste(box, [png()], "셀 1\t셀 2")).toBe(true);
    expect(props.prepareAttachment).not.toHaveBeenCalled();
    expect(document.querySelectorAll(".input-chip").length).toBe(0);
  });
  it("gif·webp는 png로 바꿔 넘기고, 변환에 실패하면 실패 칩이 된다", async () => {
    const convertToPng = vi.fn(async (file: Blob) => {
      if (file.type === "image/webp") throw new Error("decode");
      return new Uint8Array([9]);
    });
    const { props, box } = setup({ convertToPng });
    drop(box, [new File(["x"], "a.gif", { type: "image/gif" })]);
    await waitFor(() => expect(thumbs().length).toBe(1));
    expect(props.prepareAttachment).toHaveBeenCalledWith({ name: "a.gif", bytes: new Uint8Array([9]) });
    drop(box, [new File(["x"], "b.webp", { type: "image/webp" })]);
    await waitFor(() => expect(screen.getByText("읽을 수 없는 그림이에요")).toBeTruthy());
    expect(props.prepareAttachment).toHaveBeenCalledTimes(1);
  });
  it.each([
    ["big.png", "image/png"],
    ["big.jpg", "image/jpeg"],
    ["big.gif", "image/gif"],
  ])("20MB를 넘는 그림(%s)은 화면에서 먼저 실패 칩이 되고 main에 넘기지 않는다", async (name, type) => {
    const { props, box } = setup();
    const huge = new File(["x"], name, { type });
    Object.defineProperty(huge, "size", { value: ATTACHMENT_MAX_SOURCE_BYTES + 1 });
    drop(box, [huge]);
    await waitFor(() => expect(screen.getByText("그림이 너무 커요")).toBeTruthy());
    expect(props.prepareAttachment).not.toHaveBeenCalled();
    expect(props.convertToPng).not.toHaveBeenCalled();
  });
  it("📎로 고른 파일도 그림과 경로로 나눠 칩이 되고, 같은 파일을 다시 고를 수 있다", async () => {
    const { props } = setup();
    const picker = document.querySelector('input[type="file"]') as HTMLInputElement;
    const open = vi.spyOn(picker, "click");
    await userEvent.click(screen.getByRole("button", { name: "파일 첨부" }));
    expect(open).toHaveBeenCalled();
    await userEvent.upload(picker, [png("p.png"), new File(["x"], "b.txt")]);
    expect(screen.getByText("b.txt")).toBeTruthy();
    await waitFor(() => expect(thumbs().length).toBe(1));
    expect(props.prepareAttachment).toHaveBeenCalledTimes(1);
    expect(picker.value).toBe("");
  });
  it("그림은 5장까지만 칩이 되고, 빼면 다시 붙일 수 있다", async () => {
    const { props, box } = setup();
    drop(box, Array.from({ length: 6 }, (_, i) => png(`${i}.png`)));
    expect(screen.getByText("그림은 한 번에 5장까지 보낼 수 있어요")).toBeTruthy();
    await waitFor(() => expect(thumbs().length).toBe(5));
    expect(props.prepareAttachment).toHaveBeenCalledTimes(5);
    expect(screen.queryByText("5.png")).toBeNull();
    await userEvent.click(screen.getAllByLabelText("첨부 빼기")[0] as HTMLElement);
    expect(screen.queryByText("그림은 한 번에 5장까지 보낼 수 있어요")).toBeNull();
    paste(box, [png()]);
    await waitFor(() => expect(thumbs().length).toBe(5));
  });
  it("거절된 그림은 이유를 보이고 보낼 때 빠진다. ✕로 뺀 칩도 빠진다", async () => {
    const prepareAttachment = vi.fn(async (input: { name?: string }): Promise<AttachmentResult> =>
      input.name === "bad.png"
        ? { ok: false, name: "bad.png", reason: "그림이 너무 커요" }
        : { ok: true, kind: "image", id: input.name ?? "", name: input.name ?? "", thumb: "data:," });
    const { props, box } = setup({ prepareAttachment });
    drop(box, [png("bad.png"), png("ok.png"), png("gone.png")]);
    await waitFor(() => expect(screen.getByText("그림이 너무 커요")).toBeTruthy());
    await userEvent.click(screen.getAllByLabelText("첨부 빼기")[2] as HTMLElement);
    await userEvent.type(box, "자{Enter}");
    expect(props.onSubmit).toHaveBeenCalledWith("자", [], ["ok.png"]);
  });
  it("준비 중인 그림이 있으면 보내지 않고, 준비되면 글 없이도 보낸다", async () => {
    let finish: (result: AttachmentResult) => void = () => undefined;
    const prepareAttachment = vi.fn(() => new Promise<AttachmentResult>((resolve) => { finish = resolve; }));
    const { props, box } = setup({ prepareAttachment });
    paste(box, [png()]);
    await userEvent.type(box, "글");
    enter(box);
    expect(props.onSubmit).not.toHaveBeenCalled();
    expect((screen.getByLabelText("보내기") as HTMLButtonElement).disabled).toBe(true);
    await userEvent.clear(box);
    await waitFor(() => expect(prepareAttachment).toHaveBeenCalled());
    finish({ ok: true, kind: "image", id: "one", name: "n", thumb: "data:," });
    await waitFor(() => expect((screen.getByLabelText("보내기") as HTMLButtonElement).disabled).toBe(false));
    expect(screen.queryByText("메시지를 함께 써 주세요")).toBeNull();
    enter(box);
    expect(props.onSubmit).toHaveBeenCalledWith("", [], ["one"]);
  });
  it("준비 중인 그림이 있어도 질문의 답과 명령은 보낸다", async () => {
    const prepareAttachment = vi.fn(() => new Promise<AttachmentResult>(() => undefined));
    const { props, box } = setup({ hint: "question", prepareAttachment });
    paste(box, [png()]);
    await userEvent.type(box, "답{Enter}");
    expect(props.onSubmit).toHaveBeenCalledWith("답", [], []);
    cleanup();
    const command = setup({ prepareAttachment });
    paste(command.box, [png()]);
    await userEvent.type(command.box, "/cost{Enter}");
    expect(command.props.onSubmit).toHaveBeenCalledWith("/cost", [], []);
  });
  it("질문의 답과 명령은 첨부를 가져가지 않고 칩을 남긴다", async () => {
    const { props, box } = setup({ hint: "question" });
    drop(box, [png(), new File(["x"], "b.txt")]);
    await waitFor(() => expect(thumbs().length).toBe(1));
    enter(box);
    expect(props.onSubmit).not.toHaveBeenCalled();
    await userEvent.type(box, "답{Enter}");
    expect(props.onSubmit).toHaveBeenCalledWith("답", [], []);
    expect(screen.getByText("b.txt")).toBeTruthy();
    cleanup();
    const command = setup();
    drop(command.box, [png()]);
    await waitFor(() => expect(thumbs().length).toBe(1));
    await userEvent.type(command.box, "/cost{Enter}");
    expect(command.props.onSubmit).toHaveBeenCalledWith("/cost", [], []);
    expect(thumbs().length).toBe(1);
  });
  it("이어가는 중(blocked)에는 그림이 있어도 보내지 않는다", async () => {
    const { props, box } = setup({ blocked: true });
    paste(box, [png()]);
    await waitFor(() => expect(thumbs().length).toBe(1));
    enter(box);
    expect(props.onSubmit).not.toHaveBeenCalled();
    expect(screen.getByText("이어가는 중이에요")).toBeTruthy();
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
