// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { closeOpenMarkdown } from "../src/gui/renderer/markdown/closeOpen.js";
import { ACTION_LINE_PATTERN as TERMINAL_ACTION_LINE_PATTERN } from "../src/persona/tuning.js";
import { ACTION_LINE_PATTERN, Markdown } from "../src/gui/renderer/markdown/Markdown.js";

afterEach(cleanup);

describe("closeOpenMarkdown", () => {
  it("닫히지 않은 ``` 블록 끝에 울타리를 더한다", () => {
    expect(closeOpenMarkdown("a\n```ts\nconst x").endsWith("\n```")).toBe(true);
  });
  it("이미 닫힌 블록은 그대로 둔다", () => {
    const text = "a\n```ts\nconst x\n```\nb";
    expect(closeOpenMarkdown(text)).toBe(text);
  });
  it("~~~ 블록도 닫는다", () => {
    expect(closeOpenMarkdown("~~~\nx").endsWith("\n~~~")).toBe(true);
  });
  it("코드 블록 안의 표 머리 줄은 건드리지 않는다", () => {
    expect(closeOpenMarkdown("```\n|a|b|\n```")).toBe("```\n|a|b|\n```");
    expect(closeOpenMarkdown("```\n|a|b|")).toBe("```\n|a|b|\n```");
  });
  it("표 머리 줄만 있으면 앞에 보이지 않는 글자를 붙인다", () => {
    expect(closeOpenMarkdown("|a|b|")).toBe("​|a|b|");
    expect(closeOpenMarkdown("글\n|a|b|\n|-")).toBe("글\n​|a|b|\n|-");
  });
  it("구분 줄까지 쓰였으면 그대로 둔다", () => {
    expect(closeOpenMarkdown("|a|b|\n|-|-|")).toBe("|a|b|\n|-|-|");
  });
});

describe("Markdown", () => {
  it("머리 줄만 있는 표는 표로 그리지 않는다", () => {
    const { container } = render(<Markdown text="|a|b|" streaming />);
    expect(container.querySelector("table")).toBeNull();
  });
  it("완성된 표는 표로 그린다", () => {
    const { container } = render(<Markdown text={"|a|b|\n|-|-|\n|1|2|"} streaming />);
    expect(container.querySelector("table")).not.toBeNull();
  });
  it("링크는 target=_blank로 그린다", () => {
    const { container } = render(<Markdown text="[x](https://example.com)" />);
    const link = container.querySelector("a");
    expect(link?.getAttribute("target")).toBe("_blank");
  });
  it("코드 블록에 복사 버튼이 있다", () => {
    const { container } = render(<Markdown text={"```ts\nconst x = 1;\n```"} />);
    expect(container.querySelector("pre button")).not.toBeNull();
  });
  it("행동 줄은 인격 색 기울임으로 그린다", () => {
    const { container } = render(<Markdown text="(고개를 끄덕인다)" personaColor="rgb(1, 2, 3)" />);
    const action = container.querySelector(".action-line");
    expect(action).not.toBeNull();
    // 인격 색은 변수로만 넘기고 CSS가 팔레트 글자색과 섞는다(밝기마다 읽히게)
    expect((action as HTMLElement).style.getPropertyValue("--persona-color")).toBe("rgb(1, 2, 3)");
    expect((action as HTMLElement).style.color).toBe("");
  });

  it("빈 줄 없이 이어진 글 중 행동 줄만 인격 색으로 그린다", () => {
    const { container } = render(<Markdown text={"(웃는다)\n안녕하세요"} personaColor="rgb(1, 2, 3)" />);
    const actions = container.querySelectorAll(".action-line");
    expect(actions.length).toBe(1);
    expect(actions[0]?.textContent).toBe("(웃는다)");
    expect(container.textContent).toContain("안녕하세요");
  });
  it("연속된 행동 줄은 모두 그린다", () => {
    const { container } = render(<Markdown text={"(a)\n(b)"} personaColor="rgb(1, 2, 3)" />);
    expect(container.querySelectorAll(".action-line").length).toBe(2);
  });
  it("받는 중 닫히지 않은 코드 블록도 pre로 그린다", () => {
    const { container } = render(<Markdown text={"글\n```ts\nconst x"} streaming />);
    expect(container.querySelector("pre")?.textContent).toContain("const x");
  });
  it("javascript: 링크는 href로 남지 않는다", () => {
    const { container } = render(<Markdown text="[x](javascript:alert(1))" />);
    expect(container.querySelector("a")?.getAttribute("href") ?? "").not.toMatch(/^javascript:/i);
  });
  it("복사에 실패하면 안내를 보이고 복사하면 잠시 뒤 되돌린다", async () => {
    const writeText = vi.fn().mockRejectedValueOnce(new Error("거부")).mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const { container } = render(<Markdown text={"```\nx\n```"} />);
    const button = container.querySelector("button.code-copy") as HTMLElement;
    await userEvent.click(button);
    expect(await screen.findByText("복사하지 못했어요")).toBeTruthy();
    vi.useFakeTimers();
    try {
      await act(async () => { button.click(); });
      expect(button.textContent).toBe("복사됨");
      await act(async () => { vi.advanceTimersByTime(2500); });
      expect(button.textContent).toBe("복사");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("행동 줄 패턴 동기화", () => {
  it("터미널 패턴과 같다", () => {
    expect(ACTION_LINE_PATTERN.source).toBe(TERMINAL_ACTION_LINE_PATTERN.source);
    expect(ACTION_LINE_PATTERN.flags).toBe(TERMINAL_ACTION_LINE_PATTERN.flags);
  });
});
