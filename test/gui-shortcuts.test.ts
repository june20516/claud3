import { describe, expect, it } from "vitest";
import {
  effectiveShortcuts,
  findConflict,
  formatAccelerator,
  matchesKey,
  parseAccelerator,
  RESERVED_KEYS,
  SHORTCUT_ACTIONS,
  validateAccelerator,
  type KeyEventLike,
} from "../src/gui/shared/shortcuts.js";

function ev(part: Partial<KeyEventLike> & { code: string; key: string }): KeyEventLike {
  return { metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...part };
}

describe("단축키 표", () => {
  it("spec의 기본 키·고정 여부·받는 곳을 담는다", () => {
    expect(SHORTCUT_ACTIONS.map((s) => [s.action, s.defaultKey])).toEqual([
      ["newConversation", "CmdOrCtrl+N"],
      ["newWindow", "Shift+CmdOrCtrl+N"],
      ["openProject", "CmdOrCtrl+O"],
      ["openSessions", "CmdOrCtrl+K"],
      ["openManage", "CmdOrCtrl+,"],
      ["closeWindow", "CmdOrCtrl+W"],
      ["quit", "CmdOrCtrl+Q"],
      ["togglePersonaPanel", "CmdOrCtrl+B"],
      ["toggleSidePanel", "Alt+CmdOrCtrl+B"],
      ["find", "CmdOrCtrl+F"],
      ["focusInput", "CmdOrCtrl+L"],
      ["interrupt", "Escape"],
      ["zoomIn", "CmdOrCtrl+Plus"],
      ["zoomOut", "CmdOrCtrl+-"],
      ["zoomReset", "CmdOrCtrl+0"],
      ["cyclePermissionMode", "Shift+Tab"],
    ]);
    expect(SHORTCUT_ACTIONS.filter((s) => s.fixed).map((s) => s.action)).toEqual(["closeWindow", "quit", "interrupt"]);
    expect(SHORTCUT_ACTIONS.filter((s) => s.handledBy === "renderer").map((s) => s.action)).toEqual([
      "interrupt",
      "cyclePermissionMode",
    ]);
  });

  it("고정 동작 키와 편집 키, 메뉴 역할 키는 금지 키다", () => {
    expect([...RESERVED_KEYS].sort()).toEqual(
      [
        "CmdOrCtrl+W",
        "CmdOrCtrl+Q",
        "Escape",
        "CmdOrCtrl+C",
        "CmdOrCtrl+V",
        "CmdOrCtrl+X",
        "CmdOrCtrl+A",
        "CmdOrCtrl+Z",
        "Shift+CmdOrCtrl+Z",
        "CmdOrCtrl+H",
        "Alt+CmdOrCtrl+H",
        "CmdOrCtrl+M",
      ].sort(),
    );
  });
});

describe("parseAccelerator", () => {
  it("수정키와 일반 키를 키 글로 바꾼다", () => {
    expect(parseAccelerator(ev({ code: "KeyG", key: "g", metaKey: true }))).toEqual({ key: "CmdOrCtrl+G" });
    expect(parseAccelerator(ev({ code: "KeyN", key: "N", metaKey: true, shiftKey: true }))).toEqual({
      key: "Shift+CmdOrCtrl+N",
    });
    expect(parseAccelerator(ev({ code: "Digit1", key: "1", ctrlKey: true, altKey: true }))).toEqual({
      key: "Alt+Ctrl+1",
    });
    expect(parseAccelerator(ev({ code: "Comma", key: ",", metaKey: true }))).toEqual({ key: "CmdOrCtrl+," });
    expect(parseAccelerator(ev({ code: "PageUp", key: "PageUp", metaKey: true }))).toEqual({ key: "CmdOrCtrl+PageUp" });
  });

  it.each([
    ["Enter", { metaKey: true }],
    ["Enter", { ctrlKey: true }],
    ["Enter", { altKey: true }],
    ["Enter", { shiftKey: true }],
    ["Enter", {}],
    ["ArrowUp", { metaKey: true }],
    ["ArrowDown", { altKey: true }],
    ["Escape", { metaKey: true }],
    ["ArrowLeft", { metaKey: true }],
    ["ArrowRight", { altKey: true }],
    ["Home", { metaKey: true }],
    ["End", { shiftKey: true, metaKey: true }],
    ["Backspace", { altKey: true }],
    ["Delete", { metaKey: true }],
  ])("입력창이 먼저 처리하는 키 %s %j는 거절한다", (code, modifiers) => {
    expect(parseAccelerator(ev({ code, key: code, ...modifiers }))).toEqual({ reject: "reserved" });
  });

  it("+를 치면 Shift 없이 Plus로 적는다", () => {
    expect(parseAccelerator(ev({ code: "Equal", key: "+", metaKey: true, shiftKey: true }))).toEqual({
      key: "CmdOrCtrl+Plus",
    });
  });

  it("⇧만 붙은 키는 ⇧Tab만 받는다", () => {
    expect(parseAccelerator(ev({ code: "KeyA", key: "A", shiftKey: true }))).toEqual({ reject: "needsModifier" });
    expect(parseAccelerator(ev({ code: "KeyA", key: "a" }))).toEqual({ reject: "needsModifier" });
    expect(parseAccelerator(ev({ code: "Tab", key: "Tab", shiftKey: true }))).toEqual({ key: "Shift+Tab" });
  });

  it("메뉴 역할 키(숨기기·다른 앱 숨기기·최소화)는 거절한다", () => {
    expect(parseAccelerator(ev({ code: "KeyH", key: "h", metaKey: true }))).toEqual({ reject: "reserved" });
    expect(parseAccelerator(ev({ code: "KeyH", key: "˙", metaKey: true, altKey: true }))).toEqual({ reject: "reserved" });
    expect(parseAccelerator(ev({ code: "KeyM", key: "m", metaKey: true }))).toEqual({ reject: "reserved" });
  });

  it("금지 키는 거절한다", () => {
    expect(parseAccelerator(ev({ code: "KeyQ", key: "q", metaKey: true }))).toEqual({ reject: "reserved" });
    expect(parseAccelerator(ev({ code: "Escape", key: "Escape" }))).toEqual({ reject: "reserved" });
    expect(parseAccelerator(ev({ code: "KeyZ", key: "z", metaKey: true, shiftKey: true }))).toEqual({
      reject: "reserved",
    });
  });

  it("수정키만 누르거나 조합 중이면 무시한다", () => {
    expect(parseAccelerator(ev({ code: "MetaLeft", key: "Meta", metaKey: true }))).toEqual({ ignore: true });
    expect(parseAccelerator(ev({ code: "ShiftRight", key: "Shift", shiftKey: true }))).toEqual({ ignore: true });
    expect(parseAccelerator(ev({ code: "KeyK", key: "Process", metaKey: true, isComposing: true }))).toEqual({
      ignore: true,
    });
    expect(parseAccelerator(ev({ code: "KeyK", key: "Process", metaKey: true }))).toEqual({ ignore: true });
    expect(parseAccelerator(ev({ code: "KeyK", key: "k", metaKey: true, isComposing: true }))).toEqual({
      ignore: true,
    });
  });
});

describe("formatAccelerator", () => {
  it("macOS 기호로 보인다", () => {
    expect(formatAccelerator("Shift+CmdOrCtrl+N")).toBe("⇧⌘N");
    expect(formatAccelerator("Alt+CmdOrCtrl+B")).toBe("⌥⌘B");
    expect(formatAccelerator("Shift+Alt+CmdOrCtrl+Ctrl+K")).toBe("⌃⌥⇧⌘K");
    expect(formatAccelerator("Escape")).toBe("Esc");
    expect(formatAccelerator("Shift+Tab")).toBe("⇧Tab");
    expect(formatAccelerator("CmdOrCtrl+Plus")).toBe("⌘+");
    expect(formatAccelerator("CmdOrCtrl+-")).toBe("⌘−");
    expect(formatAccelerator("")).toBe("");
  });
});

describe("effectiveShortcuts", () => {
  it("바꾼 키를 덮고, 모르는 동작과 고정 동작은 무시하며, 빈 글은 해제다", () => {
    const table = effectiveShortcuts({
      find: "CmdOrCtrl+G",
      quit: "CmdOrCtrl+X",
      focusInput: "",
      zzz: "CmdOrCtrl+J",
    });
    expect(table).toMatchObject({ find: "CmdOrCtrl+G", quit: "CmdOrCtrl+Q", focusInput: "" });
    expect(Object.keys(table)).toHaveLength(SHORTCUT_ACTIONS.length);
  });

  it("읽을 수 없는 값은 버리고 기본 키를 쓴다", () => {
    const unreadable = ["hello", "CmdOrCtrl+", "CmdOrCtrl+Nope", "G", "Shift+G", "CmdOrCtrl+Q", "Alt+Alt+G"];
    for (const value of unreadable) {
      expect(effectiveShortcuts({ find: value }).find, value).toBe("CmdOrCtrl+F");
    }
  });

  it("수정키 순서가 달라도 정해진 순서로 맞춘다", () => {
    expect(effectiveShortcuts({ find: "CmdOrCtrl+Shift+G" }).find).toBe("Shift+CmdOrCtrl+G");
  });
});

describe("findConflict", () => {
  it("같은 키를 쓰는 다른 동작을 찾는다", () => {
    expect(findConflict(effectiveShortcuts(), "find", "CmdOrCtrl+K")).toBe("openSessions");
    expect(findConflict(effectiveShortcuts(), "find", "CmdOrCtrl+F")).toBeUndefined();
  });

  it("=와 Plus는 같은 키로 본다", () => {
    expect(findConflict(effectiveShortcuts(), "find", "CmdOrCtrl+=")).toBe("zoomIn");
    expect(findConflict(effectiveShortcuts({ zoomIn: "CmdOrCtrl+=" }), "find", "CmdOrCtrl+Plus")).toBe("zoomIn");
  });

  it("해제한 키끼리는 겹치지 않는다", () => {
    expect(findConflict(effectiveShortcuts({ focusInput: "" }), "find", "")).toBeUndefined();
  });
});

describe("matchesKey", () => {
  it("누른 키가 키 글과 같은지 본다", () => {
    const shiftTab = ev({ code: "Tab", key: "Tab", shiftKey: true });
    expect(matchesKey("Shift+Tab", shiftTab)).toBe(true);
    expect(matchesKey("Shift+Tab", { ...shiftTab, metaKey: true })).toBe(false);
    expect(matchesKey("Escape", ev({ code: "Escape", key: "Escape" }))).toBe(true);
    expect(matchesKey("Escape", ev({ code: "Escape", key: "Escape", isComposing: true }))).toBe(false);
    expect(matchesKey("", shiftTab)).toBe(false);
  });
});

describe("validateAccelerator", () => {
  it("수정키 순서를 맞춘 키 글을 돌려준다", () => {
    expect(validateAccelerator("CmdOrCtrl+Shift+J")).toEqual({ key: "Shift+CmdOrCtrl+J" });
    expect(validateAccelerator("CmdOrCtrl+Plus")).toEqual({ key: "CmdOrCtrl+Plus" });
    expect(validateAccelerator("Shift+Tab")).toEqual({ key: "Shift+Tab" });
  });

  it("예약 키는 reserved", () => {
    for (const key of ["CmdOrCtrl+Q", "CmdOrCtrl+W", "Escape", "CmdOrCtrl+C", "Shift+CmdOrCtrl+Z", "CmdOrCtrl+Shift+Z"]) {
      expect(validateAccelerator(key)).toEqual({ reject: "reserved" });
    }
  });

  it("수정키가 없거나 ⇧만 붙은 글자는 needsModifier", () => {
    expect(validateAccelerator("J")).toEqual({ reject: "needsModifier" });
    expect(validateAccelerator("Shift+J")).toEqual({ reject: "needsModifier" });
  });

  it("읽을 수 없는 글은 invalid", () => {
    for (const key of ["", "CmdOrCtrl+", "Hyper+J", "CmdOrCtrl+CmdOrCtrl+J", "CmdOrCtrl+Nope", "+"]) {
      expect(validateAccelerator(key)).toEqual({ reject: "invalid" });
    }
  });
});
