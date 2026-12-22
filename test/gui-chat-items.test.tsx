// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";

import { CarryCard } from "../src/gui/renderer/chat/CarryCard.js";
import { Message } from "../src/gui/renderer/chat/Message.js";
import { Monologue } from "../src/gui/renderer/chat/Monologue.js";
import { ToolLine } from "../src/gui/renderer/chat/ToolLine.js";
import type { ToolView } from "../src/gui/renderer/chat/state.js";

afterEach(cleanup);

const tool = (over: Partial<ToolView>): ToolView => ({
  toolUseId: "t1", name: "Bash", summary: "ls", input: { command: "ls" }, status: "ok", result: "a.txt", ...over,
});

describe("Monologue", () => {
  it("받는 중에는 마지막 문장만 보인다", () => {
    render(<Monologue text="첫 문장. 둘째 문장" done={false} showThinking />);
    expect(screen.getByText("둘째 문장")).toBeTruthy();
    expect(screen.queryByText(/첫 문장/)).toBeNull();
  });
  it("끝난 뒤 누르면 전체가 보인다", async () => {
    const { container } = render(<Monologue text="첫 문장. 둘째 문장" done showThinking />);
    expect(container.textContent).toBe("둘째 문장");
    await userEvent.click(container.querySelector(".monologue") as HTMLElement);
    expect(container.textContent).toBe("첫 문장. 둘째 문장");
  });
  it("줄바꿈도 문장 경계로 본다", () => {
    const { container } = render(<Monologue text={"첫 줄\n둘째 줄"} done={false} showThinking />);
    expect(container.textContent).toBe("둘째 줄");
  });
  it("showThinking이 거짓이면 아무것도 그리지 않는다", () => {
    const { container } = render(<Monologue text="x." done showThinking={false} />);
    expect(container.innerHTML).toBe("");
  });
  it("라벨 글이 없고 monologue 클래스를 쓴다", () => {
    const { container } = render(<Monologue text="생각 중." done={false} showThinking />);
    expect(container.querySelector(".monologue")).not.toBeNull();
    expect(container.textContent).toBe("생각 중.");
  });
});

describe("ToolLine", () => {
  it("실패한 도구에 error 클래스가 붙는다", () => {
    const { container } = render(<ToolLine tools={[tool({ status: "error" })]} />);
    expect(container.querySelector(".tool-line.error")).not.toBeNull();
  });
  it("읽기 도구 묶음은 라벨을 보인다", () => {
    render(<ToolLine tools={[tool({ name: "Read", summary: "a" }), tool({ toolUseId: "t2", name: "Read", summary: "b" })]} />);
    expect(screen.getByText("파일 2개 읽음")).toBeTruthy();
  });
  it("묶음 라벨을 누르면 각 도구가 펼쳐진다", async () => {
    const { container } = render(
      <ToolLine tools={[tool({ name: "Read", summary: "a" }), tool({ toolUseId: "t2", name: "Read", summary: "b" })]} />,
    );
    expect(container.querySelectorAll(".tool-line").length).toBe(0);
    await userEvent.click(screen.getByText("파일 2개 읽음"));
    expect(container.querySelectorAll(".tool-line").length).toBe(2);
  });
  it("Edit을 펼치면 diff 줄이 보인다", async () => {
    const edit = tool({
      name: "Edit", summary: "/a.ts",
      input: { file_path: "/a.ts", old_string: "a\n", new_string: "b\n" },
    });
    const { container } = render(<ToolLine tools={[edit]} />);
    expect(container.querySelector(".diff-line")).toBeNull();
    await userEvent.click(container.querySelector(".tool-line") as HTMLElement);
    expect(container.querySelectorAll(".diff-line.add").length).toBe(1);
    expect(container.querySelectorAll(".diff-line.remove").length).toBe(1);
  });
  it("Edit 줄에 +N −M이 보인다", () => {
    const edit = tool({ name: "Edit", input: { file_path: "/a", old_string: "a\n", new_string: "b\nc\n" } });
    const { container } = render(<ToolLine tools={[edit]} />);
    expect(container.textContent).toContain("+2 −1");
  });
});

describe("Message", () => {
  const userItem = (text: string, images?: string[]) => ({ kind: "user" as const, id: "u", text, ...(images === undefined ? {} : { images }) });

  it("user의 그림은 썸네일로, 못 읽으면 자리 문구로 보인다", async () => {
    const loadThumb = async (path: string) => (path === "/a.png" ? "data:image/png;base64,AA" : undefined);
    const { container } = render(
      <Message item={userItem("이거", ["/a.png", "/gone.png"])} showThinking loadThumb={loadThumb} />,
    );
    await waitFor(() => expect(screen.getByText("그림을 찾을 수 없어요")).toBeTruthy());
    expect(container.querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,AA");
    expect(screen.getByText("이거")).toBeTruthy();
  });

  it("그림만 있으면 빈 글 줄을 두지 않는다", () => {
    const { container } = render(<Message item={userItem("", ["/a.png"])} showThinking loadThumb={async () => undefined} />);
    expect(container.querySelector(".message-text")).toBeNull();
  });
  it("행동 줄이 인격 색으로 그려진다", () => {
    const { container } = render(
      <Message
        item={{ kind: "persona", id: "p", streaming: false, blocks: [{ kind: "text", text: "(웃는다)" }] }}
        personaColor="rgb(9, 8, 7)"
        showThinking
      />,
    );
    expect((container.querySelector(".action-line") as HTMLElement).style.getPropertyValue("--persona-color")).toBe("rgb(9, 8, 7)");
  });
});

describe("CarryCard", () => {
  const item = { kind: "carryCard", id: "c0", carry: "handoff", fromDisplayName: "유리", text: "남은 일 정리" } as const;

  it("처음엔 접혀 제목만 보이고 누르면 본문이 보인다", async () => {
    render(<CarryCard item={item} />);
    const head = screen.getByRole("button", { name: "유리가 남긴 글" });
    expect(head.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("남은 일 정리")).toBeNull();
    await userEvent.click(head);
    expect(head.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("남은 일 정리")).toBeTruthy();
  });
});
