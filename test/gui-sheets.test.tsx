// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CarryFailedSheet } from "../src/gui/renderer/sheets/CarryFailedSheet.js";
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
    expect(onPick).toHaveBeenCalledWith("a", false);
  });
});

describe("PersonaSheet 이 창의 인격", () => {
  it("here 모드에서 이 창이 쓰는 인격에는 다른 창 배지를 붙이지 않는다", () => {
    render(<PersonaSheet mode="here" current="a" windowId={1} personas={[persona("a", 1), persona("b", 2)]} onPick={vi.fn()} onCreate={vi.fn()} onClose={vi.fn()} />);
    const own = screen.getByText("a").closest("button") as HTMLButtonElement;
    expect(own.textContent).not.toContain("다른 창에서 대화 중");
    expect(screen.getAllByText("다른 창에서 대화 중")).toHaveLength(1);
  });
});

describe("PersonaSheet 이어받기 토글", () => {
  const sheet = (mode: "here" | "newWindow", enabled: boolean) => {
    const onPick = vi.fn();
    render(<PersonaSheet mode={mode} current="a" personas={[persona("yuri")]} carry={{ enabled }} onPick={onPick} onCreate={vi.fn()} onClose={vi.fn()} />);
    return onPick;
  };
  const toggle = () => screen.getByRole("checkbox", { name: "지금 대화 이어받기" }) as HTMLInputElement;

  it("기본은 꺼짐이고 켜고 고르면 carry를 함께 넘긴다", () => {
    const onPick = sheet("here", true);
    expect(toggle().checked).toBe(false);
    fireEvent.click(toggle());
    fireEvent.click(screen.getByText("yuri"));
    expect(onPick).toHaveBeenCalledWith("yuri", true);
  });
  it("enabled가 거짓이면 비활성", () => {
    sheet("here", false);
    expect(toggle().disabled).toBe(true);
  });
  it("새 창 모드에는 없다", () => {
    sheet("newWindow", true);
    expect(screen.queryByRole("checkbox")).toBeNull();
  });
});

describe("PersonaSheet continueWith", () => {
  const sheet = (personas: PersonaCard[]) => {
    const onPick = vi.fn();
    render(<PersonaSheet mode="continueWith" current="a" windowId={1} personas={personas} carry={{ enabled: true }} onPick={onPick} onCreate={vi.fn()} onClose={vi.fn()} />);
    return onPick;
  };
  it("지금 인격은 빼고, 토글과 새 인격 만들기가 없다", () => {
    sheet([persona("a", 1), persona("b")]);
    expect(screen.queryByText("a")).toBeNull();
    expect(screen.getByText("b")).toBeTruthy();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByText("새 인격 만들기")).toBeNull();
  });
  it("고를 인격이 없으면 모두 바쁨 문구 대신 빈 목록 문구", () => {
    sheet([persona("a", 1)]);
    expect(screen.queryByText("모든 인격이 다른 창에서 대화 중이에요")).toBeNull();
    expect(screen.getByText("이어갈 다른 인격이 없어요")).toBeTruthy();
  });
  it("다른 창 인격은 비활성, 이 창 인격은 고를 수 있다", () => {
    const onPick = sheet([persona("b", 2), persona("c", 1)]);
    const busy = screen.getByText("b").closest("button") as HTMLButtonElement;
    expect(busy.disabled).toBe(true);
    expect(screen.getByText("다른 창에서 대화 중")).toBeTruthy();
    fireEvent.click(screen.getByText("c"));
    expect(onPick).toHaveBeenCalledWith("c", false);
  });
});

describe("CarryFailedSheet", () => {
  it.each([
    ["summary", "요약하지 못했어요", "요약 없이 새 세션"],
    ["handoff", "인수인계를 쓰지 못했어요", "이어받지 않고 새 세션"],
  ] as const)("%s: 제목과 세 버튼", (kind, title, fresh) => {
    const onChoose = vi.fn();
    render(<CarryFailedSheet kind={kind} onChoose={onChoose} />);
    expect(screen.getByRole("alertdialog", { name: title })).toBeTruthy();
    fireEvent.click(screen.getByText("다시 시도"));
    fireEvent.click(screen.getByText(fresh));
    fireEvent.click(screen.getByText("취소"));
    expect(onChoose.mock.calls).toEqual([["retry"], ["fresh"], ["cancel"]]);
  });
  it("입력창에 쓰는 중이면 포커스를 가져오지 않는다", () => {
    const typing = document.createElement("textarea");
    document.body.append(typing);
    typing.focus();
    render(<CarryFailedSheet kind="summary" onChoose={vi.fn()} />);
    expect(document.activeElement).toBe(typing);
    typing.remove();
  });
  it("쓰는 중이 아니면 취소에 포커스를 둔다", () => {
    render(<CarryFailedSheet kind="summary" onChoose={vi.fn()} />);
    expect(document.activeElement).toBe(screen.getByText("취소"));
  });
  it("Esc는 취소", () => {
    const onChoose = vi.fn();
    render(<CarryFailedSheet kind="summary" onChoose={onChoose} />);
    fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Escape" });
    expect(onChoose).toHaveBeenCalledWith("cancel");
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
    render(<SessionSheet sessions={sessions} personas={personas} migrating={migrating} onOpen={onOpen} onContinueWith={vi.fn()} onClose={vi.fn()} />);
    return onOpen;
  };
  it("이어갈 수 없는 항목은 이유를 보이고 클릭해도 열지 않는다", () => {
    const onOpen = setup([session("x", { resumable: false, reason: "기록이 없어요" })]);
    expect(screen.getByText("기록이 없어요")).toBeTruthy();
    fireEvent.click(screen.getByText("제목 x"));
    expect(onOpen).not.toHaveBeenCalled();
  });
  it("이어갈 수 없는 항목에는 더 보기 메뉴가 없다", () => {
    setup([session("x", { resumable: false }), session("y")]);
    expect(screen.getAllByRole("button", { name: "더 보기" })).toHaveLength(1);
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

describe("수정 라운드 1", () => {
  it("(1) 한글 조합 확정 Enter는 세션을 열지 않는다", () => {
    const onOpen = vi.fn();
    render(<SessionSheet sessions={[session("1")]} personas={[]} migrating={false} onOpen={onOpen} onContinueWith={vi.fn()} onClose={vi.fn()} />);
    fireEvent.keyDown(screen.getByPlaceholderText("제목 검색"), { key: "Enter", isComposing: true });
    fireEvent.keyDown(screen.getByPlaceholderText("제목 검색"), { key: "Enter", keyCode: 229 });
    expect(onOpen).not.toHaveBeenCalled();
  });
  it("(1) 조합 중 Esc는 닫지 않는다(PersonaSheet·CompactPopover)", () => {
    const onClose = vi.fn();
    render(<PersonaSheet mode="here" current="a" personas={[persona("a")]} onPick={vi.fn()} onCreate={vi.fn()} onClose={onClose} />);
    fireEvent.keyDown(screen.getByTestId("persona-sheet"), { key: "Escape", isComposing: true });
    expect(onClose).not.toHaveBeenCalled();
    cleanup();
    render(<CompactPopover busy={false} onCompact={vi.fn()} onClose={onClose} />);
    fireEvent.keyDown(screen.getByPlaceholderText("압축 지시(선택)"), { key: "Escape", isComposing: true });
    expect(onClose).not.toHaveBeenCalled();
  });
  it("(2)(3) 닫기 버튼에서 Enter는 세션을 열지 않고 select의 화살표는 막지 않는다", () => {
    const onOpen = vi.fn(); const onClose = vi.fn();
    render(<SessionSheet sessions={[session("1")]} personas={[persona("a")]} migrating={false} onOpen={onOpen} onContinueWith={vi.fn()} onClose={onClose} />);
    fireEvent.keyDown(screen.getByText("닫기"), { key: "Enter" });
    expect(onOpen).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("닫기"));
    expect(onClose).toHaveBeenCalled();
    const notPrevented = fireEvent.keyDown(screen.getByLabelText("모든 인격"), { key: "ArrowDown" });
    expect(notPrevented).toBe(true);
  });
  it("(6) Esc로 닫고, 검색·인격 select가 목록을 거르고, 이어갈 수 없으면 Enter도 막힌다", () => {
    const onOpen = vi.fn(); const onClose = vi.fn();
    const list = [session("1", { title: "사과", persona: "a" }), session("2", { title: "배", persona: "b" }), session("3", { title: "바나나", resumable: false, reason: "없음" })];
    render(<SessionSheet sessions={list} personas={[persona("a"), persona("b")]} migrating={false} onOpen={onOpen} onContinueWith={vi.fn()} onClose={onClose} />);
    const sheet = screen.getByTestId("session-sheet");
    fireEvent.keyDown(sheet, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
    fireEvent.change(screen.getByPlaceholderText("제목 검색"), { target: { value: "사" } });
    expect(screen.queryByText("배")).toBeNull();
    fireEvent.change(screen.getByPlaceholderText("제목 검색"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("모든 인격"), { target: { value: "b" } });
    expect(screen.queryByText("사과")).toBeNull();
    expect(screen.getByText("배")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("모든 인격"), { target: { value: "" } });
    fireEvent.keyDown(sheet, { key: "ArrowDown" });
    fireEvent.keyDown(sheet, { key: "ArrowDown" });
    fireEvent.keyDown(sheet, { key: "Enter" });
    expect(onOpen).not.toHaveBeenCalled();
  });
  it("(4) CompactPopover: 마운트 시 포커스, busy에서도 Esc, 빈 지시는 undefined", () => {
    const onClose = vi.fn(); const onCompact = vi.fn();
    render(<CompactPopover busy={true} onCompact={onCompact} onClose={onClose} />);
    const dialog = screen.getByRole("dialog");
    expect(document.activeElement).toBe(dialog);
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
    cleanup();
    render(<CompactPopover busy={false} onCompact={onCompact} onClose={onClose} />);
    fireEvent.change(screen.getByPlaceholderText("압축 지시(선택)"), { target: { value: "  " } });
    fireEvent.click(screen.getByText("압축"));
    expect(onCompact).toHaveBeenCalledWith(undefined);
  });
  it("(5) EmptyScreen: 이어갈 수 없는 항목은 이유를 보이고 열지 않으며 다른 창 배지를 보인다", () => {
    const onOpen = vi.fn();
    const list = [session("x", { resumable: false, reason: "기록이 없어요" }), session("y", { openInWindow: 2 })];
    render(<EmptyScreen sessions={list} migrating={false} onOpen={onOpen} onShowAll={vi.fn()} onNewConversation={vi.fn()} onCreatePersona={vi.fn()} />);
    expect(screen.getByText("기록이 없어요")).toBeTruthy();
    expect(screen.getByText("다른 창에서 대화 중")).toBeTruthy();
    fireEvent.click(screen.getByText("제목 x"));
    expect(onOpen).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("제목 y"));
    expect(onOpen).toHaveBeenCalledWith("y");
  });
  it("(7) PersonaSheet Esc 닫기, ConfirmStop Esc 취소와 취소 버튼 초기 포커스", () => {
    const onClose = vi.fn();
    render(<PersonaSheet mode="here" current="a" personas={[persona("a")]} onPick={vi.fn()} onCreate={vi.fn()} onClose={onClose} />);
    fireEvent.keyDown(screen.getByTestId("persona-sheet"), { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
    cleanup();
    const onCancel = vi.fn();
    render(<ConfirmStop onConfirm={vi.fn()} onCancel={onCancel} />);
    expect(document.activeElement).toBe(screen.getByText("취소"));
    fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Escape" });
    expect(onCancel).toHaveBeenCalled();
  });
});
