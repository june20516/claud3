import { mkdtemp, readFile, readdir, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  RECENT_PROJECT_LIMIT,
  createAppStateStore,
  panelsStateMessage,
  parseAppState,
  touchRecentProject,
  withManageBounds,
  type AppState,
} from "../src/gui/main/appState.js";
import { defaultPanels } from "../src/gui/shared/ipc.js";

const DEFAULT: AppState = { recentProjects: [], panels: defaultPanels() };

let dir: string;
let file: string;
let warnings: string[];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "app-state-"));
  file = join(dir, "gui", "state.json");
  warnings = [];
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const open = () => createAppStateStore({ file, onWarning: (m) => warnings.push(m) });

describe("parseAppState 보조 패널 항목", () => {
  it("새 항목을 읽는다", () => {
    const state = parseAppState(
      {
        panels: {
          sideWidth: 500, sideCollapsed: true, sideTab: "cost",
          summaryBlocks: [{ id: "plan", collapsed: true }], portrait: { x: 0.5, y: 1 },
        },
      },
      () => undefined,
    );
    expect(state.panels.sideWidth).toBe(500);
    expect(state.panels.sideCollapsed).toBe(true);
    expect(state.panels.sideTab).toBe("cost");
    expect(state.panels.summaryBlocks[0]).toEqual({ id: "plan", collapsed: true });
    expect(state.panels.summaryBlocks).toHaveLength(6);
    expect(state.panels.portrait).toEqual({ x: 0.5, y: 1 });
  });

  it("깨진 항목은 그 항목만 기본값으로 두고 경고한다", () => {
    const warn: string[] = [];
    const state = parseAppState(
      { panels: { personaWidth: 300, sideWidth: -1, sideTab: "nope", portrait: { x: 2, y: 0 }, sideCollapsed: true } },
      (m) => warn.push(m),
    );
    expect(state.panels.personaWidth).toBe(300);
    expect(state.panels.sideWidth).toBe(360);
    expect(state.panels.sideTab).toBe("summary");
    expect(state.panels.portrait).toEqual({ x: 0, y: 0 });
    expect(state.panels.sideCollapsed).toBe(true);
    expect(warn).toHaveLength(3);
    const blocks: string[] = [];
    expect(parseAppState({ panels: { summaryBlocks: "x" } }, (m) => blocks.push(m)).panels.summaryBlocks).toEqual(defaultPanels().summaryBlocks);
    expect(blocks).toHaveLength(1);
    expect(parseAppState({ panels: { portrait: { x: Number.NaN, y: 0 } } }, () => undefined).panels.portrait).toEqual({ x: 0, y: 0 });
  });
});

describe("withManageBounds", () => {
  const bounds = { x: 1, y: 2, width: 900, height: 600 };

  it("관리 창 기록이 없으면 기본 화면과 함께 창 크기를 남긴다", () => {
    const state = parseAppState({}, () => undefined);
    expect(withManageBounds(state, bounds).manage).toEqual({ section: "settings:keys", bounds });
  });

  it("마지막 화면은 두고 창 크기만 바꾼다", () => {
    const state = parseAppState({ manage: { section: "settings:cost" } }, () => undefined);
    const next = withManageBounds(state, bounds);
    expect(next.manage).toEqual({ section: "settings:cost", bounds });
    expect(state.manage).toEqual({ section: "settings:cost" });
  });
});

describe("parseAppState 관리 창", () => {
  it("화면과 창 크기를 읽는다", () => {
    const state = parseAppState(
      { manage: { section: "settings:cost", bounds: { x: 1, y: 2, width: 900, height: 600 } } },
      () => undefined,
    );
    expect(state.manage).toEqual({ section: "settings:cost", bounds: { x: 1, y: 2, width: 900, height: 600 } });
  });

  it("목록 밖 화면은 기본값(연동과 키)이고 맞는 창 크기는 남긴다", () => {
    const warn: string[] = [];
    const state = parseAppState(
      { manage: { section: "settings:nope", bounds: { x: 0, y: 0, width: 800, height: 500 } } },
      (m) => warn.push(m),
    );
    expect(state.manage).toEqual({ section: "settings:keys", bounds: { x: 0, y: 0, width: 800, height: 500 } });
    expect(warn.length).toBe(1);
  });

  it("틀린 창 크기만 버린다", () => {
    const state = parseAppState({ manage: { section: "persona", bounds: { x: 0, y: 0, width: 0, height: 1 } } }, () => undefined);
    expect(state.manage).toEqual({ section: "persona" });
  });

  it("없으면 manage도 없다", () => {
    expect(parseAppState({}, () => undefined).manage).toBeUndefined();
  });
});

describe("parseAppState", () => {
  it("recentProjects에 섞인 잘못된 항목만 버리고 모르는 최상위 키는 버린다", () => {
    const warn: string[] = [];
    const state = parseAppState(
      {
        recentProjects: ["문자열", { path: "/a", lastUsedAt: "2026-01-01T00:00:00.000Z", lastPersona: "유리" }, { path: 1 }],
        lastPersona: "유리",
        panels: { personaWidth: 300, personaCollapsed: true },
        windowBounds: { x: 1, y: 2, width: 3, height: 4 },
        unknownKey: 1,
      },
      (m) => warn.push(m),
    );
    expect(state.recentProjects).toEqual([{ path: "/a", lastUsedAt: "2026-01-01T00:00:00.000Z", lastPersona: "유리" }]);
    expect(state.panels).toEqual({ ...defaultPanels(), personaWidth: 300, personaCollapsed: true });
    expect(state.windowBounds).toEqual({ x: 1, y: 2, width: 3, height: 4 });
    expect("unknownKey" in state).toBe(false);
    expect(warn.length).toBeGreaterThan(0);
  });

  it("0 이하인 폭·높이는 버리고 x·y 음수는 받는다", () => {
    const state = parseAppState(
      { panels: { personaWidth: 0 }, windowBounds: { x: -1200, y: -5, width: 0, height: 100 } },
      () => undefined,
    );
    expect(state.panels.personaWidth).toBe(280);
    expect(state.windowBounds).toBeUndefined();
    const ok = parseAppState({ panels: { personaWidth: -3 }, windowBounds: { x: -1200, y: -5, width: 800, height: 600 } }, () => undefined);
    expect(ok.panels.personaWidth).toBe(280);
    expect(ok.windowBounds).toEqual({ x: -1200, y: -5, width: 800, height: 600 });
  });

  it("객체가 아니면 기본값", () => {
    expect(parseAppState([], () => undefined)).toEqual(DEFAULT);
  });
});

describe("createAppStateStore", () => {
  it("파일이 없으면 기본값", async () => {
    expect(await open().read()).toEqual(DEFAULT);
    expect(warnings).toEqual([]);
  });

  it("깨진 JSON은 경고 한 번 뒤 기본값, 다음 update가 정상 파일로 덮는다", async () => {
    await mkdir(join(dir, "gui"), { recursive: true });
    await writeFile(file, "{깨짐", "utf8");
    const store = open();
    expect(await store.read()).toEqual(DEFAULT);
    expect(await store.read()).toEqual(DEFAULT);
    expect(warnings).toHaveLength(1);
    await store.update((s) => ({ ...s, lastPersona: "유리" }));
    expect(JSON.parse(await readFile(file, "utf8")).lastPersona).toBe("유리");
  });

  it("동시에 update 두 번 해도 두 변경이 모두 남는다", async () => {
    const store = open();
    await Promise.all([
      store.update((s) => ({ ...s, lastPersona: "유리" })),
      store.update((s) => ({ ...s, panels: { ...s.panels, personaWidth: 400 } })),
    ]);
    const state = await open().read();
    expect(state.lastPersona).toBe("유리");
    expect(state.panels.personaWidth).toBe(400);
  });

  it("쓰기가 실패하면 임시 파일을 남기지 않고 다음 update는 계속 동작한다", async () => {
    const store = open();
    await store.update((s) => ({ ...s, lastPersona: "원래" }));
    // 임시 파일 경로(<file>.tmp-*)를 디렉터리가 막게 해 쓰기를 실패시킨다: rename 대상이 비어 있지 않은 디렉터리
    await rm(file);
    await mkdir(join(file, "막음"), { recursive: true });
    await expect(store.update((s) => ({ ...s, lastPersona: "새것" }))).rejects.toThrow();
    const names = await readdir(join(dir, "gui"));
    expect(names.filter((n) => n.includes(".tmp-"))).toEqual([]);
    // 실패한 update 뒤에도 다음 update는 계속 동작한다
    await rm(file, { recursive: true });
    await store.update((s) => ({ ...s, lastPersona: "복구" }));
    expect((await open().read()).lastPersona).toBe("복구");
  });
});

describe("touchRecentProject", () => {
  const now = new Date("2026-12-17T01:02:03.000Z");

  it("같은 경로를 맨 앞으로 옮기고 인격·시각과 앱 전체 lastPersona를 갱신한다", () => {
    const base: AppState = {
      ...DEFAULT,
      recentProjects: [
        { path: "/a", lastUsedAt: "2026-01-01T00:00:00.000Z" },
        { path: "/b", lastUsedAt: "2026-01-02T00:00:00.000Z", lastPersona: "옛" },
      ],
    };
    const next = touchRecentProject(base, "/b", "유리", now);
    expect(next.recentProjects.map((p) => p.path)).toEqual(["/b", "/a"]);
    expect(next.recentProjects[0]).toEqual({ path: "/b", lastUsedAt: now.toISOString(), lastPersona: "유리" });
    expect(next.lastPersona).toBe("유리");
    expect(base.recentProjects[0]?.path).toBe("/a");
  });

  it("21개째는 잘린다", () => {
    let state = DEFAULT;
    for (let i = 0; i <= RECENT_PROJECT_LIMIT; i += 1) state = touchRecentProject(state, `/p${i}`, "유리", now);
    expect(state.recentProjects).toHaveLength(RECENT_PROJECT_LIMIT);
    expect(state.recentProjects[0]?.path).toBe(`/p${RECENT_PROJECT_LIMIT}`);
    expect(state.recentProjects.some((p) => p.path === "/p0")).toBe(false);
  });
});

describe("panelsStateMessage", () => {
  it("앱 상태의 패널 값을 panels:state 메시지로 만든다(ready 때 main이 보냄)", async () => {
    const store = open();
    await store.update((state) => ({ ...state, panels: { ...defaultPanels(), personaWidth: 333, personaCollapsed: true } }));
    expect(await panelsStateMessage(store)).toEqual({ channel: "panels:state", panels: { ...defaultPanels(), personaWidth: 333, personaCollapsed: true } });
  });
  it("파일이 없으면 기본값", async () => {
    expect(await panelsStateMessage(open())).toEqual({ channel: "panels:state", panels: DEFAULT.panels });
  });
});
