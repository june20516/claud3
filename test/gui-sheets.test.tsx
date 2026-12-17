// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { EmptyScreen } from "../src/gui/renderer/chat/EmptyScreen.js";
import { CompactPopover } from "../src/gui/renderer/sheets/CompactPopover.js";
import { ConfirmStop } from "../src/gui/renderer/sheets/ConfirmStop.js";
import { defaultPick, PersonaSheet } from "../src/gui/renderer/sheets/PersonaSheet.js";
import { filterSessions, SessionSheet } from "../src/gui/renderer/sheets/SessionSheet.js";
import type { PersonaCard, SessionCard } from "../src/gui/shared/ipc.js";

afterEach(cleanup);

const persona = (name: string, openInWindow?: number): PersonaCard =>
  ({ name, displayName: name, summary: "요약", color: "#fff", face: "(^_^)", openInWindow });
const session = (id: string, over: Partial<SessionCard> = {}): SessionCard =>
  ({ sessionId: id, title: `제목 ${id}`, lastModified: 1_700_000_000_000, resumable: true, ...over });

describe("defaultPick", () => {
  const list = [persona("a", 1), persona("b"), persona("c")];
  it("here는 지금 인격", () => expect(defaultPick("here", "c", list)).toBe("c"));
  it("newWindow는 열려 있지 않은 첫 인격", () => expect(defaultPick("newWindow", "a", list)).toBe("b"));
  it("모두 열려 있으면 undefined", () => expect(defaultPick("newWindow", "a", [persona("a", 1)])).toBeUndefined());
});

describe("PersonaSheet", () => {
  it("모두 열려 있으면 안내 문구와 새 인격 만들기", () => {
    const onCreate = vi.fn();
    render(<PersonaSheet mode="newWindow" current="a" personas={[persona("a", 1)]} onPick={vi.fn()} onCreate={onCreate} onClose={vi.fn()} />);
    expect(screen.getByText("모든 인격이 다른 창에서 대화 중이에요")).toBeTruthy();
    fireEvent.click(screen.getByText("새 인격 만들기"));
    expect(onCreate).toHaveBeenCalled();
  });
  it("다른 창 카드는 배지가 있고 그대로 onPick", () => {
    const onPick = vi.fn();
    render(<PersonaSheet mode="here" current="b" personas={[persona("a", 2), persona("b")]} onPick={onPick} onCreate={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByText("다른 창에서 대화 중")).toBeTruthy();
    fireEvent.click(screen.getByText("a"));
    expect(onPick).toHaveBeenCalledWith("a");
  });
});

describe("filterSessions", () => {
  const list = [session("1", { title: "Hello World", persona: "a" }), session("2", { title: "다른", persona: "b" })];
  it("제목 부분 일치(대소문자 무시)", () => expect(filterSessions(list, "hello").map((s) => s.sessionId)).toEqual(["1"]));
  it("인격 필터", () => expect(filterSessions(list, "", "b").map((s) => s.sessionId)).toEqual(["2"]));
});

describe("SessionSheet", () => {
  const setup = (sessions: SessionCard[], personas: PersonaCard[] = [], migrating = false) => {
    const onOpen = vi.fn();
    render(<SessionSheet sessions={sessions} personas={personas} migrating={migrating} onOpen={onOpen} onClose={vi.fn()} />);
    return onOpen;
  };
  it("이어갈 수 없는 항목은 이유를 보이고 클릭해도 열지 않는다", () => {
    const onOpen = setup([session("x", { resumable: false, reason: "기록이 없어요" })]);
    expect(screen.getByText("기록이 없어요")).toBeTruthy();
    fireEvent.click(screen.getByText("제목 x"));
    expect(onOpen).not.toHaveBeenCalled();
  });
  it("⌘Enter는 새 창, Enter는 그 자리, ↓로 이동", () => {
    const onOpen = setup([session("1"), session("2")]);
    const sheet = screen.getByTestId("session-sheet");
    fireEvent.keyDown(sheet, { key: "ArrowDown" });
    fireEvent.keyDown(sheet, { key: "Enter", metaKey: true });
    expect(onOpen).toHaveBeenLastCalledWith("2", true);
    fireEvent.keyDown(sheet, { key: "Enter" });
    expect(onOpen).toHaveBeenLastCalledWith("2", false);
  });
  it("그 세션 인격이 열려 있으면 ⌘Enter도 열기와 같다", () => {
    const onOpen = setup([session("1", { persona: "a" })], [persona("a", 3)]);
    fireEvent.keyDown(screen.getByTestId("session-sheet"), { key: "Enter", metaKey: true });
    expect(onOpen).toHaveBeenCalledWith("1", false);
  });
  it("옮기기 중 문구", () => {
    setup([], [], true);
    expect(screen.getByText("이전 대화를 옮기는 중이에요")).toBeTruthy();
  });
});

describe("EmptyScreen", () => {
  const props = { migrating: false, onOpen: vi.fn(), onShowAll: vi.fn(), onNewConversation: vi.fn(), onCreatePersona: vi.fn() };
  it("9개를 받으면 8개만 보인다", () => {
    const nine = Array.from({ length: 9 }, (_, i) => session(String(i)));
    render(<EmptyScreen {...props} sessions={nine} />);
    expect(screen.getAllByText(/^제목 /)).toHaveLength(8);
  });
  it("0개면 첫 대화 문구와 버튼", () => {
    render(<EmptyScreen {...props} sessions={[]} />);
    expect(screen.getByText("이 프로젝트의 첫 대화예요")).toBeTruthy();
    expect(screen.getByText("새 대화…")).toBeTruthy();
    expect(screen.getByText("새 인격 만들기")).toBeTruthy();
  });
});

describe("ConfirmStop·CompactPopover", () => {
  it("멈추고 시작 / 취소", () => {
    const onConfirm = vi.fn(); const onCancel = vi.fn();
    render(<ConfirmStop onConfirm={onConfirm} onCancel={onCancel} />);
    fireEvent.click(screen.getByText("멈추고 시작"));
    fireEvent.click(screen.getByText("취소"));
    expect(onConfirm).toHaveBeenCalled(); expect(onCancel).toHaveBeenCalled();
  });
  it("busy면 압축 비활성과 안내", () => {
    render(<CompactPopover busy={true} onCompact={vi.fn()} onClose={vi.fn()} />);
    expect((screen.getByText("압축") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("응답이 끝난 뒤에 압축할 수 있어요")).toBeTruthy();
  });
  it("지시를 넘겨 압축", () => {
    const onCompact = vi.fn();
    render(<CompactPopover busy={false} onCompact={onCompact} onClose={vi.fn()} />);
    fireEvent.change(screen.getByPlaceholderText("압축 지시(선택)"), { target: { value: "요약 위주" } });
    fireEvent.click(screen.getByText("압축"));
    expect(onCompact).toHaveBeenCalledWith("요약 위주");
  });
});
