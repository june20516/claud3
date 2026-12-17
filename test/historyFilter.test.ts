import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isVisibleEntry, userText } from "../src/historyFilter.js";
import type { RecordEntry } from "../src/harness/record/types.js";

const base = { id: "e1", at: "2026-01-01T00:00:00.000Z" };

describe("isVisibleEntry", () => {
  it("사람이 보낸 입력과 본 대화 assistant·tool_call은 보인다", () => {
    const user = { ...base, type: "user", text: "안녕", source: "human" } as RecordEntry;
    const assistant = { ...base, type: "assistant", text: "응" } as RecordEntry;
    expect(isVisibleEntry(user)).toBe(true);
    expect(isVisibleEntry(assistant)).toBe(true);
  });

  it("agentId가 있는 항목은 숨긴다", () => {
    const entry = { ...base, type: "assistant", text: "응", agentId: "a1" } as RecordEntry;
    expect(isVisibleEntry(entry)).toBe(false);
  });

  it("injected 입력은 숨긴다", () => {
    const entry = { ...base, type: "user", text: "x", source: "injected" } as RecordEntry;
    expect(isVisibleEntry(entry)).toBe(false);
  });

  it("compact 항목은 숨긴다", () => {
    const entry = { ...base, type: "compact", trigger: "manual", preTokens: 10 } as RecordEntry;
    expect(isVisibleEntry(entry)).toBe(false);
  });
});

describe("userText", () => {
  it("슬래시 명령 기록과 빈 글은 undefined", () => {
    expect(userText("<command-name>/clear</command-name>")).toBeUndefined();
    expect(userText("  ")).toBeUndefined();
  });

  it("보통 글은 앞뒤 공백을 뗀다", () => {
    expect(userText("  안녕 ")).toBe("안녕");
  });
});

it("소스에 node: import가 없다", () => {
  const source = readFileSync(new URL("../src/historyFilter.ts", import.meta.url), "utf8");
  expect(source).not.toContain('from "node:');
});
