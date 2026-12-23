import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  INVOKE_CHANNELS,
  MAIN_CHANNEL,
  invokeChannel,
  defaultPanels,
  isMainToRenderer,
  mergeSummaryBlocks,
  type AppApi,
  type MainToRenderer,
  type ManageState,
  type WindowState,
} from "../src/gui/shared/ipc.js";
import { effectiveShortcuts } from "../src/gui/shared/shortcuts.js";
import { productName } from "../src/gui/shared/product.js";

type InvokeName = keyof Omit<AppApi, "on" | "pathForFile">;
/** 타입 수준 일치: 어느 한쪽이 빠지면 never가 아니게 되어 컴파일이 깨진다 */
type MissingFromChannels = Exclude<InvokeName, (typeof INVOKE_CHANNELS)[number]>;
const noneMissing: MissingFromChannels extends never ? true : false = true;

const state: WindowState = {
  windowId: 1, cwd: "/p", cwdLabel: "~/p", persona: { name: "a", color: "#fff", face: ":)" } as never,
  mode: "default", phase: "chat", migrating: false, busy: false,
};

const manageState: ManageState = {
  section: "settings:keys",
  keys: { api: { registered: true, changedOn: "2026-12-22", check: "ok" }, admin: { registered: false } },
  general: { permissionMode: "default", showThinking: true, theme: "system", uiLanguage: "system", rulebookNames: ["AGENTS.md"], holidays: [] },
  prices: [{ model: "claude-haiku-5-5", price: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 }, isDefault: true }],
  startingCredit: { usd: 10 },
  sync: { state: "disabled" },
  shortcuts: [{ action: "find", key: "CmdOrCtrl+F", defaultKey: "CmdOrCtrl+F", fixed: false }],
  importPending: 0,
};

const settings = { showThinking: true, language: "ko" as const, shortcuts: effectiveShortcuts() };

const samples: MainToRenderer[] = [
  { channel: "session:event", event: { type: "notice", text: "hi" } as never },
  { channel: "persona:display", display: state.persona },
  { channel: "notice", text: "x", level: "info" },
  { channel: "permission:request", id: 1, request: { toolName: "Bash" } as never },
  { channel: "question:request", id: 2, request: { questions: [], source: "ask_user" } as never },
  { channel: "request:cancel", id: 1 },
  { channel: "command:print", text: "t" },
  { channel: "window:state", state },
  { channel: "settings:changed", settings },
  { channel: "manage:state", state: manageState },
  { channel: "manage:navigate", section: "settings:cost" },
  { channel: "manage:closeRequested" },
  { channel: "manage:quitting" },
  { channel: "ui:open", target: "find" },
  { channel: "find:result", matches: 3, active: 1 },
  { channel: "panels:state", panels: defaultPanels() },
  { channel: "tool:created", toolUseId: "t1" },
  { channel: "cost:summary", cost: { sessionUsd: 0.1, today: { usd: 0.2 }, remaining: { usd: 9, confirmed: false } } },
  { channel: "conversation:reset" },
  { channel: "conversation:resent", items: [{ text: "a" }, { text: "", images: ["/a.png"], imageIds: ["id1"] }] },
  { channel: "carry:state", state: { phase: "idle" } },
  { channel: "carry:state", state: { phase: "summarizing" } },
  { channel: "carry:state", state: { phase: "handoff", toDisplayName: "민준" } },
  { channel: "carry:state", state: { phase: "failed", kind: "summary" } },
  { channel: "carry:state", state: { phase: "failed", kind: "handoff" } },
  { channel: "carry:handoffDone", toDisplayName: "민준" },
  { channel: "greeting:failed" },
];

describe("IPC 계약", () => {
  it("INVOKE_CHANNELS는 AppApi 메서드(on·pathForFile 제외)와 같은 집합이다", () => {
    expect(noneMissing).toBe(true);
    const expected: InvokeName[] = [
      "ready", "send", "interrupt", "compact", "setMode", "setModel", "listModels", "runCommand",
      "answerPermission", "answerQuestion", "listSessions", "listPersonas", "newConversation",
      "openSession", "readHistory", "appendHistory", "listRecentProjects", "openProject",
      "removeRecentProject", "retryApiKey", "setPanels", "findInPage", "stopFindInPage",
      "listDir", "readFile", "openPath", "revealPath", "pathsExist", "costDetail", "setStartingCredit",
      "continueWithPersona", "resolveCarryFailure", "retryGreeting", "prepareAttachment",
      "attachmentThumb",
      "openManage", "manageState", "setManageSection", "saveKey", "deleteKey", "checkKey", "setGeneral",
      "setPrice", "resetPrices", "syncCost", "listAppKeys", "setAppKeyId", "setShortcut", "forceShortcut",
      "resetShortcuts", "setRecordingShortcut",
      "readRulebook", "saveRulebook", "rulebookFiles", "openRulebookFile", "setManageDirty", "closeManage",
      "skillList", "skillFiles", "readSkillFile", "saveSkillFile", "setSkillEnabled", "createSkill", "deleteSkill",
      "revealSkill",
    ];
    expect([...INVOKE_CHANNELS].sort()).toEqual([...expected].sort());
    expect(new Set(INVOKE_CHANNELS).size).toBe(INVOKE_CHANNELS.length);
    expect(invokeChannel("send")).toBe("app:send");
  });

  it("isMainToRenderer는 계약의 메시지만 통과시킨다", () => {
    expect(isMainToRenderer({ channel: "window:state", state })).toBe(true);
    expect(isMainToRenderer({ channel: "x" })).toBe(false);
    expect(isMainToRenderer({ channel: "window:state" })).toBe(false);
    expect(isMainToRenderer({ channel: "window:state", state: { ...state, phase: "error", errorKind: "apiKey" } })).toBe(true);
    expect(isMainToRenderer({ channel: "window:state", state: { ...state, phase: "error", errorKind: "other" } })).toBe(false);
    expect(isMainToRenderer({ channel: "find:result", matches: "3", active: 1 })).toBe(false);
    expect(isMainToRenderer({ channel: "conversation:resent", items: [{ text: 1 }] })).toBe(false);
    expect(isMainToRenderer({ channel: "conversation:resent", items: [{ text: "a", images: [1] }] })).toBe(false);
    expect(isMainToRenderer({ channel: "conversation:resent", items: [{ text: "a", imageIds: [1] }] })).toBe(false);
    expect(isMainToRenderer({ channel: "conversation:resent", items: [{ text: "a", imageIds: "id1" }] })).toBe(false);
    expect(isMainToRenderer({ channel: "notice", text: "x", level: "error" })).toBe(false);
    expect(isMainToRenderer({ channel: "ui:open", target: "nowhere" })).toBe(false);
    expect(isMainToRenderer({ channel: "panels:state", panels: { personaWidth: "280", personaCollapsed: false } })).toBe(false);
    expect(isMainToRenderer({ channel: "panels:state", panels: { personaWidth: 280 } })).toBe(false);
    expect(isMainToRenderer({ channel: "panels:state", panels: { ...defaultPanels(), sideTab: "nope" } })).toBe(false);
    expect(isMainToRenderer({ channel: "tool:created" })).toBe(false);
    expect(isMainToRenderer({ channel: "cost:summary", cost: { sessionUsd: 1 } })).toBe(false);
    expect(isMainToRenderer({ channel: "cost:summary", cost: { sessionUsd: 1, todayUsd: 2, remainingUsd: 3 } })).toBe(false);
    expect(
      isMainToRenderer({ channel: "cost:summary", cost: { sessionUsd: 1, today: { usd: 2 }, remaining: { usd: 3 } } }),
    ).toBe(false);
    const summary = (today: Record<string, unknown>) =>
      isMainToRenderer({ channel: "cost:summary", cost: { sessionUsd: 1, today, remaining: { usd: 3, confirmed: true } } });
    expect(summary({ usd: 2, confirmedUsd: 1, estimatedUsd: 1, confirmedUntil: "2026-12-22T09:00:00.000Z" })).toBe(true);
    expect(summary({ usd: 2, confirmedUsd: "1" })).toBe(false);
    expect(summary({ usd: 2, estimatedUsd: null })).toBe(false);
    expect(summary({ usd: 2, confirmedUntil: 5 })).toBe(false);
    expect(isMainToRenderer({ channel: "ui:open", target: "toggleSidePanel" })).toBe(true);
    expect(isMainToRenderer(null)).toBe(false);
    expect(isMainToRenderer("window:state")).toBe(false);
    for (const sample of samples) expect(isMainToRenderer(sample)).toBe(true);
  });

  it("isMainToRenderer는 settings:changed의 새 모양만 받는다", () => {
    const changed = (value: unknown): boolean => isMainToRenderer({ channel: "settings:changed", settings: value });
    expect(changed({ ...settings, language: "en" })).toBe(true);
    expect(changed({ showThinking: true })).toBe(false);
    expect(changed({ ...settings, language: "system" })).toBe(false);
    expect(changed({ ...settings, shortcuts: {} })).toBe(false);
    expect(changed({ ...settings, shortcuts: { ...settings.shortcuts, find: 1 } })).toBe(false);
  });

  it("isMainToRenderer는 manage:state의 필수 필드를 본다", () => {
    const manage = (value: unknown): boolean => isMainToRenderer({ channel: "manage:state", state: value });
    expect(manage(manageState)).toBe(true);
    expect(manage(undefined)).toBe(false);
    expect(manage({ ...manageState, section: "settings:nope" })).toBe(false);
    for (const key of ["keys", "general", "prices", "startingCredit", "sync", "shortcuts", "importPending"]) {
      expect(manage({ ...manageState, [key]: undefined })).toBe(false);
    }
  });

  it("isMainToRenderer는 manage:navigate의 화면 이름을 본다", () => {
    const navigate = (value: unknown): boolean => isMainToRenderer({ channel: "manage:navigate", section: value });
    expect(navigate("settings:keys")).toBe(true);
    expect(navigate("settings:nope")).toBe(false);
    expect(navigate(undefined)).toBe(false);
  });

  it("isMainToRenderer는 carry 메시지의 phase별 필수 필드를 본다", () => {
    const carry = (value: unknown): boolean => isMainToRenderer({ channel: "carry:state", state: value });
    expect(carry(undefined)).toBe(false);
    expect(carry({ phase: "waiting" })).toBe(false);
    expect(carry({ phase: "handoff" })).toBe(false);
    expect(carry({ phase: "handoff", toDisplayName: 1 })).toBe(false);
    expect(carry({ phase: "failed" })).toBe(false);
    expect(carry({ phase: "failed", kind: "other" })).toBe(false);
    expect(isMainToRenderer({ channel: "carry:handoffDone" })).toBe(false);
  });

  it("모든 메시지는 structuredClone을 통과한다", () => {
    for (const sample of samples) expect(structuredClone(sample)).toEqual(sample);
  });

  it("mergeSummaryBlocks는 모르는 id·중복을 버리고 빠진 id를 기본 순서로 끝에 붙인다", () => {
    expect(mergeSummaryBlocks(undefined)).toEqual(defaultPanels().summaryBlocks);
    expect(
      mergeSummaryBlocks([
        { id: "cost", collapsed: true },
        { id: "nope", collapsed: true },
        { id: "cost", collapsed: false },
        "x",
        { id: "diff", collapsed: "yes" },
      ]),
    ).toEqual([
      { id: "cost", collapsed: true },
      { id: "diff", collapsed: false },
      { id: "work", collapsed: false },
      { id: "generated", collapsed: false },
      { id: "files", collapsed: false },
      { id: "plan", collapsed: false },
    ]);
  });

  it("defaultPanels 기본값", () => {
    expect(defaultPanels()).toMatchObject({ sideWidth: 360, sideCollapsed: false, sideTab: "summary", portrait: { x: 0, y: 0 } });
    expect(defaultPanels().summaryBlocks.map((b) => b.id)).toEqual(["diff", "work", "cost", "generated", "files", "plan"]);
  });

  it("productName은 앱 이름을 그대로 돌려준다", () => {
    expect(productName({ getName: () => "앱" })).toBe("앱");
  });
});

const electron = vi.hoisted(() => {
  const listeners = new Set<(event: unknown, value: unknown) => void>();
  return {
    exposed: {} as Record<string, unknown>,
    listeners,
    invoke: vi.fn(async () => undefined),
    getPathForFile: vi.fn(() => "/real/path"),
  };
});

vi.mock("electron", () => ({
  contextBridge: { exposeInMainWorld: (name: string, api: unknown) => { electron.exposed[name] = api; } },
  ipcRenderer: {
    invoke: electron.invoke,
    on: (_: string, l: (event: unknown, value: unknown) => void) => { electron.listeners.add(l); },
    removeListener: (_: string, l: (event: unknown, value: unknown) => void) => { electron.listeners.delete(l); },
  },
  webUtils: { getPathForFile: electron.getPathForFile },
}));

describe("preload", () => {
  let api: AppApi;
  beforeEach(async () => {
    electron.invoke.mockClear();
    await import("../src/gui/preload/index.js");
    api = electron.exposed.app as AppApi;
  });

  it("app 하나만 노출하고 모든 메서드가 있다", () => {
    expect(Object.keys(electron.exposed)).toEqual(["app"]);
    for (const name of INVOKE_CHANNELS) expect(typeof api[name]).toBe("function");
  });

  it("모든 invoke 메서드가 같은 순서의 인자로 app:<이름>에 전달된다", async () => {
    const table: { [K in InvokeName]: Parameters<AppApi[K]> } = {
      ready: [],
      send: ["a", ["/f"], ["img1"]],
      interrupt: [],
      compact: ["지시"],
      setMode: ["plan"],
      setModel: ["m1"],
      listModels: [],
      runCommand: ["/cost"],
      answerPermission: [7, "always"],
      answerQuestion: [2, undefined],
      listSessions: [],
      listPersonas: [],
      newConversation: ["p", true, true],
      openSession: ["s1", false],
      readHistory: [],
      appendHistory: ["줄"],
      listRecentProjects: [],
      openProject: ["/p"],
      removeRecentProject: ["/p"],
      retryApiKey: [],
      setPanels: [{ ...defaultPanels(), personaWidth: 200, personaCollapsed: true }],
      findInPage: ["찾기", false],
      stopFindInPage: [],
      listDir: ["/p"],
      readFile: ["/p/a.ts"],
      openPath: ["/p/a.ts"],
      revealPath: ["/p/a.ts"],
      pathsExist: [["/p/a", "/p/b"]],
      costDetail: [],
      setStartingCredit: [50],
      continueWithPersona: ["s1", "p"],
      resolveCarryFailure: ["retry"],
      retryGreeting: [],
      prepareAttachment: [{ name: "a.png", bytes: new Uint8Array([1]) }],
      attachmentThumb: ["/c/a.png"],
      openManage: ["settings:cost"],
      manageState: [],
      setManageSection: ["persona"],
      saveKey: ["api", "값"],
      deleteKey: ["admin"],
      checkKey: ["api"],
      setGeneral: [{ showThinking: false }],
      setPrice: ["claude-haiku-5-5", null],
      resetPrices: [],
      syncCost: [],
      listAppKeys: [],
      setAppKeyId: ["apikey_1"],
      setShortcut: ["find", null],
      forceShortcut: ["find", "CmdOrCtrl+J"],
      resetShortcuts: [],
      setRecordingShortcut: [true],
      readRulebook: [],
      saveRulebook: ["# 룰", "v1", false],
      rulebookFiles: ["/p"],
      openRulebookFile: ["/p/AGENTS.md"],
      setManageDirty: [true],
      closeManage: [],
      skillList: ["/p"],
      skillFiles: ["/s/x"],
      readSkillFile: ["/s/x", "SKILL.md"],
      saveSkillFile: ["/s/x", "SKILL.md", "글", "v1", false],
      setSkillEnabled: ["/s/x", false],
      createSkill: ["x", "설명"],
      deleteSkill: ["/s/x"],
      revealSkill: ["/s/x"],
    };
    expect(Object.keys(table).sort()).toEqual([...INVOKE_CHANNELS].sort());
    for (const name of INVOKE_CHANNELS) {
      electron.invoke.mockClear();
      const args = table[name] as unknown[];
      await (api[name] as (...a: unknown[]) => Promise<unknown>)(...args);
      expect(electron.invoke).toHaveBeenCalledTimes(1);
      expect(electron.invoke).toHaveBeenCalledWith(`app:${name}`, ...args);
    }
  });

  it("on은 계약의 메시지만 리스너에 넘기고 구독을 풀 수 있다", () => {
    const received: MainToRenderer[] = [];
    const off = api.on((m) => received.push(m));
    expect(MAIN_CHANNEL).toBe("app:message");
    const [listener] = [...electron.listeners];
    listener?.({}, { channel: "x" });
    listener?.({}, samples[2]);
    listener?.({}, { channel: "conversation:reset" });
    expect(received).toEqual([samples[2], { channel: "conversation:reset" }]);
    off();
    expect(electron.listeners.size).toBe(0);
  });

  it("pathForFile은 webUtils를 쓴다", () => {
    expect(api.pathForFile({} as File)).toBe("/real/path");
  });
});
