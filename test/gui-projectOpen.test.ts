import { describe, expect, it } from "vitest";
import { choosePersona, orderPersonaNames, recentProjectCards, sessionCards } from "../src/gui/main/projectOpen.js";
import { defaultPanels } from "../src/gui/shared/ipc.js";
import type { AppState } from "../src/gui/main/appState.js";

describe("choosePersona", () => {
  it("프로젝트 마지막 인격을 먼저 고른다", () => {
    expect(choosePersona({ project: { lastPersona: "mio" }, appLastPersona: "yuri", personas: ["mio", "yuri"] })).toBe("mio");
  });

  it("프로젝트 인격이 목록에 없으면 앱 마지막 인격", () => {
    expect(choosePersona({ project: { lastPersona: "gone" }, appLastPersona: "yuri", personas: ["mio", "yuri"] })).toBe("yuri");
  });

  it("둘 다 없으면 이름순 첫 인격", () => {
    expect(choosePersona({ project: { lastPersona: "x" }, appLastPersona: "y", personas: ["b", "a"] })).toBe("a");
    expect(choosePersona({ personas: ["b", "a"] })).toBe("a");
  });

  it("빈 목록이면 undefined", () => {
    expect(choosePersona({ project: { lastPersona: "mio" }, appLastPersona: "yuri", personas: [] })).toBeUndefined();
  });
});

function state(partial: Partial<AppState>): AppState {
  return { recentProjects: [], panels: defaultPanels(), ...partial };
}

describe("orderPersonaNames", () => {
  it("앱 마지막 → 최근 프로젝트 순서 → 이름순, 중복 없이", () => {
    const appState = state({
      lastPersona: "yuri",
      recentProjects: [
        { path: "/a", lastUsedAt: "2026-12-17T00:00:00Z", lastPersona: "yuri" },
        { path: "/b", lastUsedAt: "2026-12-16T00:00:00Z", lastPersona: "mio" },
        { path: "/c", lastUsedAt: "2026-12-15T00:00:00Z", lastPersona: "gone" },
      ],
    });
    expect(orderPersonaNames(["zed", "mio", "abe", "yuri"], appState)).toEqual(["yuri", "mio", "abe", "zed"]);
  });
});

describe("recentProjectCards", () => {
  it("폴더 이름을 label로, 홈 아래 경로는 ~로 줄인 pathLabel, 없는 폴더는 missing", () => {
    const appState = state({
      recentProjects: [
        { path: "/w/proj", lastUsedAt: "t1", lastPersona: "mio" },
        { path: "/w/gone", lastUsedAt: "t2" },
        { path: "/other/x", lastUsedAt: "t3" },
      ],
    });
    expect(recentProjectCards(appState, (path) => path !== "/w/gone", "/w")).toEqual([
      { path: "/w/proj", label: "proj", pathLabel: "~/proj", lastUsedAt: "t1", lastPersona: "mio", missing: false },
      { path: "/w/gone", label: "gone", pathLabel: "~/gone", lastUsedAt: "t2", missing: true },
      { path: "/other/x", label: "x", pathLabel: "/other/x", lastUsedAt: "t3", missing: false },
    ]);
  });
});

describe("sessionCards", () => {
  it("실행기가 다른 기록은 이어갈 수 없고, 다른 창에서 열린 세션은 그 창 id를 붙인다", () => {
    const cards = sessionCards(
      [
        { sessionId: "s1", title: "첫 줄\n둘째 줄", lastModified: 2, persona: "mio", runnerId: "claude-sdk" },
        { sessionId: "s2", title: "  ", lastModified: 1, runnerId: "other" },
      ],
      { runnerId: "claude-sdk", windowOfSession: (id) => (id === "s1" ? 3 : undefined) },
    );
    expect(cards).toEqual([
      { sessionId: "s1", title: "첫 줄", lastModified: 2, persona: "mio", resumable: true, openInWindow: 3 },
      { sessionId: "s2", title: "(제목 없음)", lastModified: 1, resumable: false, reason: "다른 실행기로 만든 대화라 이어갈 수 없어요" },
    ]);
  });

  it("지금 세션은 뺀다", () => {
    const cards = sessionCards(
      [{ sessionId: "s1", title: "t", lastModified: 1, runnerId: "claude-sdk" }],
      { runnerId: "claude-sdk", windowOfSession: () => undefined, excludeSessionId: "s1" },
    );
    expect(cards).toEqual([]);
  });
});
