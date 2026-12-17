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
  parsePathArg,
  parsePathsArg,
  parseUsdArg,
  parseSendArgs,
  parseStringArg,
} from "../src/gui/main/ipcArgs.js";
import { CREDIT_MAX_USD, defaultPanels } from "../src/gui/shared/ipc.js";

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

  it("parsePanelsArgs: 전체 패널 상태를 좁히고 요약 블록은 정리한다", () => {
    const ok = { ...defaultPanels(), personaWidth: 300, personaCollapsed: true, summaryBlocks: [{ id: "plan", collapsed: true }, { id: "zz", collapsed: true }] };
    const parsed = parsePanelsArgs([ok]);
    expect(parsed).toMatchObject({ personaWidth: 300, personaCollapsed: true, sideWidth: 360, sideTab: "summary" });
    expect(parsed?.summaryBlocks).toHaveLength(6);
    expect(parsed?.summaryBlocks[0]).toEqual({ id: "plan", collapsed: true });
    expect(parsePanelsArgs([{ ...ok, personaWidth: 0 }])).toBeUndefined();
    expect(parsePanelsArgs([{ ...ok, personaWidth: Number.NaN }])).toBeUndefined();
    expect(parsePanelsArgs([{ ...ok, sideWidth: -1 }])).toBeUndefined();
    expect(parsePanelsArgs([{ ...ok, sideTab: "x" }])).toBeUndefined();
    expect(parsePanelsArgs([{ ...ok, portrait: { x: 1.5, y: 0 } }])).toBeUndefined();
    expect(parsePanelsArgs([{ ...ok, summaryBlocks: "x" }])).toBeUndefined();
    expect(parsePanelsArgs([{ personaWidth: 300 }])).toBeUndefined();
    expect(parsePanelsArgs(["x"])).toBeUndefined();
  });

  it("parsePathArg·parsePathsArg·parseUsdArg", () => {
    expect(parsePathArg(["/a"])).toBe("/a");
    expect(parsePathArg([""])).toBeUndefined();
    expect(parsePathArg([1])).toBeUndefined();
    expect(parsePathsArg([["/a", "/b"]])).toEqual(["/a", "/b"]);
    expect(parsePathsArg([[1]])).toBeUndefined();
    expect(parsePathsArg([Array.from({ length: 501 }, () => "/a")])).toBeUndefined();
    expect(parsePathsArg([Array.from({ length: 500 }, () => "/a")])).toHaveLength(500);
    expect(parseUsdArg([0])).toBe(0);
    expect(parseUsdArg([12.5])).toBe(12.5);
    expect(parseUsdArg([-1])).toBeUndefined();
    expect(parseUsdArg([Number.POSITIVE_INFINITY])).toBeUndefined();
    expect(parseUsdArg(["1"])).toBeUndefined();
    // 화면 시트와 같은 상한(CREDIT_MAX_USD)을 main도 지킨다
    expect(CREDIT_MAX_USD).toBe(1_000_000);
    expect(parseUsdArg([CREDIT_MAX_USD])).toBe(CREDIT_MAX_USD);
    expect(parseUsdArg([CREDIT_MAX_USD + 0.01])).toBeUndefined();
  });

  it("parseFindArgs", () => {
    expect(parseFindArgs(["x", true])).toEqual({ text: "x", forward: true });
    expect(parseFindArgs(["", true])).toBeUndefined();
    expect(parseFindArgs(["x", 1])).toBeUndefined();
  });
});
