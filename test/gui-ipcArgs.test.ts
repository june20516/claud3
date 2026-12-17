import { describe, expect, it } from "vitest";
import {
  parseAnswerPermissionArgs,
  parseAnswerQuestionArgs,
  parseCompactArgs,
  parseFindArgs,
  parseModeArgs,
  parseNewConversationArgs,
  parseOpenProjectArgs,
  parseOpenSessionArgs,
  parsePanelsArgs,
  parseSendArgs,
  parseStringArg,
} from "../src/gui/main/ipcArgs.js";

describe("IPC 인자 좁히기", () => {
  it("parseSendArgs", () => {
    expect(parseSendArgs(["안녕", ["/a", "/b"]])).toEqual({ text: "안녕", files: ["/a", "/b"] });
    expect(parseSendArgs(["안녕", []])).toEqual({ text: "안녕", files: [] });
    expect(parseSendArgs([1, []])).toBeUndefined();
    expect(parseSendArgs(["안녕", "/a"])).toBeUndefined();
    expect(parseSendArgs(["안녕", ["/a", 3]])).toBeUndefined();
    expect(parseSendArgs([])).toBeUndefined();
  });

  it("parseCompactArgs: 지시는 글이거나 없음", () => {
    expect(parseCompactArgs([])).toEqual({ instruction: undefined });
    expect(parseCompactArgs([undefined])).toEqual({ instruction: undefined });
    expect(parseCompactArgs(["요약만"])).toEqual({ instruction: "요약만" });
    expect(parseCompactArgs([3])).toBeUndefined();
  });

  it("parseModeArgs: 권한 모드 이름만", () => {
    expect(parseModeArgs(["acceptEdits"])).toBe("acceptEdits");
    expect(parseModeArgs(["yolo"])).toBeUndefined();
    expect(parseModeArgs([1])).toBeUndefined();
  });

  it("parseStringArg", () => {
    expect(parseStringArg(["x"])).toBe("x");
    expect(parseStringArg([null])).toBeUndefined();
  });

  it("parseAnswerPermissionArgs: 정수 id와 결정", () => {
    expect(parseAnswerPermissionArgs([1, "always"])).toEqual({ id: 1, decision: "always" });
    expect(parseAnswerPermissionArgs([1, "maybe"])).toBeUndefined();
    expect(parseAnswerPermissionArgs(["1", "allow"])).toBeUndefined();
    expect(parseAnswerPermissionArgs([1.5, "allow"])).toBeUndefined();
  });

  it("parseAnswerQuestionArgs: 글 값만 든 객체이거나 undefined", () => {
    expect(parseAnswerQuestionArgs([2, { 질문: "답" }])).toEqual({ id: 2, answers: { 질문: "답" } });
    expect(parseAnswerQuestionArgs([2, undefined])).toEqual({ id: 2, answers: undefined });
    expect(parseAnswerQuestionArgs([2, { 질문: 1 }])).toBeUndefined();
    expect(parseAnswerQuestionArgs([2, ["답"]])).toBeUndefined();
    expect(parseAnswerQuestionArgs(["2", {}])).toBeUndefined();
  });

  it("parseNewConversationArgs·parseOpenSessionArgs", () => {
    expect(parseNewConversationArgs(["mio", true])).toEqual({ persona: "mio", inNewWindow: true });
    expect(parseNewConversationArgs(["mio", "true"])).toBeUndefined();
    expect(parseNewConversationArgs(["", false])).toBeUndefined();
    expect(parseOpenSessionArgs(["s1", false])).toEqual({ sessionId: "s1", inNewWindow: false });
    expect(parseOpenSessionArgs([1, false])).toBeUndefined();
  });

  it("parseOpenProjectArgs: 절대 경로이거나 없음", () => {
    expect(parseOpenProjectArgs([])).toEqual({ path: undefined });
    expect(parseOpenProjectArgs(["/w/p"])).toEqual({ path: "/w/p" });
    expect(parseOpenProjectArgs(["상대/경로"])).toBeUndefined();
    expect(parseOpenProjectArgs([5])).toBeUndefined();
  });

  it("parsePanelsArgs: 양수 폭과 접힘", () => {
    expect(parsePanelsArgs([{ personaWidth: 300, personaCollapsed: true }])).toEqual({ personaWidth: 300, personaCollapsed: true });
    expect(parsePanelsArgs([{ personaWidth: 0, personaCollapsed: true }])).toBeUndefined();
    expect(parsePanelsArgs([{ personaWidth: Number.NaN, personaCollapsed: true }])).toBeUndefined();
    expect(parsePanelsArgs([{ personaWidth: 300 }])).toBeUndefined();
    expect(parsePanelsArgs(["x"])).toBeUndefined();
  });

  it("parseFindArgs", () => {
    expect(parseFindArgs(["x", true])).toEqual({ text: "x", forward: true });
    expect(parseFindArgs(["", true])).toBeUndefined();
    expect(parseFindArgs(["x", 1])).toBeUndefined();
  });
});
