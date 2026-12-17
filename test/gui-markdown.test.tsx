// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { closeOpenMarkdown } from "../src/gui/renderer/markdown/closeOpen.js";
import { Markdown } from "../src/gui/renderer/markdown/Markdown.js";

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
    expect((action as HTMLElement).style.color).toBe("rgb(1, 2, 3)");
  });
});
