import { describe, expect, it } from "vitest";
import { resolveUiLanguage } from "../src/gui/main/language.js";
import { uiSettings } from "../src/gui/main/uiSettings.js";
import { effectiveShortcuts } from "../src/gui/shared/shortcuts.js";

describe("resolveUiLanguage", () => {
  it("system은 운영체제 첫 언어가 ko로 시작하면 한국어, 아니면 English", () => {
    expect(resolveUiLanguage("system", ["ko-KR"])).toBe("ko");
    expect(resolveUiLanguage("system", ["ko"])).toBe("ko");
    expect(resolveUiLanguage("system", ["en-US", "ko-KR"])).toBe("en");
    expect(resolveUiLanguage("system", ["ja-JP"])).toBe("en");
  });

  it("운영체제 언어를 모르면 한국어", () => {
    expect(resolveUiLanguage("system", [])).toBe("ko");
  });

  it("고른 언어는 운영체제 언어와 상관없이 그대로", () => {
    expect(resolveUiLanguage("en", ["ko-KR"])).toBe("en");
    expect(resolveUiLanguage("ko", ["en-US"])).toBe("ko");
  });
});

describe("uiSettings", () => {
  it("빈 설정이면 혼잣말 켬·시스템 언어·기본 단축키", () => {
    expect(uiSettings({}, ["en-US"])).toEqual({ showThinking: true, language: "en", shortcuts: effectiveShortcuts() });
  });

  it("저장된 혼잣말·언어·단축키를 쓴다", () => {
    const settings = uiSettings({ showThinking: false, uiLanguage: "ko", shortcuts: { find: "CmdOrCtrl+G" } }, ["en-US"]);
    expect(settings).toEqual({
      showThinking: false,
      language: "ko",
      shortcuts: effectiveShortcuts({ find: "CmdOrCtrl+G" }),
    });
    expect(settings.shortcuts.find).toBe("CmdOrCtrl+G");
  });
});
