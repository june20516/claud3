// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ChatWindow } from "../src/gui/renderer/chat/ChatWindow.js";
import { setLanguage, t } from "../src/gui/renderer/messages.js";
import { CostTab, formatTokens } from "../src/gui/renderer/side/CostTab.js";
import { StartingCreditSheet, type SaveCreditResult } from "../src/gui/renderer/side/StartingCreditSheet.js";
import { defaultPanels, type AppApi, type CostDetail, type MainToRenderer, type WindowState } from "../src/gui/shared/ipc.js";
import { fakeManageApi } from "./fakeManageApi.js";
import type { HarnessEvent } from "../src/harness/events.js";

afterEach(cleanup);

const AT = "2026-12-17T05:07:00.000Z";

/** 테스트가 도는 곳의 지역 시각으로 "HH:MM" */
function hhmm(iso: string): string {
  const date = new Date(iso);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

const detail = (over: Partial<CostDetail> = {}): CostDetail => ({
  sessionUsd: 0.42,
  today: { usd: 3.1 },
  month: { usd: 12 },
  startingCreditUsd: 100,
  remainingUsd: 81.2,
  remainingConfirmed: false,
  syncState: "disabled",
  startedOn: "2026-12-01",
  rows: [],
  readFailed: false,
  ...over,
});

type CostApi = Pick<AppApi, "costDetail" | "setStartingCredit" | "openManage">;

function costApi(over: Partial<CostApi> = {}): CostApi {
  return {
    costDetail: vi.fn(async () => detail()),
    setStartingCredit: vi.fn(async () => ({ ok: true as const })),
    openManage: vi.fn(async () => {}),
    ...over,
  };
}

async function renderTab(api: CostApi, refreshKey = 0) {
  const view = render(<CostTab api={api} refreshKey={refreshKey} />);
  await act(async () => {});
  return view;
}

describe("formatTokens", () => {
  it("터미널 formatTokenCount와 같은 모양", () => {
    expect(formatTokens(999)).toBe("999");
    expect(formatTokens(12_345)).toBe("12.3k");
    expect(formatTokens(150_000)).toBe("150k");
  });
});

describe("CostTab", () => {
  it("열면 costDetail을 부르고 이 세션·오늘·이번 달 세 줄을 보인다", async () => {
    const api = costApi();
    await renderTab(api);
    expect(api.costDetail).toHaveBeenCalledTimes(1);
    expect(screen.getByText("이 세션 ≈ $0.42")).toBeTruthy();
    expect(screen.getByText("오늘 ≈ $3.10")).toBeTruthy();
    expect(screen.getByText("이번 달 ≈ $12.00")).toBeTruthy();
  });

  it("확정과 추정이 함께면 확정(기준 시각까지) + ≈, 추정이 0이면 $만, 세션은 늘 ≈", async () => {
    await renderTab(costApi({ costDetail: vi.fn(async () => detail({
      syncState: "ok",
      today: { usd: 3.1, confirmedUsd: 3, estimatedUsd: 0.1, confirmedUntil: AT },
      month: { usd: 12, confirmedUsd: 12, estimatedUsd: 0, confirmedUntil: AT },
    })) }));
    const date = new Date(AT);
    const until = `${date.getMonth() + 1}/${date.getDate()} ${hhmm(AT)}`;
    expect(screen.getByText(`오늘 확정 $3.00 (${until}까지) + ≈ $0.10`)).toBeTruthy();
    expect(screen.getByText("이번 달 $12.00")).toBeTruthy();
    expect(screen.getByText("이 세션 ≈ $0.42")).toBeTruthy();
  });

  it("기준 시각이 오늘이면 날짜 없이 시각만", async () => {
    const now = new Date().toISOString();
    await renderTab(costApi({ costDetail: vi.fn(async () => detail({
      today: { usd: 1.5, confirmedUsd: 1, estimatedUsd: 0.5, confirmedUntil: now },
    })) }));
    expect(screen.getByText(`오늘 확정 $1.00 (${hhmm(now)}까지) + ≈ $0.50`)).toBeTruthy();
  });

  it("잔액에 확정을 반영했으면 ≈ 없이 보인다", async () => {
    await renderTab(costApi({ costDetail: vi.fn(async () => detail({ remainingConfirmed: true })) }));
    expect(screen.getByText("$81.20 남음 (시작 $100, 12월 1일부터)")).toBeTruthy();
  });

  it.each([
    ["disabled", "확정 금액 동기화 · Admin 키 필요", "settings:keys"],
    ["needsKeyChoice", "앱 키 선택 필요", "settings:keys"],
    ["failed", "동기화 실패", "settings:cost"],
  ] as const)("syncState %s면 안내와 설정 링크", async (syncState, notice, section) => {
    const api = costApi({ costDetail: vi.fn(async () => detail({ syncState })) });
    await renderTab(api);
    expect(screen.getByText(notice)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "설정" }));
    expect(api.openManage).toHaveBeenCalledWith(section);
  });

  it("설정 창을 열지 못하면 알린다", async () => {
    const api = costApi({ openManage: vi.fn(async () => { throw new Error("x"); }) });
    await renderTab(api);
    expect(screen.queryByText("설정 창 열기 실패")).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "설정" })); });
    expect(screen.getByText("설정 창 열기 실패")).toBeTruthy();
  });

  it("syncState ok면 동기화 안내가 없다", async () => {
    await renderTab(costApi({ costDetail: vi.fn(async () => detail({ syncState: "ok" })) }));
    expect(screen.queryByRole("button", { name: "설정" })).toBeNull();
  });

  it("잔액은 시작 금액·시작 날짜와 함께, 날짜가 없으면 시작 날짜 모름", async () => {
    await renderTab(costApi());
    expect(screen.getByText("≈ $81.20 남음 (시작 $100, 12월 1일부터)")).toBeTruthy();
    cleanup();
    await renderTab(costApi({ costDetail: vi.fn(async () => detail({ startedOn: undefined, startingCreditUsd: 20.5 })) }));
    expect(screen.getByText("≈ $81.20 남음 (시작 $20.50, 시작 날짜 모름)")).toBeTruthy();
  });

  it("기록을 읽지 못했으면 위에 알린다", async () => {
    await renderTab(costApi({ costDetail: vi.fn(async () => detail({ readFailed: true })) }));
    expect(screen.getByText("기록을 읽지 못했어요 — 금액이 실제보다 적게 보일 수 있어요")).toBeTruthy();
    cleanup();
    await renderTab(costApi());
    expect(screen.queryByText("기록을 읽지 못했어요 — 금액이 실제보다 적게 보일 수 있어요")).toBeNull();
  });

  it("턴이 없으면 목록 자리에 아직 없어요", async () => {
    await renderTab(costApi());
    expect(within(screen.getByTestId("cost-turns")).getByText(t("sideEmpty"))).toBeTruthy();
  });

  it("턴 줄은 시각·모델·보낸·받은 토큰·금액", async () => {
    const rows: CostDetail["rows"] = [{
      at: AT,
      models: [{ model: "claude-opus-5-5", sent: 12_345, received: 1_200, usd: 0.1 }],
      usd: 0.1,
    }];
    await renderTab(costApi({ costDetail: vi.fn(async () => detail({ rows })) }));
    const row = screen.getByTestId("cost-turn");
    expect(within(row).getByText(hhmm(AT))).toBeTruthy();
    expect(within(row).getByText("claude-opus-5-5")).toBeTruthy();
    expect(within(row).getByText("보냄 12.3k")).toBeTruthy();
    expect(within(row).getByText("받음 1.2k")).toBeTruthy();
    expect(within(row).getByText("≈ $0.10")).toBeTruthy();
    expect(row.getAttribute("title")).toBeNull();
  });

  it("모델이 비면 토글 대신 -", async () => {
    const rows: CostDetail["rows"] = [{ at: AT, models: [], usd: 0 }];
    await renderTab(costApi({ costDetail: vi.fn(async () => detail({ rows })) }));
    const row = screen.getByTestId("cost-turn");
    expect(within(row).getByText("-")).toBeTruthy();
    expect(within(row).queryByRole("button")).toBeNull();
  });

  it("모델이 여럿이면 모델 N개, 펼치면 모델별 줄", async () => {
    const rows: CostDetail["rows"] = [{
      at: AT,
      models: [
        { model: "claude-opus-5-5", sent: 1000, received: 10, usd: 0.2 },
        { model: "claude-haiku-5", sent: 500, received: 5, usd: 0.01 },
      ],
      usd: 0.21,
    }];
    await renderTab(costApi({ costDetail: vi.fn(async () => detail({ rows })) }));
    const toggle = screen.getByRole("button", { name: /모델 2개/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("claude-haiku-5")).toBeNull();
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("claude-opus-5-5")).toBeTruthy();
    expect(screen.getByText("claude-haiku-5")).toBeTruthy();
    expect(screen.getByText("≈ $0.21")).toBeTruthy();
    expect(screen.getByText("≈ $0.20")).toBeTruthy();
  });

  it("어림한 줄은 마우스를 올리면 이유 세 가지", async () => {
    const row = (approx: "family" | "maxPrice" | "noResponse") => ({
      at: AT, models: [{ model: "x", sent: 1, received: 1, usd: 0.01, approx }], usd: 0.01, approx,
    });
    await renderTab(costApi({ costDetail: vi.fn(async () => detail({ rows: [row("family"), row("maxPrice"), row("noResponse")] })) }));
    const titles = screen.getAllByTestId("cost-turn").map((el) => el.getAttribute("title"));
    expect(titles).toEqual([
      "가격표에 없는 모델이라 같은 계열 가격으로 셌어요",
      "가격표에 없는 모델이라 가장 비싼 가격으로 셌어요",
      "응답을 받기 전에 끊겨 넉넉하게 셌어요",
    ]);
  });

  it("인격 호출 묶음은 턴 줄 아래 한 줄, 펼치면 종류별 건수·금액", async () => {
    const rows: CostDetail["rows"] = [{
      at: AT,
      models: [{ model: "m", sent: 1, received: 1, usd: 0.1 }],
      usd: 0.1,
      persona: {
        count: 3,
        usd: 0.03,
        byPurpose: [
          { purpose: "toneJudge", count: 2, usd: 0.02 },
          { purpose: "memoryRecord", count: 1, usd: 0.01 },
        ],
      },
    }];
    await renderTab(costApi({ costDetail: vi.fn(async () => detail({ rows })) }));
    const group = screen.getByRole("button", { name: /인격 호출 3건 ≈ \$0\.03/ });
    expect(screen.queryByText("대상 판단 2건 ≈ $0.02")).toBeNull();
    fireEvent.click(group);
    expect(screen.getByText("대상 판단 2건 ≈ $0.02")).toBeTruthy();
    expect(screen.getByText("기억 기록 1건 ≈ $0.01")).toBeTruthy();
  });

  it("인격 호출 종류 이름 일곱 가지", () => {
    expect([
      t("costPurposeToneJudge"), t("costPurposeReactionJudge"), t("costPurposeMemoryRecord"), t("costPurposeStageProposal"),
      t("costPurposeGrowthDraft"), t("costPurposeConditionSheet"), t("costPurposePersonaGenerate"),
    ]).toEqual(["대상 판단", "행동 반응", "기억 기록", "단계 서술", "성장 초안", "컨디션 시트", "인격 만들기 생성"]);
  });

  it("refreshKey가 바뀌면 다시 부르고, 늦게 온 옛 응답은 새 응답을 덮지 않는다", async () => {
    const resolvers: Array<(value: CostDetail) => void> = [];
    const api = costApi({ costDetail: vi.fn(() => new Promise<CostDetail>((resolve) => { resolvers.push(resolve); })) });
    const view = render(<CostTab api={api} refreshKey={0} />);
    view.rerender(<CostTab api={api} refreshKey={1} />);
    expect(api.costDetail).toHaveBeenCalledTimes(2);
    await act(async () => { resolvers[1](detail({ sessionUsd: 2 })); });
    await act(async () => { resolvers[0](detail({ sessionUsd: 1 })); });
    expect(screen.getByText("이 세션 ≈ $2.00")).toBeTruthy();
    expect(screen.queryByText("이 세션 ≈ $1.00")).toBeNull();
  });

  it("costDetail이 실패하면 짧게 알리고 이전 값을 둔다", async () => {
    const costDetail = vi.fn<() => Promise<CostDetail>>().mockResolvedValueOnce(detail()).mockRejectedValueOnce(new Error("x"));
    const api = costApi({ costDetail });
    const view = render(<CostTab api={api} refreshKey={0} />);
    await act(async () => {});
    view.rerender(<CostTab api={api} refreshKey={1} />);
    await act(async () => {});
    expect(screen.getByText(t("costLoadFailed"))).toBeTruthy();
    expect(screen.getByText("이 세션 ≈ $0.42")).toBeTruthy();
  });

  it("시작 잔액 바꾸기를 저장하면 시트를 닫고 다시 부른다", async () => {
    const api = costApi();
    await renderTab(api);
    fireEvent.click(screen.getByRole("button", { name: "시작 잔액 바꾸기" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "50" } });
    await act(async () => { fireEvent.click(within(dialog).getByRole("button", { name: t("creditSave") })); });
    expect(api.setStartingCredit).toHaveBeenCalledWith(50);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.costDetail).toHaveBeenCalledTimes(2);
  });
});

describe("StartingCreditSheet", () => {
  const sheet = (onSave = vi.fn(async (_usd: number): Promise<SaveCreditResult> => ({ ok: true }))) => {
    const props = { onSave, onSaved: vi.fn(), onCancel: vi.fn() };
    render(<StartingCreditSheet {...props} />);
    return props;
  };
  const input = (): HTMLElement => screen.getByRole("textbox");
  const save = (): HTMLButtonElement => {
    const button = screen.getByRole("button", { name: t("creditSave") });
    if (!(button instanceof HTMLButtonElement)) throw new Error("버튼 아님");
    return button;
  };

  it("오늘부터 다시 센다고 알린다", () => {
    sheet();
    expect(screen.getByText("오늘부터 다시 셉니다")).toBeTruthy();
  });

  it("비었거나 0 미만이거나 숫자가 아니면 저장을 막고, 틀린 값에는 안내", () => {
    sheet();
    expect(save().disabled).toBe(true);
    expect(screen.queryByText(t("creditInvalid"))).toBeNull();
    fireEvent.change(input(), { target: { value: "-1" } });
    expect(save().disabled).toBe(true);
    expect(screen.getByText(t("creditInvalid"))).toBeTruthy();
    fireEvent.change(input(), { target: { value: "abc" } });
    expect(save().disabled).toBe(true);
    fireEvent.change(input(), { target: { value: "0" } });
    expect(save().disabled).toBe(false);
    expect(screen.queryByText(t("creditInvalid"))).toBeNull();
  });

  it("저장 실패면 시트 안에 사전 문구를 보이고 닫지 않는다", async () => {
    const props = sheet(vi.fn(async (_usd: number): Promise<SaveCreditResult> => ({ ok: false, reason: "write" })));
    fireEvent.change(input(), { target: { value: "12.5" } });
    await act(async () => { fireEvent.click(save()); });
    expect(props.onSave).toHaveBeenCalledWith(12.5);
    expect(screen.getByText(t("creditSaveFailed"))).toBeTruthy();
    expect(props.onSaved).not.toHaveBeenCalled();
  });

  it("저장 실패 문구는 고른 언어를 따른다", async () => {
    setLanguage("en");
    try {
      sheet(vi.fn(async (_usd: number): Promise<SaveCreditResult> => ({ ok: false, reason: "write" })));
      fireEvent.change(input(), { target: { value: "1" } });
      await act(async () => { fireEvent.click(save()); });
      expect(screen.getByText("Couldn't save")).toBeTruthy();
    } finally {
      setLanguage("ko");
    }
  });

  it("저장이 던져도 이유를 보인다", async () => {
    const props = sheet(vi.fn(async (_usd: number): Promise<SaveCreditResult> => { throw new Error("끊김"); }));
    fireEvent.change(input(), { target: { value: "1" } });
    await act(async () => { fireEvent.click(save()); });
    expect(screen.getByText(t("creditSaveFailed"))).toBeTruthy();
    expect(props.onSaved).not.toHaveBeenCalled();
  });

  it.each([
    ["0", true, undefined],
    ["12", true, undefined],
    ["12.5", true, undefined],
    ["12.50", true, undefined],
    [" 7.25 ", true, undefined],
    ["1000000", true, undefined],
    ["1000000.01", false, "creditTooLarge"],
    ["1e308", false, "creditInvalid"],
    ["1e3", false, "creditInvalid"],
    ["0x10", false, "creditInvalid"],
    ["-0", false, "creditInvalid"],
    ["-1", false, "creditInvalid"],
    ["1,000", false, "creditInvalid"],
    ["1.234", false, "creditInvalid"],
    [".5", false, "creditInvalid"],
    ["abc", false, "creditInvalid"],
    ["", false, undefined],
    ["   ", false, undefined],
  ] as const)("입력 %j → 저장 가능 %s, 안내 %s", (value, enabled, notice) => {
    sheet();
    fireEvent.change(input(), { target: { value } });
    expect(save().disabled).toBe(!enabled);
    for (const key of ["creditInvalid", "creditTooLarge"] as const) {
      if (key === notice) expect(screen.getByText(t(key))).toBeTruthy();
      else expect(screen.queryByText(t(key))).toBeNull();
    }
  });

  it("성공하면 onSaved, 취소·Esc는 onCancel", async () => {
    const props = sheet();
    fireEvent.change(input(), { target: { value: "5" } });
    await act(async () => { fireEvent.click(save()); });
    expect(props.onSaved).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: t("creditCancel") }));
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(props.onCancel).toHaveBeenCalledTimes(2);
  });
});

// ChatWindow에 이은 경로: 상태 줄 → 비용 탭, cost:summary 때 다시 부르기

const baseState: WindowState = {
  windowId: 1, cwd: "/p", cwdLabel: "~/p",
  persona: { name: "a", displayName: "에이", summary: "", color: "#123", face: "(^_^)" },
  mode: "default", phase: "chat", migrating: false, busy: false,
};

interface FakeApi extends AppApi {
  emit(message: MainToRenderer): void;
}

function fakeApi(): FakeApi {
  const listeners = new Set<(message: MainToRenderer) => void>();
  const fn = <R,>(result: R) => vi.fn(async (..._args: unknown[]) => result);
  return {
    emit(message) {
      act(() => {
        for (const listener of listeners) listener(message);
      });
    },
    on(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    ready: fn(undefined), send: fn(undefined), interrupt: fn(undefined), compact: fn(undefined),
    setMode: fn(undefined), setModel: fn(undefined), listModels: fn([]), runCommand: fn(undefined),
    answerPermission: fn(undefined), answerQuestion: fn(undefined), listSessions: fn([]), listPersonas: fn([]),
    newConversation: fn(undefined), openSession: fn(undefined), readHistory: fn([]), appendHistory: fn(undefined),
    listRecentProjects: fn([]), openProject: fn(undefined), removeRecentProject: fn(undefined), retryApiKey: fn(undefined),
    setPanels: fn(undefined), findInPage: fn(undefined), stopFindInPage: fn(undefined),
    listDir: fn({ entries: [], more: 0 }), readFile: fn({ kind: "error", reason: "unreadable" }),
    openPath: fn(false), revealPath: fn(false), pathsExist: fn([]),
    costDetail: vi.fn(async () => detail()), setStartingCredit: fn({ ok: true }),
    continueWithPersona: fn(undefined),
    resolveCarryFailure: fn(undefined),
    retryGreeting: fn(undefined),
    prepareAttachment: fn({ ok: false, name: "", reason: "" }),
    attachmentThumb: fn(undefined),
    ...fakeManageApi(),
    pathForFile: () => "",
  };
}

const turnResult: HarnessEvent = {
  type: "turn_result", usage: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 },
  model: "m", costUsd: 0, totalCostUsd: 0, isError: false,
};

async function setupWindow(sideTab: "summary" | "cost" = "summary") {
  const api = fakeApi();
  render(<ChatWindow api={api} />);
  api.emit({ channel: "window:state", state: baseState });
  api.emit({ channel: "panels:state", panels: { ...defaultPanels(), sideTab } });
  await act(async () => {});
  return api;
}

describe("ChatWindow 비용", () => {
  // 좁은 기본 jsdom 창에서는 보조 패널이 자동으로 접혀 넓게 둔다
  let savedWidth = 0;
  beforeEach(() => {
    savedWidth = window.innerWidth;
    window.innerWidth = 1600;
  });
  afterEach(() => {
    window.innerWidth = savedWidth;
  });

  it("상태 줄 비용을 누르면 비용 탭을 연다", async () => {
    const api = await setupWindow();
    expect(api.costDetail).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("status-cost"));
    await act(async () => {});
    expect(api.setPanels).toHaveBeenLastCalledWith({ ...defaultPanels(), sideTab: "cost" });
    expect(screen.getByRole("tab", { name: t("sideTabCost") }).getAttribute("aria-selected")).toBe("true");
    expect(api.costDetail).toHaveBeenCalledTimes(1);
  });

  it("cost:summary는 상태 줄과 요약 탭 비용 블록에 쓰인다", async () => {
    const api = await setupWindow();
    api.emit({ channel: "cost:summary", cost: { sessionUsd: 0.42, today: { usd: 3.1 }, remaining: { usd: 81.2, confirmed: false } } });
    expect(screen.getByTestId("status-cost").textContent).toBe("≈ $0.42 ▸");
    expect(screen.getByTestId("status-cost").getAttribute("title")).toBe("오늘 ≈ $3.10 · 잔액 ≈ $81.20");
    expect(within(screen.getByTestId("summary-block-cost")).getByText("오늘 ≈ $3.10")).toBeTruthy();
  });

  it("오늘이 모두 확정이면 요약 탭도 ≈ 없이 보인다", async () => {
    const api = await setupWindow();
    api.emit({
      channel: "cost:summary",
      cost: { sessionUsd: 0.42, today: { usd: 3.1, confirmedUsd: 3.1, estimatedUsd: 0 }, remaining: { usd: 81.2, confirmed: true } },
    });
    expect(within(screen.getByTestId("summary-block-cost")).getByText("오늘 $3.10")).toBeTruthy();
  });

  it("conversation:reset이면 상태 줄 금액을 받기 전 모양으로 비우고, 열린 비용 탭은 다시 읽는다", async () => {
    const api = await setupWindow("cost");
    expect(api.costDetail).toHaveBeenCalledTimes(1);
    api.emit({ channel: "cost:summary", cost: { sessionUsd: 0.42, today: { usd: 3.1 }, remaining: { usd: 81.2, confirmed: false } } });
    await act(async () => {});
    // 열린 탭은 cost:summary로 한 번 다시 읽었다
    expect(api.costDetail).toHaveBeenCalledTimes(2);
    api.emit({ channel: "conversation:reset" });
    await act(async () => {});
    const status = screen.getByTestId("status-cost");
    expect(status.textContent).toBe("≈ $0.00 ▸");
    expect(status.getAttribute("title")).toBeNull();
    expect(api.costDetail).toHaveBeenCalledTimes(3);
  });

  it("비용 탭이 열려 있을 때만 cost:summary 뒤 costDetail을 다시 부른다", async () => {
    const summary = { channel: "cost:summary", cost: { sessionUsd: 0.42, today: { usd: 3.1 }, remaining: { usd: 81.2, confirmed: false } } } as const;
    const closed = await setupWindow("summary");
    closed.emit(summary);
    await act(async () => {});
    expect(closed.costDetail).not.toHaveBeenCalled();
    cleanup();
    const open = await setupWindow("cost");
    expect(open.costDetail).toHaveBeenCalledTimes(1);
    open.emit(summary);
    await act(async () => {});
    expect(open.costDetail).toHaveBeenCalledTimes(2);
  });

  it("turn_result만으로는 열린 비용 탭이 다시 읽지 않는다(기록이 끝난 뒤 오는 cost:summary를 기다림)", async () => {
    const api = await setupWindow("cost");
    expect(api.costDetail).toHaveBeenCalledTimes(1);
    api.emit({ channel: "session:event", event: turnResult });
    await act(async () => {});
    expect(api.costDetail).toHaveBeenCalledTimes(1);
  });
});
