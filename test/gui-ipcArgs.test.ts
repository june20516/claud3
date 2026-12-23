import { describe, expect, it } from "vitest";
import {
  parseAnswerPermissionArgs,
  parseAnswerQuestionArgs,
  parseCarryChoice,
  parseCompactArgs,
  parseContinueWithPersonaArgs,
  parseFindArgs,
  parseGeneralPatch,
  parseKeyKind,
  parseKeyValue,
  parseManageSection,
  parsePriceArgs,
  parseShortcutArgs,
  parseAppKeyIdArg,
  parseRecordingArg,
  parseSaveRulebookArgs,
  parseCreateSkillArgs,
  parseReadSkillFileArgs,
  parseSaveSkillFileArgs,
  parseSetSkillEnabledArgs,
  parseSkillIdArg,
  parseModeArgs,
  parseNewConversationArgs,
  parseOpenProjectArgs,
  parseOpenSessionArgs,
  parsePanelsArgs,
  parsePathArg,
  parsePathsArg,
  parsePrepareAttachmentArgs,
  parseUsdArg,
  parseSendArgs,
  parseStringArg,
} from "../src/gui/main/ipcArgs.js";
import { CREDIT_MAX_USD, defaultPanels } from "../src/gui/shared/ipc.js";

describe("IPC 인자 좁히기", () => {
  it("parseSendArgs", () => {
    expect(parseSendArgs(["안녕", ["/a", "/b"], ["i1"]])).toEqual({ text: "안녕", files: ["/a", "/b"], imageIds: ["i1"] });
    expect(parseSendArgs(["안녕", [], []])).toEqual({ text: "안녕", files: [], imageIds: [] });
    expect(parseSendArgs([1, [], []])).toBeUndefined();
    expect(parseSendArgs(["안녕", "/a", []])).toBeUndefined();
    expect(parseSendArgs(["안녕", ["/a", 3], []])).toBeUndefined();
    expect(parseSendArgs(["안녕", []])).toBeUndefined();
    expect(parseSendArgs(["안녕", [], [1]])).toBeUndefined();
    expect(parseSendArgs(["안녕", [], ["1", "2", "3", "4", "5"]])?.imageIds).toHaveLength(5);
    expect(parseSendArgs(["안녕", [], ["1", "2", "3", "4", "5", "6"]])).toBeUndefined();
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
    expect(parseNewConversationArgs(["mio", true, false])).toEqual({ persona: "mio", inNewWindow: true, carry: false });
    expect(parseNewConversationArgs(["mio", false, true])).toEqual({ persona: "mio", inNewWindow: false, carry: true });
    expect(parseNewConversationArgs(["mio", "true", false])).toBeUndefined();
    expect(parseNewConversationArgs(["mio", true, "yes"])).toBeUndefined();
    expect(parseNewConversationArgs(["mio", true])).toBeUndefined();
    expect(parseNewConversationArgs(["", false, false])).toBeUndefined();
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

  it("parseContinueWithPersonaArgs: 세션 id와 인격", () => {
    expect(parseContinueWithPersonaArgs(["s1", "mio"])).toEqual({ sessionId: "s1", persona: "mio" });
    expect(parseContinueWithPersonaArgs(["", "mio"])).toBeUndefined();
    expect(parseContinueWithPersonaArgs(["s1", ""])).toBeUndefined();
    expect(parseContinueWithPersonaArgs(["s1"])).toBeUndefined();
  });

  it("parseCarryChoice: retry·fresh·cancel만", () => {
    for (const choice of ["retry", "fresh", "cancel"]) expect(parseCarryChoice([choice])).toBe(choice);
    expect(parseCarryChoice(["skip"])).toBeUndefined();
    expect(parseCarryChoice([1])).toBeUndefined();
  });

  it("parsePrepareAttachmentArgs: 20MB 이하 Uint8Array와 선택 이름", () => {
    const bytes = new Uint8Array([1, 2]);
    expect(parsePrepareAttachmentArgs([{ name: "a.png", bytes }])).toEqual({ name: "a.png", bytes });
    expect(parsePrepareAttachmentArgs([{ bytes }])).toStrictEqual({ bytes });
    expect(parsePrepareAttachmentArgs([{ name: undefined, bytes }])).toStrictEqual({ bytes });
    expect(parsePrepareAttachmentArgs([{ bytes: [1, 2] }])).toBeUndefined();
    expect(parsePrepareAttachmentArgs([{ name: 3, bytes }])).toBeUndefined();
    expect(parsePrepareAttachmentArgs(["x"])).toBeUndefined();
    const limit = 20 * 1024 * 1024;
    expect(parsePrepareAttachmentArgs([{ bytes: new Uint8Array(limit) }])?.bytes).toHaveLength(limit);
    expect(parsePrepareAttachmentArgs([{ bytes: new Uint8Array(limit + 1) }])).toBeUndefined();
  });

  it("parseFindArgs", () => {
    expect(parseFindArgs(["x", true])).toEqual({ text: "x", forward: true });
    expect(parseFindArgs(["", true])).toBeUndefined();
    expect(parseFindArgs(["x", 1])).toBeUndefined();
  });

  it("parseKeyKind: api·admin만", () => {
    expect(parseKeyKind(["api"])).toBe("api");
    expect(parseKeyKind(["admin"])).toBe("admin");
    expect(parseKeyKind(["other"])).toBeUndefined();
    expect(parseKeyKind([])).toBeUndefined();
  });

  it("parseKeyValue: saveKey의 둘째 인자를 다듬고 줄바꿈이 남으면 거절한다", () => {
    expect(parseKeyValue(["api", "  sk-ant-x\"y\\z \n"])).toBe('sk-ant-x"y\\z');
    expect(parseKeyValue(["api", "sk-ant\nrm"])).toBeUndefined();
    expect(parseKeyValue(["api", "   "])).toBeUndefined();
    expect(parseKeyValue(["api", "a".repeat(501)])).toBeUndefined();
    expect(parseKeyValue(["api", 1])).toBeUndefined();
    expect(parseKeyValue(["api"])).toBeUndefined();
  });

  it("parseGeneralPatch: 아는 키만 남기고 타입이 틀리면 거절한다", () => {
    const full = {
      permissionMode: "plan",
      showThinking: false,
      theme: "dark",
      uiLanguage: "en",
      rulebookNames: ["AGENTS.md"],
      holidays: ["2026-12-25"],
    };
    expect(parseGeneralPatch([full])).toStrictEqual(full);
    expect(parseGeneralPatch([{}])).toStrictEqual({});
    expect(parseGeneralPatch([{ showThinking: true, apiKey: "x" }])).toStrictEqual({ showThinking: true });
    for (const bad of [
      { permissionMode: "yolo" },
      { showThinking: "true" },
      { theme: "pink" },
      { uiLanguage: "jp" },
      { rulebookNames: "AGENTS.md" },
      { rulebookNames: [1] },
      { holidays: [null] },
      { showThinking: undefined },
    ]) {
      expect(parseGeneralPatch([bad])).toBeUndefined();
    }
    expect(parseGeneralPatch(["x"])).toBeUndefined();
    expect(parseGeneralPatch([[]])).toBeUndefined();
  });

  it("parsePriceArgs: 모델 이름과 네 칸 0~1000, 또는 null", () => {
    const price = { input: 0, output: 1000, cacheRead: 0.5, cacheWrite: 1 };
    expect(parsePriceArgs(["claude-opus-5.5", price])).toEqual({ model: "claude-opus-5.5", price });
    expect(parsePriceArgs(["m", null])).toEqual({ model: "m", price: null });
    expect(parsePriceArgs(["a".repeat(100), null])?.model).toHaveLength(100);
    expect(parsePriceArgs(["a".repeat(101), null])).toBeUndefined();
    for (const model of ["", "Claude", "a b", "a_b", "a/b", 1]) expect(parsePriceArgs([model, null])).toBeUndefined();
    for (const input of [1000.0001, -1, Number.NaN, Number.POSITIVE_INFINITY, "1", undefined]) {
      expect(parsePriceArgs(["m", { ...price, input }])).toBeUndefined();
    }
    expect(parsePriceArgs(["m"])).toBeUndefined();
    expect(parsePriceArgs(["m", { input: 1 }])).toBeUndefined();
  });

  it("parseShortcutArgs: 바꿀 수 있는 동작과 키 글(또는 null). 키 글의 뜻은 처리기가 본다", () => {
    expect(parseShortcutArgs(["find", "CmdOrCtrl+J"])).toEqual({ action: "find", key: "CmdOrCtrl+J" });
    expect(parseShortcutArgs(["find", "CmdOrCtrl+Q"])).toEqual({ action: "find", key: "CmdOrCtrl+Q" });
    expect(parseShortcutArgs(["cyclePermissionMode", null])).toEqual({ action: "cyclePermissionMode", key: null });
    for (const action of ["quit", "closeWindow", "interrupt", "nope", 1]) {
      expect(parseShortcutArgs([action, "CmdOrCtrl+J"])).toBeUndefined();
    }
    for (const key of [1, undefined, "x".repeat(101)]) {
      expect(parseShortcutArgs(["find", key])).toBeUndefined();
    }
  });

  it("parseAppKeyIdArg: 비어 있지 않은 200자 이하 글", () => {
    expect(parseAppKeyIdArg(["apikey_01abc"])).toBe("apikey_01abc");
    for (const value of ["", "x".repeat(201), 1, undefined]) {
      expect(parseAppKeyIdArg([value])).toBeUndefined();
    }
  });

  it("parseRecordingArg: 불리언만", () => {
    expect(parseRecordingArg([true])).toBe(true);
    expect(parseRecordingArg([false])).toBe(false);
    expect(parseRecordingArg(["true"])).toBeUndefined();
    expect(parseRecordingArg([])).toBeUndefined();
  });

  it("parseSaveRulebookArgs: 글·sha256 버전·force 불리언", () => {
    const version = "a".repeat(64);
    expect(parseSaveRulebookArgs(["# 룰", version, false])).toEqual({ text: "# 룰", baseVersion: version, force: false });
    expect(parseSaveRulebookArgs(["", version, true])).toEqual({ text: "", baseVersion: version, force: true });
    expect(parseSaveRulebookArgs([1, version, false])).toBeUndefined();
    expect(parseSaveRulebookArgs(["x", "v1", false])).toBeUndefined();
    expect(parseSaveRulebookArgs(["x", version, "true"])).toBeUndefined();
    expect(parseSaveRulebookArgs(["x", version])).toBeUndefined();
  });

  it("스킬 호출: id는 절대 경로, 파일은 비지 않은 글", () => {
    const version = "a".repeat(64);
    expect(parseSkillIdArg(["/s/x"])).toBe("/s/x");
    expect(parseSkillIdArg(["s/x"])).toBeUndefined();
    expect(parseSkillIdArg([1])).toBeUndefined();
    expect(parseReadSkillFileArgs(["/s/x", "a.md"])).toEqual({ id: "/s/x", file: "a.md" });
    expect(parseReadSkillFileArgs(["/s/x", ""])).toBeUndefined();
    expect(parseReadSkillFileArgs(["x", "a.md"])).toBeUndefined();
    expect(parseSaveSkillFileArgs(["/s/x", "a.md", "글", version, false])).toEqual({
      id: "/s/x", file: "a.md", text: "글", baseVersion: version, force: false,
    });
    expect(parseSaveSkillFileArgs(["/s/x", "a.md", "글", "v1", false])).toBeUndefined();
    expect(parseSaveSkillFileArgs(["/s/x", "", "글", version, false])).toBeUndefined();
    expect(parseSetSkillEnabledArgs(["/s/x", true])).toEqual({ id: "/s/x", enabled: true });
    expect(parseSetSkillEnabledArgs(["/s/x", "true"])).toBeUndefined();
    expect(parseCreateSkillArgs(["x", "설명"])).toEqual({ name: "x", description: "설명" });
    expect(parseCreateSkillArgs(["x"])).toBeUndefined();
  });

  it("parseManageSection: 관리 창의 화면 이름만", () => {
    expect(parseManageSection(["persona"])).toBe("persona");
    expect(parseManageSection(["harness:mcp"])).toBe("harness:mcp");
    expect(parseManageSection(["settings:shortcuts"])).toBe("settings:shortcuts");
    expect(parseManageSection(["settings"])).toBeUndefined();
    expect(parseManageSection([])).toBeUndefined();
  });
});
