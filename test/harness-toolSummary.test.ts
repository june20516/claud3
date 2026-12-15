import { describe, expect, it } from "vitest";
import { summarizeToolInput } from "../src/harness/toolSummary.js";

describe("summarizeToolInput", () => {
  it("AskUserQuestion·ask_user는 질문 수와 첫 질문을 보인다", () => {
    const questions = [{ question: "어떤 방식으로 할까요?" }, { question: "둘째?" }];
    expect(summarizeToolInput("AskUserQuestion", { questions })).toBe("질문 2개: 어떤 방식으로 할까요?");
    expect(summarizeToolInput("ask_user", { questions: [questions[0]] })).toBe("어떤 방식으로 할까요?");
  });

  it("Bash는 command 첫 줄", () => {
    expect(summarizeToolInput("Bash", { command: "npm test\necho hi" })).toBe("npm test");
  });

  it("Read/Edit/Write는 file_path", () => {
    expect(summarizeToolInput("Edit", { file_path: "/a/b.ts", old_string: "x" })).toBe("/a/b.ts");
    expect(summarizeToolInput("Read", { file_path: "/a/c.ts" })).toBe("/a/c.ts");
    expect(summarizeToolInput("Write", { file_path: "/a/d.ts", content: "x" })).toBe("/a/d.ts");
  });

  it("Grep/Glob은 pattern", () => {
    expect(summarizeToolInput("Grep", { pattern: "foo" })).toBe("foo");
    expect(summarizeToolInput("Glob", { pattern: "**/*.ts" })).toBe("**/*.ts");
  });

  it("그 밖은 JSON, 80자에서 자르고 …", () => {
    const summary = summarizeToolInput("Other", { v: "x".repeat(200) });
    expect(summary.length).toBe(80);
    expect(summary.endsWith("…")).toBe(true);
  });

  it("긴 Bash 명령도 80자에서 자른다", () => {
    expect(summarizeToolInput("Bash", { command: "y".repeat(100) })).toBe(`${"y".repeat(79)}…`);
  });
});
