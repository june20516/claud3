import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isVisibleEntry, userText, visibleEntries } from "../src/historyFilter.js";
import type { RecordEntry } from "../src/harness/record/types.js";

const base = { id: "e1", at: "2026-01-01T00:00:00.000Z" };

function userEntry(source: "human" | "injected"): RecordEntry {
  return { ...base, type: "user", text: "안녕", source };
}

function assistantEntry(agentId?: string): RecordEntry {
  return { ...base, type: "assistant", text: "응", agentId };
}

function compactEntry(): RecordEntry {
  return { ...base, type: "compact", trigger: "manual", preTokens: 10 };
}

describe("isVisibleEntry", () => {
  it("사람이 보낸 입력과 본 대화 assistant는 보인다", () => {
    expect(isVisibleEntry(userEntry("human"))).toBe(true);
    expect(isVisibleEntry(assistantEntry())).toBe(true);
  });

  it("agentId가 있는 항목은 숨긴다", () => {
    expect(isVisibleEntry(assistantEntry("a1"))).toBe(false);
  });

  it("injected 입력은 숨긴다", () => {
    expect(isVisibleEntry(userEntry("injected"))).toBe(false);
  });

  it("compact 항목은 숨긴다", () => {
    expect(isVisibleEntry(compactEntry())).toBe(false);
  });
});

describe("visibleEntries", () => {
  const human = (id: string): RecordEntry => ({ ...base, id, type: "user", text: id, source: "human" });
  const injected = (id: string, tag: "carrySummary" | "handoff"): RecordEntry => ({ ...base, id, type: "user", text: id, source: "injected", tag });
  const reply = (id: string): RecordEntry => ({ ...base, id, type: "assistant", text: id });
  const call: RecordEntry = { ...base, id: "call", type: "tool_call", toolUseId: "t1", name: "Read", input: {} };
  const result: RecordEntry = { ...base, id: "result", type: "tool_result", toolUseId: "t1", isError: false, text: "본문" };
  const handoffOut: RecordEntry = { ...base, id: "out", type: "handoff_out", toPersona: "yuri" };
  const ids = (entries: RecordEntry[]) => visibleEntries(entries).map((entry) => ("id" in entry ? entry.id : entry.type));

  it("숨은 요약 턴은 다음 user 항목 전까지 뺀다", () => {
    const entries = [human("h1"), reply("r1"), injected("s", "carrySummary"), reply("요약"), call, result, human("h2"), reply("r2")];
    expect(ids(entries)).toEqual(["h1", "r1", "h2", "r2"]);
  });

  it("인수인계 턴의 응답은 남긴다", () => {
    expect(ids([injected("s", "handoff"), reply("인수인계")])).toEqual(["인수인계"]);
  });

  it("handoff_out은 남긴다", () => {
    expect(ids([human("h1"), handoffOut])).toEqual(["h1", "out"]);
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
