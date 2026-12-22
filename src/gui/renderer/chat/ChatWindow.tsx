import { useEffect, useReducer, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";

import type { PersonaDisplay } from "../../../persona/display.js";
import {
  DEFAULT_PANELS,
  type AppApi,
  type CarryState,
  type CostBrief,
  type MainToRenderer,
  type PanelsState,
  type PersonaCard,
  type SessionCard,
  type UiOpenTarget,
  type WindowState,
} from "../../shared/ipc.js";
import { effectiveShortcuts, matchesKey } from "../../shared/shortcuts.js";
import { kindOfPermission, reduceRequests, type PendingRequest } from "../cards/queue.js";
import { PermissionCard } from "../cards/PermissionCard.js";
import { PlanCard } from "../cards/PlanCard.js";
import { QuestionCard } from "../cards/QuestionCard.js";
import { InputBox } from "../input/InputBox.js";
import { SLASH_COMMANDS } from "../input/slash.js";
import { setLanguage, t, useLanguage } from "../messages.js";
import { CarryFailedSheet } from "../sheets/CarryFailedSheet.js";
import { CompactPopover } from "../sheets/CompactPopover.js";
import { ConfirmStop } from "../sheets/ConfirmStop.js";
import { isComposing } from "../sheets/keys.js";
import { PersonaSheet } from "../sheets/PersonaSheet.js";
import { SessionSheet } from "../sheets/SessionSheet.js";
import { FloatingPortrait, useConversationArea } from "../persona/FloatingPortrait.js";
import type { Point } from "../persona/portraitSnap.js";
import { CostTab } from "../side/CostTab.js";
import { clampSideWidth, OpenSideContext, sideAutoCollapsed, type SideOpenRequest } from "../side/layout.js";
import { DiffTab } from "../side/DiffTab.js";
import { FilesTab } from "../side/FilesTab.js";
import { GeneratedTab } from "../side/GeneratedTab.js";
import { PlanTab } from "../side/PlanTab.js";
import { SidePanel, type SidePanelProps } from "../side/SidePanel.js";
import { SummaryTab } from "../side/SummaryTab.js";
import { WorkTab } from "../side/WorkTab.js";
import { initialSideState, reduceSide } from "../side/state.js";
import { ChatView } from "./ChatView.js";
import { EmptyScreen } from "./EmptyScreen.js";
import { lastSentence } from "./Monologue.js";
import { PersonaPanel } from "./PersonaPanel.js";
import { initialChatState, reduceChat, type ChatAction, type ChatItem, type ChatState } from "./state.js";
import { nextCycleMode, StatusBar } from "./StatusBar.js";

/** 키를 받은 요소가 이 안이면 그 요소가 Esc·권한 모드 키를 처리한다(창 전역 키와 이중 처리하지 않게) */
const OWN_KEYS_SELECTOR = ".sheet, .popover, .card, .find-bar, .status-bar";

type SheetTarget = "persona" | "sessions";

type Overlay =
  | { kind: "confirm"; next: SheetTarget }
  | { kind: "persona"; mode: "here" | "newWindow"; personas: PersonaCard[] }
  | { kind: "sessions"; sessions: SessionCard[]; personas: PersonaCard[] }
  /** current: 그 세션의 인격(목록에서 뺀다) */
  | { kind: "continueWith"; sessionId: string; current: string; personas: PersonaCard[] }
  | { kind: "compact" };

interface Queued {
  text: string;
  files: string[];
  imageIds: string[];
}

/** 대기 칩에 보일 글. 그림만 대기시켰으면 장수 */
function queuedLabel({ text, imageIds }: Queued): string {
  return text === "" && imageIds.length > 0 ? t("queuedImages", { count: imageIds.length }) : text;
}

interface FindState {
  text: string;
  result?: { matches: number; active: number };
}

function chatReducer(state: ChatState, action: ChatAction): ChatState {
  return reduceChat(state, action, Date.now());
}

/** 혼잣말 말풍선 줄: 마지막 인격 응답의 끝나지 않은 혼잣말의 마지막 문장 */
export function monologueLine(items: readonly ChatItem[]): string | undefined {
  const last = items.findLast((item) => item.kind === "persona");
  if (last?.kind !== "persona") return undefined;
  const open = last.blocks.findLast((block) => block.kind === "monologue" && !block.done);
  if (open?.kind !== "monologue") return undefined;
  const line = lastSentence(open.text);
  return line === "" ? undefined : line;
}

/** 같은 그림을 다시 읽지 않게 경로별 결과를 기억한다 */
function thumbLoader(api: AppApi): (path: string) => Promise<string | undefined> {
  const loaded = new Map<string, Promise<string | undefined>>();
  return (path) => {
    const known = loaded.get(path);
    if (known !== undefined) return known;
    const thumb = api.attachmentThumb(path).catch(() => undefined);
    loaded.set(path, thumb);
    return thumb;
  };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 찾기 줄: Enter 다음, ⇧Enter 이전, Esc 닫기 */
function FindBar(props: {
  find: FindState;
  onChange(text: string): void;
  onFind(forward: boolean): void;
  onClose(): void;
}) {
  const { find, onChange, onFind, onClose } = props;
  const onKeyDown = (event: ReactKeyboardEvent): void => {
    if (isComposing(event)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    } else if (event.key === "Enter") {
      event.preventDefault();
      onFind(!event.shiftKey);
    }
  };
  return (
    <div className="find-bar">
      <input type="search" autoFocus placeholder={t("findPlaceholder")} value={find.text}
        onChange={(event) => onChange(event.target.value)} onKeyDown={onKeyDown} />
      {find.result !== undefined && (
        <span className="find-count">{t("findCount", { active: find.result.active, matches: find.result.matches })}</span>
      )}
      <button type="button" onClick={() => onFind(false)}>{t("findPrev")}</button>
      <button type="button" onClick={() => onFind(true)}>{t("findNext")}</button>
      <button type="button" onClick={onClose}>{t("sheetClose")}</button>
    </div>
  );
}

/** 대화 창: 메뉴 줄, 인격 패널, 대화·카드·입력창, 상태 줄을 조립하고 main과 메시지를 주고받는다 */
export function ChatWindow({ api }: { api: AppApi }) {
  useLanguage();
  const [chat, dispatchChat] = useReducer(chatReducer, undefined, initialChatState);
  const [windowState, setWindowState] = useState<WindowState | undefined>(undefined);
  const [display, setDisplay] = useState<PersonaDisplay | undefined>(undefined);
  const [showThinking, setShowThinking] = useState(true);
  /** main의 `settings:changed`가 알려 주기 전에는 기본 단축키 */
  const [shortcuts, setShortcuts] = useState(() => effectiveShortcuts());
  const [requests, setRequests] = useState<PendingRequest[]>([]);
  const [queued, setQueued] = useState<Queued | undefined>(undefined);
  /** 멈춤 확인으로 거둔 대기 말. 입력창이 쓰던 글 뒤에 되살린다 */
  const [restored, setRestored] = useState<Queued | undefined>(undefined);
  const [typed, setTyped] = useState<{ id: number; text: string } | undefined>(undefined);
  const [history, setHistory] = useState<string[]>([]);
  const [loadThumb] = useState(() => thumbLoader(api));
  const [panels, setPanelsState] = useState<PanelsState>(DEFAULT_PANELS);
  const [overlay, setOverlay] = useState<Overlay | undefined>(undefined);
  const [find, setFind] = useState<FindState | undefined>(undefined);
  const [sessions, setSessions] = useState<SessionCard[]>([]);
  const [side, dispatchSide] = useReducer(reduceSide, "", initialSideState);
  const [windowWidth, setWindowWidth] = useState(() => window.innerWidth);
  /** 자동 접힘 중 사용자가 연 경우 참. 창이 넓어져 자동 접힘이 풀리면 거짓으로 돌아간다 */
  const [autoOverride, setAutoOverride] = useState(false);
  /** 마지막 열기 요청. 열 때마다 새 객체라 같은 요청을 두 번 처리하지 않는다 */
  const [sideRequest, setSideRequest] = useState<SideOpenRequest | undefined>(undefined);
  /** main이 보낸 비용 요약(상태 줄·요약 탭) */
  const [costBrief, setCostBrief] = useState<CostBrief | undefined>(undefined);
  /** cost:summary(main이 기록을 마친 뒤 보냄)·reset마다 늘려 열린 비용 탭이 집계를 다시 부르게 한다 */
  const [costTick, setCostTick] = useState(0);

  /** 이어가기 진행 상태. idle이 아니면 보내기와 대화 바꾸기를 막는다 */
  const [carry, setCarry] = useState<CarryState>({ phase: "idle" });

  /** 이번 인수인계 글을 이미 넘겼다. 남은 것은 새 인격의 첫 마디라 넘기는 중 문구를 숨긴다 */
  const [handedOff, setHandedOff] = useState(false);

  // 메시지가 같은 틱에 이어 와도 최신 값을 보게 바로 바꾸는 사본
  const requestsRef = useRef<PendingRequest[]>([]);
  const queuedRef = useRef<Queued | undefined>(undefined);
  const panelsRef = useRef<PanelsState>(DEFAULT_PANELS);
  const carryRef = useRef<CarryState>({ phase: "idle" });
  const dragging = useRef(false);
  /** 보조 상태에 마지막으로 넘긴 cwd·루트(바뀔 때만 넘긴다) */
  const sideCwd = useRef({ cwd: "", root: "" });
  const inputArea = useRef<HTMLDivElement>(null);
  const chatMain = useRef<HTMLDivElement>(null);

  const phase = windowState?.phase ?? "loading";
  const busy = windowState?.busy ?? false;
  const persona = display ?? windowState?.persona;
  const current = requests[0];
  const carrying = carry.phase !== "idle";
  /** 앱의 턴이 도는 중(■·Esc로 멈출 수 있다) */
  const carryRunning = carry.phase === "summarizing" || carry.phase === "handoff";

  const commitCarry = (next: CarryState): void => {
    carryRef.current = next;
    setCarry(next);
    setHandedOff(false);
    if (next.phase !== "idle") {
      // 열려 있던 시트로 대화를 바꾸지 못하게 닫는다
      setOverlay(undefined);
      // 대기시킨 말이 턴 끝에 보내지면 앱의 턴이 바쁨으로 실패한다
      commitQueued(undefined);
    }
  };

  const commitRequests = (next: PendingRequest[]): void => {
    requestsRef.current = next;
    setRequests(next);
  };
  const removeRequest = (id: number): void => commitRequests(reduceRequests(requestsRef.current, { type: "remove", id }));
  const addRequest = (item: PendingRequest): void => {
    // ready() 때 main이 기다리던 요청을 다시 보내도 겹치지 않게
    if (requestsRef.current.some((request) => request.id === item.id)) return;
    commitRequests(reduceRequests(requestsRef.current, { type: "add", item }));
    // 계획 카드의 본문은 보조 패널 계획 탭에도 둔다
    if (item.kind === "plan") dispatchSide({ type: "plan", text: item.request.plan?.text ?? "" });
  };
  const commitQueued = (next: Queued | undefined): void => {
    queuedRef.current = next;
    setQueued(next);
  };
  const commitPanels = (next: PanelsState, save: boolean): void => {
    panelsRef.current = next;
    setPanelsState(next);
    if (save) void api.setPanels(next);
  };

  const warn = (error: unknown): void => dispatchChat({ type: "notice", text: errorText(error), level: "warn" });

  /** 대화에 그리고 main으로 보낸다 */
  const deliver = ({ text, files, imageIds }: Queued): void => {
    dispatchChat({ type: "userSent", text, imageIds });
    api.send(text, files, imageIds).catch((error: unknown) => {
      warn(error);
      if (imageIds.length > 0) dispatchChat({ type: "sendFailed" });
    });
  };

  /** 명령이면 runCommand, 응답 중이면 대기 메시지(이미 있으면 고침), 아니면 바로 보낸다 */
  const route = (message: Queued, allowQueue: boolean): void => {
    const { text } = message;
    // 이어가는 중에는 보내지 않는다(첫 마디 턴의 질문 카드에 직접 쓴 답은 여기를 거치지 않는다)
    if (carryRef.current.phase !== "idle") return;
    if (text.startsWith("/")) {
      api.runCommand(text.trim()).catch(warn);
      return;
    }
    if (allowQueue && busy) {
      commitQueued(message);
      return;
    }
    deliver(message);
  };

  const submit = (text: string, files: string[], imageIds: string[]): void => {
    const message = { text, files, imageIds };
    // 그림만 보낸 빈 글은 입력 기록에 남기지 않는다
    if (text !== "") {
      api.appendHistory(text).catch(warn);
      setHistory((list) => (list[0] === text ? list : [text, ...list]));
    }
    const request = requestsRef.current[0];
    if (request?.kind === "question") {
      setTyped({ id: request.id, text });
      return;
    }
    if (request !== undefined) {
      // 권한·계획 카드 중 입력은 거절한 뒤 그 말을 다음 입력으로 보낸다
      removeRequest(request.id);
      void (async () => {
        try {
          await api.answerPermission(request.id, "deny");
        } catch (error) {
          warn(error);
        }
        route(message, false);
      })();
      return;
    }
    route(message, true);
  };

  const openSheet = async (target: SheetTarget): Promise<void> => {
    if (carryRef.current.phase !== "idle") return;
    try {
      if (target === "persona") {
        setOverlay({ kind: "persona", mode: "here", personas: await api.listPersonas() });
      } else {
        const [list, personas] = await Promise.all([api.listSessions(), api.listPersonas()]);
        setOverlay({ kind: "sessions", sessions: list, personas });
      }
    } catch (error) {
      warn(error);
    }
  };

  /** 지금 대화를 바꾸는 시트는 응답 중이면 "멈추고 시작할까요?"를 먼저 묻는다 */
  const openGuarded = (target: SheetTarget): void => {
    if (carryRef.current.phase !== "idle") return;
    if (busy) setOverlay({ kind: "confirm", next: target });
    else void openSheet(target);
  };

  const openNewWindowSheet = async (): Promise<void> => {
    try {
      setOverlay({ kind: "persona", mode: "newWindow", personas: await api.listPersonas() });
    } catch (error) {
      warn(error);
    }
  };

  /** 인격 만들기 명령 뒤 새로 생긴 인격이 하나면 그 인격으로 새 대화를 연다 */
  const createPersona = async (): Promise<void> => {
    try {
      const before = new Set((await api.listPersonas()).map((card) => card.name));
      await api.runCommand("/persona-create");
      const added = (await api.listPersonas()).filter((card) => !before.has(card.name));
      const [only] = added;
      if (added.length === 1 && only !== undefined) await api.newConversation(only.name, false, false);
    } catch (error) {
      warn(error);
    }
  };

  /** 떠 있는 초상화를 놓거나 키로 옮기면 그 비율을 저장한다 */
  const movePortrait = (portrait: Point): void => {
    commitPanels({ ...panelsRef.current, portrait }, true);
  };

  const togglePanel = (): void => {
    commitPanels({ ...panelsRef.current, personaCollapsed: !panelsRef.current.personaCollapsed }, true);
  };

  // 인격 패널이 펼쳐져 있을 때만 그 폭을 대화 영역에서 뺀다
  const personaShownWidth = persona !== undefined && !panels.personaCollapsed ? panels.personaWidth : 0;
  const autoCollapsed = sideAutoCollapsed(windowWidth, personaShownWidth, clampSideWidth(panels.sideWidth, windowWidth));

  // 창이 넓어져 자동 접힘이 풀리면 사용자가 연 표시도 지운다(다시 좁아지면 또 자동으로 접는다)
  useEffect(() => {
    if (!autoCollapsed) setAutoOverride(false);
  }, [autoCollapsed]);

  /** 보조 패널이 지금 화면에서 접혀 보이는지 */
  const sideHidden = (): boolean => panelsRef.current.sideCollapsed || (autoCollapsed && !autoOverride);

  /** ⌥⌘B·메뉴·패널의 ▶◀: 보이면 접어 저장하고, 접혀 보이면 편다(사용자 접힘만 저장) */
  const toggleSide = (): void => {
    if (!sideHidden()) {
      commitPanels({ ...panelsRef.current, sideCollapsed: true }, true);
      return;
    }
    if (panelsRef.current.sideCollapsed) commitPanels({ ...panelsRef.current, sideCollapsed: false }, true);
    if (autoCollapsed) setAutoOverride(true);
  };

  /** 다른 곳(도구 줄·계획 카드·상태 줄)에서 보조 패널의 탭을 연다. 접혀 있으면 펼친다 */
  const openSide = (request: SideOpenRequest): void => {
    const current = panelsRef.current;
    if (current.sideCollapsed || current.sideTab !== request.tab) {
      commitPanels({ ...current, sideCollapsed: false, sideTab: request.tab }, true);
    }
    if (autoCollapsed) setAutoOverride(true);
    setSideRequest({ ...request });
  };

  /** 끄는 동안은 화면만 바꾸고 놓을 때 한 번 저장한다 */
  const resizePanel = (width: number): void => {
    commitPanels({ ...panelsRef.current, personaWidth: width }, false);
    if (dragging.current) return;
    dragging.current = true;
    window.addEventListener("mouseup", () => {
      dragging.current = false;
      void api.setPanels(panelsRef.current);
    }, { once: true });
  };

  const focusInput = (): void => {
    inputArea.current?.querySelector("textarea")?.focus();
  };

  const closeFind = (): void => {
    setFind(undefined);
    api.stopFindInPage().catch(warn);
  };

  const uiOpen = (target: UiOpenTarget): void => {
    switch (target) {
      case "newConversation":
        openGuarded("persona");
        return;
      case "sessionSheet":
        openGuarded("sessions");
        return;
      case "newWindow":
        void openNewWindowSheet();
        return;
      case "compact":
        if (carryRef.current.phase !== "idle") return;
        setOverlay({ kind: "compact" });
        return;
      case "find":
        setFind((state) => state ?? { text: "" });
        return;
      case "focusInput":
        focusInput();
        return;
      case "togglePersonaPanel":
        togglePanel();
        return;
      case "toggleSidePanel":
        toggleSide();
        return;
    }
  };

  const onMessage = (message: MainToRenderer): void => {
    switch (message.channel) {
      case "session:event": {
        dispatchChat({ type: "event", event: message.event });
        dispatchSide({ type: "event", event: message.event, at: Date.now() });
        const waiting = queuedRef.current;
        if (message.event.type === "turn_result" && waiting !== undefined) {
          commitQueued(undefined);
          deliver(waiting);
        }
        return;
      }
      case "persona:display":
        setDisplay(message.display);
        return;
      case "notice":
        dispatchChat({ type: "notice", text: message.text, level: message.level });
        return;
      case "permission:request":
        addRequest({ id: message.id, kind: kindOfPermission(message.request), request: message.request });
        return;
      case "question:request":
        addRequest({ id: message.id, kind: "question", request: message.request });
        return;
      case "request:cancel": {
        const cancelled = requestsRef.current.find((request) => request.id === message.id);
        if (cancelled === undefined) return;
        removeRequest(message.id);
        if (cancelled.kind === "question") dispatchChat({ type: "questionCancelled" });
        return;
      }
      case "command:print":
        dispatchChat({ type: "print", text: message.text });
        return;
      case "window:state": {
        setWindowState(message.state);
        // 루트를 아직 모르면 cwd로 대체한다
        const next = { cwd: message.state.cwd, root: message.state.projectRoot ?? message.state.cwd };
        if (next.cwd !== sideCwd.current.cwd || next.root !== sideCwd.current.root) {
          sideCwd.current = next;
          dispatchSide({ type: "cwd", ...next });
        }
        return;
      }
      case "tool:created":
        dispatchSide({ type: "created", toolUseId: message.toolUseId });
        return;
      case "settings:changed":
        setShowThinking(message.settings.showThinking);
        setLanguage(message.settings.language);
        setShortcuts(message.settings.shortcuts);
        return;
      case "ui:open":
        uiOpen(message.target);
        return;
      case "find:result":
        setFind((state) => (state === undefined ? state : { ...state, result: { matches: message.matches, active: message.active } }));
        return;
      case "panels:state":
        commitPanels(message.panels, false);
        return;
      case "conversation:reset":
        // 빈 새 대화: 옛 대화·카드·대기 메시지·직접 쓴 답을 비운다
        dispatchChat({ type: "reset" });
        dispatchSide({ type: "reset" });
        // 옛 세션 금액이 남지 않게 받기 전 모양으로 두고, 열린 비용 탭은 다시 읽는다
        setCostBrief(undefined);
        setCostTick((tick) => tick + 1);
        setSideRequest(undefined);
        commitRequests([]);
        commitQueued(undefined);
        setTyped(undefined);
        return;
      case "cost:summary":
        setCostBrief(message.cost);
        // 상태 줄과 같은 때 다시 읽어 비용 탭이 같은 기록을 본다
        setCostTick((tick) => tick + 1);
        return;
      case "carry:state":
        commitCarry(message.state);
        return;
      case "carry:handoffDone":
        setHandedOff(true);
        dispatchChat({ type: "handoffDone", toDisplayName: message.toDisplayName });
        return;
      case "greeting:failed":
        dispatchChat({ type: "greetingFailed" });
        return;
      case "conversation:resent":
        // 교체 중 보낸 말은 새 대화에 남는다
        // 첨부 id도 함께 넘겨 그 턴이 실패하면 다시 보내기가 같은 그림을 보낸다
        for (const { text, images, imageIds } of message.items) {
          dispatchChat({
            type: "userSent",
            text,
            ...(images === undefined ? {} : { images }),
            ...(imageIds === undefined ? {} : { imageIds }),
          });
        }
        return;
    }
  };

  /** 창 전역 키: Esc 중단(카드·시트가 없을 때), 설정한 키(기본 ⇧Tab)로 권한 모드 순환 */
  const onWindowKey = (event: KeyboardEvent): void => {
    if (event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
    if (event.target instanceof Element && event.target.closest(OWN_KEYS_SELECTOR) !== null) return;
    if (event.key === "Escape") {
      if (overlay !== undefined) {
        setOverlay(undefined);
        return;
      }
      if (find !== undefined) {
        closeFind();
        return;
      }
      if (requestsRef.current.length > 0) return;
      api.interrupt().catch(warn);
      return;
    }
    if (matchesKey(shortcuts.cyclePermissionMode, event)) {
      event.preventDefault();
      if (windowState !== undefined) api.setMode(nextCycleMode(windowState.mode)).catch(warn);
    }
  };

  // 구독 함수는 한 번만 걸고, 그 안에서는 매 렌더의 최신 처리기를 부른다
  const latest = useRef({ onMessage, onWindowKey });
  latest.current = { onMessage, onWindowKey };

  useEffect(() => {
    const unsubscribe = api.on((message) => latest.current.onMessage(message));
    api.ready().catch((error: unknown) => latest.current.onMessage({ channel: "notice", text: errorText(error), level: "warn" }));
    api.readHistory().then(setHistory, () => undefined);
    return unsubscribe;
  }, [api]);

  useEffect(() => {
    const onResize = (): void => setWindowWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => latest.current.onWindowKey(event);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // 카드가 직접 쓴 답을 받은 뒤 비운다(카드는 undefined를 받으면 중복 방지 기억을 비운다)
  useEffect(() => {
    if (typed !== undefined) setTyped(undefined);
  }, [typed]);

  // 빈 화면의 최근 세션. 옮기기가 끝나면 다시 읽는다
  const migrating = windowState?.migrating ?? false;
  useEffect(() => {
    if (phase !== "empty") return;
    let live = true;
    api.listSessions().then((list) => { if (live) setSessions(list); }, () => undefined);
    return () => { live = false; };
  }, [api, phase, migrating]);

  const answerQuestion = (id: number, answers: Parameters<AppApi["answerQuestion"]>[1]): void => {
    removeRequest(id);
    api.answerQuestion(id, answers).catch(warn);
  };
  const decide = (id: number, decision: Parameters<AppApi["answerPermission"]>[1]): void => {
    removeRequest(id);
    api.answerPermission(id, decision).catch(warn);
  };

  const renderCard = () => {
    if (current === undefined) return null;
    const position = { index: 0, total: requests.length };
    if (current.kind === "question") {
      const variant = phase === "startup" || current.request.source === "startup" ? "sheet" : "card";
      return (
        <QuestionCard key={current.id} request={current.request} position={position} variant={variant}
          onAnswer={(answers) => answerQuestion(current.id, answers)}
          {...(typed?.id === current.id ? { typedAnswer: typed.text } : {})} />
      );
    }
    if (current.kind === "plan") {
      return <PlanCard key={current.id} request={current.request} onDecide={(decision) => decide(current.id, decision)}
        onOpenFull={() => openSide({ tab: "plan" })} />;
    }
    return <PermissionCard key={current.id} request={current.request} position={position} onDecide={(decision) => decide(current.id, decision)} />;
  };

  const carryLabel =
    carry.phase === "summarizing" ? t("summarizing")
    : carry.phase === "handoff" && !handedOff ? t("carryWriting", { name: carry.toDisplayName })
    : undefined;

  const line = monologueLine(chat.items);
  const portraitShown = persona !== undefined && panels.personaCollapsed;
  const conversationArea = useConversationArea(chatMain, inputArea, portraitShown);
  const leading = (
    <>
      {phase === "loading" && <p className="chat-loading">{t("opening")}</p>}
      {phase === "error" && (
        <div className="error-screen">
          <p>{windowState?.errorMessage ?? t("openFailed")}</p>
          <div className="sheet-actions">
            <button type="button" onClick={() => void openSheet("persona")}>{t("openOtherPersona")}</button>
            <button type="button" onClick={() => void createPersona()}>{t("createPersona")}</button>
          </div>
        </div>
      )}
      {phase === "empty" && (
        <EmptyScreen sessions={sessions} migrating={migrating}
          onOpen={(id) => { api.openSession(id, false).catch(warn); }}
          onShowAll={() => void openSheet("sessions")}
          onNewConversation={() => void openSheet("persona")}
          onCreatePersona={() => void createPersona()} />
      )}
    </>
  );

  const hint = current === undefined ? undefined : current.kind;
  /** 보조 패널 탭 내용. 선택된 탭만 그려지므로 비용 탭은 열려 있을 때만 집계를 부른다 */
  const sideTabs: SidePanelProps["tabs"] = {
    summary: () => <SummaryTab state={side} panels={panels} onPanels={commitPanels} {...(costBrief === undefined ? {} : { cost: costBrief })} />,
    diff: (request) => <DiffTab state={side} {...(request === undefined ? {} : { request })} />,
    files: (request) => <FilesTab state={side} api={api} {...(request === undefined ? {} : { request })} />,
    generated: () => <GeneratedTab state={side} api={api} />,
    work: (request) => <WorkTab state={side} {...(request === undefined ? {} : { request })} />,
    cost: () => <CostTab api={api} refreshKey={costTick} />,
    plan: () => <PlanTab state={side} />,
  };
  // 대화를 열지 못했거나 여는 중에는 보조 패널을 두지 않는다
  const showSide = phase !== "loading" && phase !== "error";

  return (
    <div className="chat-window">
      <div className="chat-menu">
        <button type="button" disabled={carrying} onClick={() => openGuarded("persona")}>{t("newConversation")}</button>
        <button type="button" disabled={carrying} onClick={() => openGuarded("sessions")}>{t("menuSessions")}</button>
        <button type="button" disabled={phase !== "chat" || carrying} onClick={() => setOverlay({ kind: "compact" })}>{t("compactRun")}</button>
      </div>
      {find !== undefined && (
        <FindBar find={find}
          onChange={(text) => setFind({ text })}
          onFind={(forward) => { if (find.text !== "") api.findInPage(find.text, forward).catch(warn); }}
          onClose={closeFind} />
      )}
      <OpenSideContext.Provider value={openSide}>
        <div className="chat-body">
          {persona !== undefined && !panels.personaCollapsed && (
            <PersonaPanel display={persona} showThinking={showThinking} width={panels.personaWidth}
              onResize={resizePanel} onToggle={togglePanel} agents={side.agents} onOpenSide={openSide} {...(line === undefined ? {} : { monologueLine: line })} />
          )}
          <div className="chat-main" ref={chatMain}>
            <ChatView items={chat.items} progress={chat.progress} showThinking={showThinking} leading={leading}
              onRetry={(text, imageIds) => route({ text, files: [], imageIds }, true)}
              loadThumb={loadThumb}
              onRetryGreeting={() => { api.retryGreeting().catch(warn); }}
              {...(carryLabel === undefined ? {} : { carryLabel })}
              {...(persona === undefined ? {} : { persona })} />
            <div className="chat-bottom" ref={inputArea}>
              {renderCard()}
              <InputBox
                busy={busy || carryRunning}
                blocked={carrying && current?.kind !== "question"}
                locked={phase === "startup"}
                interruptOnEscape={current === undefined}
                {...(hint === undefined ? {} : { hint })}
                {...(queued === undefined ? {} : { queued: queuedLabel(queued) })}
                {...(restored === undefined ? {} : { restore: restored })}
                onNotice={(text) => dispatchChat({ type: "notice", text, level: "warn" })}
                onSubmit={submit}
                onEditQueued={(text) => commitQueued(text === undefined || queued === undefined ? undefined : { ...queued, text })}
                onInterrupt={() => { api.interrupt().catch(warn); }}
                history={history}
                commands={SLASH_COMMANDS}
                pathForFile={(file) => api.pathForFile(file)}
                prepareAttachment={(input) => api.prepareAttachment(input)}
              />
            </div>
            {persona !== undefined && panels.personaCollapsed && (
              <FloatingPortrait display={persona} showThinking={showThinking} ratio={panels.portrait} area={conversationArea}
                onMove={movePortrait} onExpand={togglePanel} agents={side.agents} onOpenSide={openSide}
                {...(line === undefined ? {} : { monologueLine: line })} />
            )}
          </div>
          {showSide && (
            <SidePanel state={side} panels={panels} autoCollapsed={autoCollapsed && !autoOverride} onPanels={commitPanels}
              onToggle={toggleSide} tabs={sideTabs} {...(sideRequest === undefined ? {} : { request: sideRequest })} />
          )}
        </div>
      </OpenSideContext.Provider>
      {windowState !== undefined && (
        <StatusBar state={windowState}
          {...(costBrief === undefined ? {} : { cost: costBrief })}
          onOpenCost={() => openSide({ tab: "cost" })}
          onSetMode={(mode) => { api.setMode(mode).catch(warn); }}
          onSetModel={(model) => { api.setModel(model).catch(warn); }}
          listModels={() => api.listModels()} />
      )}
      {carry.phase === "failed" && (
        <div className="overlay">
          <CarryFailedSheet kind={carry.kind} onChoose={(choice) => { api.resolveCarryFailure(choice).catch(warn); }} />
        </div>
      )}
      {overlay !== undefined && (
        <div className="overlay">
          {overlay.kind === "confirm" && (
            <ConfirmStop
              onConfirm={() => {
                setOverlay(undefined);
                // 멈춘 턴 끝에 대기 말이 보내지면 대화를 바꾸지 못한다(새 대화·이어가기 모두 턴 중이면 거절된다).
                // 버리지 않고 입력창으로 되돌린다
                const waiting = queuedRef.current;
                commitQueued(undefined);
                if (waiting !== undefined) setRestored({ ...waiting });
                void (async () => {
                  try {
                    await api.interrupt();
                  } catch (error) {
                    warn(error);
                  }
                  await openSheet(overlay.next);
                })();
              }}
              onCancel={() => setOverlay(undefined)} />
          )}
          {overlay.kind === "persona" && (
            <PersonaSheet mode={overlay.mode} current={persona?.name ?? ""} personas={overlay.personas}
              carry={{ enabled: windowState?.hasRecord === true }}
              {...(windowState === undefined ? {} : { windowId: windowState.windowId })}
              onPick={(name, withCarry) => {
                setOverlay(undefined);
                api.newConversation(name, overlay.mode === "newWindow", withCarry).catch(warn);
              }}
              onCreate={() => { setOverlay(undefined); void createPersona(); }}
              onClose={() => setOverlay(undefined)} />
          )}
          {overlay.kind === "sessions" && (
            <SessionSheet sessions={overlay.sessions} personas={overlay.personas} migrating={migrating}
              onOpen={(id, inNewWindow) => { setOverlay(undefined); api.openSession(id, inNewWindow).catch(warn); }}
              onContinueWith={(session) => setOverlay({
                kind: "continueWith",
                sessionId: session.sessionId,
                // 인격 없이 만든 세션은 지금 인격으로 열린다
                current: session.persona ?? persona?.name ?? "",
                personas: overlay.personas,
              })}
              onClose={() => setOverlay(undefined)} />
          )}
          {overlay.kind === "continueWith" && (
            <PersonaSheet mode="continueWith" current={overlay.current} personas={overlay.personas}
              {...(windowState === undefined ? {} : { windowId: windowState.windowId })}
              onPick={(name) => {
                setOverlay(undefined);
                api.continueWithPersona(overlay.sessionId, name).catch(warn);
              }}
              onCreate={() => setOverlay(undefined)}
              onClose={() => setOverlay(undefined)} />
          )}
          {overlay.kind === "compact" && (
            <CompactPopover busy={busy}
              onCompact={(instruction) => { setOverlay(undefined); api.compact(instruction).catch(warn); }}
              onClose={() => setOverlay(undefined)} />
          )}
        </div>
      )}
    </div>
  );
}
