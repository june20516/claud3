// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { t } from "../src/gui/renderer/messages.js";
import { DiffTab } from "../src/gui/renderer/side/DiffTab.js";
import { FilesTab } from "../src/gui/renderer/side/FilesTab.js";
import { FileViewer } from "../src/gui/renderer/side/FileViewer.js";
import { buildTouchedTree, dotOf, relativePath, touchedDirs } from "../src/gui/renderer/side/fileTree.js";
import type { SideFileApi } from "../src/gui/renderer/side/fileApi.js";
import { GeneratedTab } from "../src/gui/renderer/side/GeneratedTab.js";
import { PlanTab } from "../src/gui/renderer/side/PlanTab.js";
import { initialSideState, type AgentView, type EditRecord, type SidePanelState } from "../src/gui/renderer/side/state.js";
import { WorkTab } from "../src/gui/renderer/side/WorkTab.js";
import type { DirListing, FileView } from "../src/gui/shared/ipc.js";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const ROOT = "/p";

function fakeApi(overrides: Partial<SideFileApi> = {}): SideFileApi {
  return {
    listDir: vi.fn(async (): Promise<DirListing> => ({ entries: [], more: 0 })),
    readFile: vi.fn(async (): Promise<FileView> => ({ kind: "text", text: "" })),
    openPath: vi.fn(async () => true),
    revealPath: vi.fn(async () => true),
    pathsExist: vi.fn(async (paths: string[]) => paths.map(() => true)),
    ...overrides,
  };
}

function edit(toolUseId: string, path: string, at: number, oldText: string, newText: string): EditRecord {
  return { toolUseId, path, at, tool: "Edit", input: { file_path: path, old_string: oldText, new_string: newText }, status: "ok" };
}

function stateWith(extra: Partial<SidePanelState>): SidePanelState {
  return { ...initialSideState(ROOT), ...extra };
}

const timeOf = (at: number): string => new Date(at).toLocaleTimeString("ko-KR", { hour: "numeric", minute: "2-digit" });

describe("fileTree 순수 함수", () => {
  it("relativePath는 루트 안이면 루트 기준, 밖이면 그대로", () => {
    expect(relativePath("/p", "/p/src/a.ts")).toBe("src/a.ts");
    expect(relativePath("/p", "/pq/a.ts")).toBe("/pq/a.ts");
    expect(relativePath("/p", "/p")).toBe(".");
  });

  it("buildTouchedTree는 루트 안 경로로 폴더 먼저·이름순 트리를 만들고 루트 밖은 뺀다", () => {
    const tree = buildTouchedTree("/p", ["/p/src/b.ts", "/p/README.md", "/p/src/a.ts", "/other/x.ts", "/p/src/lib/c.ts"]);
    expect(tree.map((n) => n.name)).toEqual(["src", "README.md"]);
    const src = tree[0];
    expect(src?.isDir).toBe(true);
    expect(src?.path).toBe("/p/src");
    expect(src?.children.map((n) => n.name)).toEqual(["lib", "a.ts", "b.ts"]);
    expect(src?.children[0]?.children.map((n) => n.path)).toEqual(["/p/src/lib/c.ts"]);
  });

  it("touchedDirs는 경로들의 모든 상위 폴더", () => {
    expect([...touchedDirs(["/p/src/lib/a.ts", "/p/b.ts"])].sort()).toEqual(["/p", "/p/src", "/p/src/lib"]);
  });

  it("dotOf: 고친 파일은 edited, 읽은 파일은 read, 폴더는 그 아래 점이 있으면", () => {
    const read = new Set(["/p/src/a.ts", "/p/docs/x.md"]);
    const edited = new Set(["/p/src/b.ts"]);
    const touched = { read, edited, readDirs: touchedDirs(read), editedDirs: touchedDirs(edited) };
    expect(dotOf("/p/src/b.ts", false, touched)).toBe("edited");
    expect(dotOf("/p/src/a.ts", false, touched)).toBe("read");
    expect(dotOf("/p/src/c.ts", false, touched)).toBeUndefined();
    expect(dotOf("/p/src", true, touched)).toBe("edited");
    expect(dotOf("/p/docs", true, touched)).toBe("read");
    expect(dotOf("/p/do", true, touched)).toBeUndefined();
  });
});

describe("DiffTab", () => {
  const AT1 = new Date(2026, 11, 17, 14, 14).getTime();
  const AT2 = new Date(2026, 11, 17, 14, 20).getTime();
  const AT3 = new Date(2026, 11, 17, 14, 30).getTime();
  const state = stateWith({
    edits: [
      edit("e1", "/p/a.ts", AT1, "one", "ONE"),
      edit("e2", "/p/b.ts", AT2, "bee", "BEE"),
      edit("e3", "/p/a.ts", AT3, "two", "TWO"),
    ],
  });

  it("수정이 없으면 아직 없어요", () => {
    render(<DiffTab state={stateWith({})} />);
    expect(screen.getByText(t("sideEmpty"))).toBeTruthy();
  });

  it("파일 목록은 최근순·상대 경로·횟수이고 처음은 최근 파일의 최근 수정", () => {
    render(<DiffTab state={state} />);
    const rows = screen.getAllByTestId("diff-file");
    expect(rows.map((r) => within(r).getByTestId("diff-file-path").textContent)).toEqual(["a.ts", "b.ts"]);
    expect(within(rows[0]!).getByText(t("diffEditCount", { count: 2 }))).toBeTruthy();
    expect(screen.getByTestId("diff-step").textContent).toBe(t("diffStep", { index: 2, total: 2, time: timeOf(AT3) }));
    expect(screen.getByText("TWO")).toBeTruthy();
  });

  it("‹ ›로 같은 파일의 수정을 넘겨 본다", () => {
    render(<DiffTab state={state} />);
    fireEvent.click(screen.getByRole("button", { name: t("diffPrev") }));
    expect(screen.getByTestId("diff-step").textContent).toBe(t("diffStep", { index: 1, total: 2, time: timeOf(AT1) }));
    expect(screen.getByText("ONE")).toBeTruthy();
    expect((screen.getByRole("button", { name: t("diffPrev") }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: t("diffNext") }));
    expect(screen.getByText("TWO")).toBeTruthy();
  });

  it("다른 파일을 고르면 그 파일의 최근 수정", () => {
    render(<DiffTab state={state} />);
    fireEvent.click(screen.getAllByTestId("diff-file")[1]!);
    expect(screen.getByText("BEE")).toBeTruthy();
  });

  it("request.toolUseId가 오면 그 파일의 그 수정을 보인다", () => {
    const { rerender } = render(<DiffTab state={state} />);
    rerender(<DiffTab state={state} request={{ tab: "diff", path: "/p/a.ts", toolUseId: "e1" }} />);
    expect(screen.getByText("ONE")).toBeTruthy();
    rerender(<DiffTab state={state} request={{ tab: "diff", path: "/p/b.ts" }} />);
    expect(screen.getByText("BEE")).toBeTruthy();
  });
});

describe("FilesTab", () => {
  const listing = (entries: { name: string; isDir: boolean; ignored?: boolean }[], dir: string, more = 0): DirListing => ({
    entries: entries.map((e) => ({ name: e.name, path: `${dir}/${e.name}`, isDir: e.isDir, ignored: e.ignored ?? false })),
    more,
  });

  it("루트를 읽어 보이고 폴더는 펼칠 때 listDir, 점과 흐림과 N개 더", async () => {
    const listDir = vi.fn(async (path: string): Promise<DirListing> =>
      path === "/p"
        ? listing([{ name: "src", isDir: true }, { name: ".git", isDir: true }, { name: "dist", isDir: true, ignored: true }, { name: "a.md", isDir: false }], "/p")
        : listing([{ name: "x.ts", isDir: false }], "/p/src", 3),
    );
    const api = fakeApi({ listDir });
    const state = stateWith({ read: ["/p/a.md"], edits: [edit("e1", "/p/src/x.ts", 1, "a", "b")] });
    render(<FilesTab state={state} api={api} />);
    await screen.findByText("src");
    expect(listDir).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(".git")).toBeNull();
    expect(screen.getByText("dist").closest("[data-ignored]")?.getAttribute("data-ignored")).toBe("true");
    expect(screen.getByText("a.md").closest("[data-dot]")?.getAttribute("data-dot")).toBe("read");
    expect(screen.getByText("src").closest("[data-dot]")?.getAttribute("data-dot")).toBe("edited");
    fireEvent.click(screen.getByText("src"));
    await screen.findByText("x.ts");
    expect(listDir).toHaveBeenLastCalledWith("/p/src");
    expect(screen.getByText("x.ts").closest("[data-dot]")?.getAttribute("data-dot")).toBe("edited");
    expect(screen.getByText(t("filesMore", { count: 3 }))).toBeTruthy();
  });

  it("접었다 다시 펼치면 그 폴더를 다시 읽는다", async () => {
    const listDir = vi.fn(async (path: string): Promise<DirListing> =>
      path === "/p" ? listing([{ name: "src", isDir: true }], "/p") : listing([{ name: `f${listDir.mock.calls.length}.ts`, isDir: false }], "/p/src"),
    );
    render(<FilesTab state={stateWith({})} api={fakeApi({ listDir })} />);
    fireEvent.click(await screen.findByText("src"));
    await screen.findByText("f2.ts");
    fireEvent.click(screen.getByText("src"));
    expect(screen.queryByText("f2.ts")).toBeNull();
    fireEvent.click(screen.getByText("src"));
    expect(await screen.findByText("f3.ts")).toBeTruthy();
    expect(listDir).toHaveBeenCalledTimes(3);
  });

  it("루트가 cwd 위 프로젝트 루트면 그 루트를 읽고, 본 파일만 트리도 루트 기준(루트 밖만 뺌)", async () => {
    const api = fakeApi();
    const state = { ...initialSideState("/p/sub", "/p"), read: ["/p/top.ts", "/p/sub/a.ts", "/other/x.ts"] };
    render(<FilesTab state={state} api={api} />);
    await act(async () => {});
    expect(api.listDir).toHaveBeenCalledWith("/p");
    fireEvent.click(screen.getByRole("checkbox"));
    expect(screen.getByText("top.ts")).toBeTruthy();
    expect(screen.getByText("sub")).toBeTruthy();
    expect(screen.queryByText("x.ts")).toBeNull();
  });

  it("루트가 바뀐 뒤 늦게 온 옛 목록은 버린다", async () => {
    let resolveOld: (value: DirListing) => void = () => undefined;
    let first = true;
    const listDir = vi.fn((path: string): Promise<DirListing> => {
      if (first) {
        first = false;
        return new Promise((resolve) => { resolveOld = resolve; });
      }
      return Promise.resolve(listing([{ name: "new.ts", isDir: false }], path));
    });
    const api = fakeApi({ listDir });
    const { rerender } = render(<FilesTab state={stateWith({})} api={api} />);
    rerender(<FilesTab state={{ ...stateWith({}), root: "/q" }} api={api} />);
    rerender(<FilesTab state={stateWith({})} api={api} />);
    await screen.findByText("new.ts");
    await act(async () => { resolveOld(listing([{ name: "old.ts", isDir: false }], "/p")); });
    expect(screen.queryByText("old.ts")).toBeNull();
    expect(screen.getByText("new.ts")).toBeTruthy();
  });

  it("폴더를 읽지 못하면 그 자리에만 읽지 못했어요", async () => {
    const api = fakeApi({ listDir: vi.fn(async () => ({ error: "unreadable" as const })) });
    render(<FilesTab state={stateWith({})} api={api} />);
    expect(await screen.findByText(t("fileUnreadable"))).toBeTruthy();
  });

  it("이 세션에서 본 파일만 토글은 listDir 없이 모은 경로로 트리를 그린다", async () => {
    const api = fakeApi();
    const state = stateWith({ read: ["/p/src/a.ts"], edits: [edit("e1", "/p/b.ts", 1, "a", "b")] });
    render(<FilesTab state={state} api={api} />);
    await waitFor(() => expect(api.listDir).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("checkbox", { name: t("filesTouchedOnly") }));
    expect(screen.getByText("src")).toBeTruthy();
    expect(screen.getByText("a.ts")).toBeTruthy();
    expect(screen.getByText("b.ts")).toBeTruthy();
    expect(api.listDir).toHaveBeenCalledTimes(1);
  });

  it("파일을 누르면 읽기 전용 보기를 열고 뒤로 돌아온다", async () => {
    const api = fakeApi({
      listDir: vi.fn(async () => listing([{ name: "a.md", isDir: false }], "/p")),
      readFile: vi.fn(async () => ({ kind: "text" as const, text: "const x = 1;", language: "ts" })),
    });
    render(<FilesTab state={stateWith({})} api={api} />);
    fireEvent.click(await screen.findByText("a.md"));
    await waitFor(() => expect(document.querySelector("code")?.textContent).toContain("const x = 1;"));
    expect(api.readFile).toHaveBeenCalledWith("/p/a.md");
    fireEvent.click(screen.getByRole("button", { name: t("fileBack") }));
    expect(await screen.findByText("a.md")).toBeTruthy();
  });
});

describe("FileViewer", () => {
  it("텍스트는 language로 하이라이트한 코드 블록", async () => {
    const api = fakeApi({ readFile: vi.fn(async () => ({ kind: "text" as const, text: "const x = 1;\n```inner```", language: "ts" })) });
    const { container } = render(<FileViewer api={api} root={ROOT} path="/p/a.ts" />);
    await waitFor(() => expect(container.querySelector("code.language-ts")).not.toBeNull());
    expect(container.querySelector("code")?.textContent).toContain("```inner```");
  });

  it("파일 이름 언어가 펜스 info에 맞지 않으면 언어를 빼고 그린다", async () => {
    const api = fakeApi({ readFile: vi.fn(async () => ({ kind: "text" as const, text: "본문", language: "x y{" })) });
    const { container } = render(<FileViewer api={api} root={ROOT} path="/p/a" />);
    await waitFor(() => expect(container.querySelector("code")?.textContent).toContain("본문"));
    expect(container.querySelector("code")?.className ?? "").not.toContain("language-");
  });

  it("이미지는 미리보기", async () => {
    const api = fakeApi({ readFile: vi.fn(async () => ({ kind: "image" as const, dataUrl: "data:image/png;base64,AAAA" })) });
    render(<FileViewer api={api} root={ROOT} path="/p/a.png" />);
    const img = await screen.findByRole("img");
    expect(img.getAttribute("src")).toBe("data:image/png;base64,AAAA");
  });

  it("hidden이면 여기서는 보이지 않아요와 기본 앱으로 열기", async () => {
    const api = fakeApi({ readFile: vi.fn(async () => ({ kind: "hidden" as const, reason: "binary" as const })) });
    render(<FileViewer api={api} root={ROOT} path="/p/a.bin" />);
    expect(await screen.findByText(t("fileHidden"))).toBeTruthy();
    const buttons = screen.getAllByRole("button", { name: t("fileOpenDefault") });
    expect(buttons.length).toBe(2);
    fireEvent.click(buttons[1]!);
    expect(api.openPath).toHaveBeenCalledWith("/p/a.bin");
  });

  it("열기·Finder 보기가 실패하면 패널 안 알림", async () => {
    const api = fakeApi({ revealPath: vi.fn(async () => false) });
    render(<FileViewer api={api} root={ROOT} path="/p/a.ts" />);
    fireEvent.click(screen.getByRole("button", { name: t("fileReveal") }));
    expect(await screen.findByText(t("fileOpenFailed"))).toBeTruthy();
    expect(api.revealPath).toHaveBeenCalledWith("/p/a.ts");
  });

  it("프로젝트 밖이면 그 문구", async () => {
    const api = fakeApi({ readFile: vi.fn(async () => ({ kind: "error" as const, reason: "outside" as const })) });
    render(<FileViewer api={api} root={ROOT} path="/x/a.ts" />);
    expect(await screen.findByText(t("fileOutside"))).toBeTruthy();
  });
});

describe("GeneratedTab", () => {
  it("생성물이 없으면 아직 없어요", () => {
    render(<GeneratedTab state={stateWith({})} api={fakeApi()} />);
    expect(screen.getByText(t("sideEmpty"))).toBeTruthy();
  });

  it("최근순으로 보이고 열 때 pathsExist, 없는 파일은 흐리게 지금은 없어요", async () => {
    const pathsExist = vi.fn(async (paths: string[]) => paths.map((p) => p !== "/p/gone.md"));
    const state = stateWith({ generated: [{ path: "/p/gone.md", at: 1 }, { path: "/p/new.md", at: 2 }] });
    render(<GeneratedTab state={state} api={fakeApi({ pathsExist })} />);
    const rows = screen.getAllByTestId("generated-item");
    expect(rows.map((r) => within(r).getByTestId("generated-path").textContent)).toEqual(["new.md", "gone.md"]);
    expect(pathsExist).toHaveBeenCalledWith(["/p/new.md", "/p/gone.md"]);
    expect(await screen.findByText(t("generatedMissing"))).toBeTruthy();
    expect(rows[1]!.className).toContain("missing");
    expect(rows[0]!.className).not.toContain("missing");
  });

  it("누르면 보기, 머리에 열기·Finder에서 보기", async () => {
    const api = fakeApi({ readFile: vi.fn(async () => ({ kind: "text" as const, text: "새 글" })) });
    render(<GeneratedTab state={stateWith({ generated: [{ path: "/p/new.md", at: 1 }] })} api={api} />);
    fireEvent.click(screen.getByTestId("generated-item"));
    expect(await screen.findByText("새 글", { exact: false })).toBeTruthy();
    expect(screen.getByRole("button", { name: t("generatedOpen") })).toBeTruthy();
    expect(screen.getByRole("button", { name: t("fileReveal") })).toBeTruthy();
  });
});

describe("WorkTab", () => {
  const agent = (over: Partial<AgentView> & { agentId: string }): AgentView => ({
    description: over.agentId, status: "running", startedAt: 0, tools: [], ...over,
  });

  it("할 일 요약과 기호", () => {
    const state = stateWith({
      todos: [
        { text: "가", status: "done" },
        { text: "나", status: "in_progress" },
        { text: "다", status: "pending" },
        { text: "라", status: "done" },
      ],
    });
    render(<WorkTab state={state} />);
    expect(screen.getByText(t("workTodoSummary", { total: 4, done: 2 }))).toBeTruthy();
    const marks = screen.getAllByTestId("todo-mark").map((m) => m.textContent);
    expect(marks).toEqual(["●", "◐", "○", "●"]);
  });

  it("내용이 없으면 아직 없어요", () => {
    render(<WorkTab state={stateWith({})} />);
    expect(screen.getByText(t("sideEmpty"))).toBeTruthy();
  });

  it("서브에이전트는 부모 아래 들여 쓰고 진행 중은 펼치고 끝난 것은 접는다", () => {
    vi.useFakeTimers();
    vi.setSystemTime(5_000);
    const state = stateWith({
      agents: [
        agent({ agentId: "a", description: "조사", tools: [{ toolUseId: "t1", name: "Read", summary: "a.ts", status: "ok" }] }),
        agent({ agentId: "b", parentAgentId: "a", description: "하위", status: "done", startedAt: 0, endedAt: 2_000,
          tools: [{ toolUseId: "t2", name: "Grep", summary: "foo", status: "ok" }] }),
      ],
    });
    render(<WorkTab state={state} />);
    const rows = screen.getAllByTestId("agent-row");
    expect(rows.map((r) => r.getAttribute("data-depth"))).toEqual(["0", "1"]);
    expect(within(rows[0]!).getByText(t("workAgentRunning"))).toBeTruthy();
    expect(within(rows[1]!).getByText(t("workAgentDone"))).toBeTruthy();
    expect(screen.getByText("a.ts")).toBeTruthy();
    expect(screen.queryByText("foo")).toBeNull();
    expect(within(rows[1]!).getByText(t("workElapsedSec", { s: 2 }))).toBeTruthy();
  });

  it("진행 중이면 경과 시간을 1초마다 갱신하고, 없으면 타이머를 두지 않는다", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const running = stateWith({ agents: [agent({ agentId: "a", startedAt: 0 })] });
    const { rerender, unmount } = render(<WorkTab state={running} />);
    expect(screen.getByText(t("workElapsedSec", { s: 1 }))).toBeTruthy();
    act(() => { vi.advanceTimersByTime(1_000); });
    expect(screen.getByText(t("workElapsedSec", { s: 2 }))).toBeTruthy();
    rerender(<WorkTab state={stateWith({ agents: [agent({ agentId: "a", status: "done", startedAt: 0, endedAt: 2_000 })] })} />);
    expect(vi.getTimerCount()).toBe(0);
    rerender(<WorkTab state={running} />);
    expect(vi.getTimerCount()).toBe(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("사용자가 접은 진행 중 줄은 접힌 채로, 끝나도 사용자가 편 줄은 펼친 채로", () => {
    const tools = [{ toolUseId: "t1", name: "Read", summary: "a.ts", status: "ok" as const }];
    const { rerender } = render(<WorkTab state={stateWith({ agents: [agent({ agentId: "a", tools }), agent({ agentId: "b", tools: [{ ...tools[0]!, toolUseId: "t2", summary: "b.ts" }] })] })} />);
    const toggles = screen.getAllByTestId("agent-toggle");
    fireEvent.click(toggles[0]!);
    expect(screen.queryByText("a.ts")).toBeNull();
    rerender(<WorkTab state={stateWith({ agents: [agent({ agentId: "a", tools, status: "done", endedAt: 1 }), agent({ agentId: "b", status: "done", endedAt: 1, tools: [{ ...tools[0]!, toolUseId: "t2", summary: "b.ts" }] })] })} />);
    expect(screen.queryByText("a.ts")).toBeNull();
    expect(screen.queryByText("b.ts")).toBeNull();
    fireEvent.click(screen.getAllByTestId("agent-toggle")[1]!);
    expect(screen.getByText("b.ts")).toBeTruthy();
  });

  it("request.agentId면 그 줄을 펼치고 스크롤", () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    const tools = [{ toolUseId: "t1", name: "Read", summary: "a.ts", status: "ok" as const }];
    const state = stateWith({ agents: [agent({ agentId: "a", status: "done", endedAt: 1, tools })] });
    const { rerender } = render(<WorkTab state={state} />);
    expect(screen.queryByText("a.ts")).toBeNull();
    rerender(<WorkTab state={state} request={{ tab: "work", agentId: "a" }} />);
    expect(screen.getByText("a.ts")).toBeTruthy();
    expect(scroll).toHaveBeenCalled();
  });
});

describe("PlanTab", () => {
  it("계획을 마크다운으로", () => {
    const { container } = render(<PlanTab state={stateWith({ plan: "# 계획\n\n- 하나" })} />);
    expect(container.querySelector("h1")?.textContent).toBe("계획");
    expect(screen.getByText("하나")).toBeTruthy();
  });
});
