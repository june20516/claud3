import { describe, expect, it } from "vitest";
import { parseRecordLine, projectKey } from "../src/harness/record/types.js";

const header = {
  type: "header",
  version: 1,
  sessionId: "s1",
  cwd: "/a/b",
  createdAt: "2026-12-15T00:00:00.000Z",
  runner: { id: "claude-sdk", state: { sdkSessionId: "x" } },
};

describe("projectKey", () => {
  it("영숫자가 아닌 글자를 -로 바꾼다", () => {
    expect(projectKey("/Users/a/b.c")).toBe("-Users-a-b-c");
  });
});

describe("parseRecordLine", () => {
  it("머리와 항목을 읽는다", () => {
    expect(parseRecordLine(JSON.stringify(header))?.type).toBe("header");
    const user = { type: "user", id: "1", at: "t", text: "안녕", source: "human" };
    expect(parseRecordLine(JSON.stringify(user))).toEqual(user);
    const end = { type: "turn_end", id: "2", at: "t", model: "m", usage: { input: 1, cacheRead: 0, cacheWrite: 0, output: 2 }, costUsd: 0.1, isError: false };
    expect(parseRecordLine(JSON.stringify(end))).toEqual(end);
    expect(parseRecordLine(JSON.stringify({ type: "title", title: "제목" }))).toEqual({ type: "title", title: "제목" });
    expect(parseRecordLine(JSON.stringify({ type: "runner_state", state: { a: 1 } }))?.type).toBe("runner_state");
  });

  it("깨졌거나 필드가 틀리면 undefined", () => {
    expect(parseRecordLine("{깨짐")).toBeUndefined();
    expect(parseRecordLine("[]")).toBeUndefined();
    expect(parseRecordLine(JSON.stringify({ ...header, version: 2 }))).toBeUndefined();
    expect(parseRecordLine(JSON.stringify({ type: "user", id: "1", at: "t", text: "x", source: "bot" }))).toBeUndefined();
    expect(parseRecordLine(JSON.stringify({ type: "unknown", id: "1", at: "t" }))).toBeUndefined();
    expect(parseRecordLine(JSON.stringify({ type: "turn_end", id: "1", at: "t", model: "m", usage: {}, costUsd: 0, isError: false }))).toBeUndefined();
  });
});
