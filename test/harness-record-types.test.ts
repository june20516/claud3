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

  it("aliases는 선택이고 문자열 배열이어야 한다", () => {
    const withAliases = { type: "assistant", id: "1", at: "t", text: "답", aliases: ["a", "b"] };
    expect(parseRecordLine(JSON.stringify(withAliases))).toEqual(withAliases);
    expect(parseRecordLine(JSON.stringify({ ...withAliases, aliases: "a" }))).toBeUndefined();
    expect(parseRecordLine(JSON.stringify({ ...withAliases, aliases: [1] }))).toBeUndefined();
  });

  const base = { id: "1", at: "t" };
  const cases: { name: string; ok: Record<string, unknown>; bad: Record<string, unknown> }[] = [
    { name: "assistant", ok: { type: "assistant", ...base, text: "답" }, bad: { type: "assistant", ...base } },
    {
      name: "tool_call",
      ok: { type: "tool_call", ...base, toolUseId: "u", name: "Bash", input: { a: 1 } },
      bad: { type: "tool_call", ...base, toolUseId: "u", input: {} },
    },
    {
      name: "tool_result",
      ok: { type: "tool_result", ...base, toolUseId: "u", isError: false, text: "ok" },
      bad: { type: "tool_result", ...base, toolUseId: "u", text: "ok" },
    },
    {
      name: "compact",
      ok: { type: "compact", ...base, trigger: "auto", preTokens: 10, postTokens: 5 },
      bad: { type: "compact", ...base, trigger: "auto" },
    },
  ];
  for (const { name, ok, bad } of cases) {
    it(`${name}: 올바르면 읽고 필수 필드가 빠지면 undefined`, () => {
      expect(parseRecordLine(JSON.stringify(ok))).toEqual(ok);
      expect(parseRecordLine(JSON.stringify(bad))).toBeUndefined();
    });
  }

  it("머리의 carryOver는 맞으면 그대로, 깨졌으면 그 필드만 버린다", () => {
    const carryOver = { kind: "summary", fromSessionId: "s0", text: "요약" };
    const withCarryOver = { ...header, carryOver };
    expect(parseRecordLine(JSON.stringify(withCarryOver))).toEqual(withCarryOver);
    expect(parseRecordLine(JSON.stringify({ ...header, carryOver: { kind: "summary" } }))).toStrictEqual(header);
  });

  const user = { type: "user", id: "1", at: "t", text: "글", source: "injected" };

  it("user의 images·tag는 선택이고 틀리면 그 필드만 버린다", () => {
    const full = { ...user, images: ["a.png"], tag: "handoff" };
    expect(parseRecordLine(JSON.stringify(full))).toEqual(full);
    expect(parseRecordLine(JSON.stringify({ ...full, images: ["a.png", 3] }))).toStrictEqual({ ...user, tag: "handoff" });
    expect(parseRecordLine(JSON.stringify({ ...full, tag: "zzz" }))).toStrictEqual({ ...user, images: ["a.png"] });
    expect(parseRecordLine(JSON.stringify({ ...full, tag: "toString" }))).toStrictEqual({ ...user, images: ["a.png"] });
  });

  it("handoff_out은 toPersona가 글이어야 한다", () => {
    const handoffOut = { type: "handoff_out", id: "1", at: "t", toPersona: "yuri", toDisplayName: "유리", toSessionId: "s2" };
    expect(parseRecordLine(JSON.stringify(handoffOut))).toEqual(handoffOut);
    expect(parseRecordLine(JSON.stringify({ ...handoffOut, toPersona: 1 }))).toBeUndefined();
    expect(parseRecordLine(JSON.stringify({ ...handoffOut, toSessionId: 1 }))).toBeUndefined();
  });
});
