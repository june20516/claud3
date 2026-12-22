import { afterEach, describe, expect, it } from "vitest";

import { slashSuggestions, SLASH_COMMANDS } from "../src/gui/renderer/input/slash.js";
import { en, ko, setLanguage, t, uiText, type MessageKey } from "../src/gui/renderer/messages.js";
import { formatDate } from "../src/gui/renderer/sheets/SessionItem.js";
import { carryCardTitle } from "../src/gui/renderer/chat/state.js";

afterEach(() => setLanguage("ko"));

const holes = (template: string): string[] => (template.match(/\{\w+\}/g) ?? []).sort();
const keys = Object.keys(ko) as MessageKey[];

describe("GUI 문구 사전", () => {
  it("en은 ko와 같은 키를 모두 가진다", () => expect(Object.keys(en).sort()).toEqual(Object.keys(ko).sort()));

  it("자리표시자 이름이 같다", () => {
    for (const key of keys) expect(holes(en[key]), key).toEqual(holes(ko[key]));
  });

  it("영어 문구에 한글이 없고 비어 있지 않다", () => {
    for (const key of keys) {
      expect(en[key], key).not.toMatch(/[가-힣]/);
      expect(en[key], key).not.toBe("");
    }
  });

  it("uiText는 키를 지금 언어로, 글은 그대로 돌려준다", () => {
    setLanguage("en");
    expect(uiText({ key: "queuedImages", vars: { count: 3 } })).toBe("Images: 3");
    expect(uiText("main이 보낸 글")).toBe("main이 보낸 글");
  });

  it("처음은 한국어이고 setLanguage('en') 뒤 t는 영어", () => {
    expect(t("send")).toBe("보내기");
    setLanguage("en");
    expect(t("send")).toBe("Send");
    expect(t("queuedImages", { count: 2 })).toBe("Images: 2");
  });
});

describe("언어를 따르는 화면 글", () => {
  it("슬래시 명령 설명", () => {
    const description = () => slashSuggestions("/help", SLASH_COMMANDS)[0]?.description;
    expect(description()).toBe("도움말");
    setLanguage("en");
    expect(description()).toBe("Help");
  });

  it("날짜 모양", () => {
    const at = Date.parse("2026-12-05T12:00:00.000Z");
    setLanguage("en");
    expect(formatDate(at)).toBe(new Date(at).toLocaleDateString("en-US"));
  });

  it("인수인계 카드 제목에 한국어 조사를 붙이지 않는다", () => {
    setLanguage("en");
    const title = carryCardTitle({ kind: "carryCard", id: "c0", carry: "handoff", fromDisplayName: "유리", text: "" });
    expect(title).toBe("Note from 유리");
  });
});
