import { chmod, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createRulebookPage, type RulebookPageDeps } from "../src/gui/main/rulebookPage.js";
import { createHarnessStore, rulebookVersion } from "../src/harness/store/store.js";
import { RULEBOOK_MAX_BYTES } from "../src/gui/shared/ipc.js";

let root: string;
let home: string;
let configDir: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "rulebook page "));
  home = join(root, "home");
  configDir = join(home, ".config", "app");
  await mkdir(configDir, { recursive: true });
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function page(over: Partial<RulebookPageDeps> = {}) {
  const store = createHarnessStore({ configDir, onWarning: () => undefined });
  const deps: RulebookPageDeps = {
    store,
    rulebookNames: () => ["AGENTS.md", "CLAUDE.md"],
    recentProjects: async () => [],
    homeDir: home,
    shell: { openPath: vi.fn(async () => ""), showItemInFolder: vi.fn() },
    onWarning: () => undefined,
    ...over,
  };
  return { page: createRulebookPage(deps), deps, store };
}

/** .git이 있는 프로젝트 폴더와 그 안의 룰북 파일들 */
async function project(name: string, files: Record<string, string>): Promise<string> {
  const dir = join(home, name);
  await mkdir(join(dir, ".git"), { recursive: true });
  for (const [file, text] of Object.entries(files)) {
    await mkdir(join(dir, file, ".."), { recursive: true });
    await writeFile(join(dir, file), text);
  }
  return dir;
}

describe("룰북 읽기·저장", () => {
  it("파일이 없으면 빈 글과 빈 글의 version", async () => {
    const { page: p } = page();
    expect(await p.read()).toEqual({ text: "", version: rulebookVersion("") });
  });

  it("읽기 실패면 read 오류 코드", async () => {
    const { store } = page();
    const failing = { ...store, readRulebook: async () => Promise.reject(new Error("EACCES")) };
    const { page: p } = page({ store: failing });
    expect(await p.read()).toEqual({ error: "read" });
  });

  it("바탕이 맞으면 저장하고 새 version, 다르면 conflict, force면 덮어씀", async () => {
    const { page: p, store } = page();
    const first = await p.save("# 하나", rulebookVersion(""), false);
    expect(first).toEqual({ ok: true, version: rulebookVersion("# 하나") });
    await store.writeRulebook("다른 곳");
    expect(await p.save("# 둘", rulebookVersion("# 하나"), false)).toEqual({ ok: false, reason: "conflict" });
    expect(await store.readRulebook()).toBe("다른 곳");
    expect(await p.save("# 둘", rulebookVersion("# 하나"), true)).toEqual({ ok: true, version: rulebookVersion("# 둘") });
    expect(await readFile(store.paths.rulebook, "utf8")).toBe("# 둘");
  });

  it("1MB(UTF-8 바이트)를 넘으면 저장하지 않고 tooLarge", async () => {
    const { page: p, store } = page();
    // 한글 한 글자는 3바이트: 글자 수로는 상한 아래지만 바이트로는 넘는다
    const text = "가".repeat(Math.floor(RULEBOOK_MAX_BYTES / 3) + 1);
    expect(await p.save(text, rulebookVersion(""), false)).toEqual({ ok: false, reason: "tooLarge" });
    expect(await store.readRulebook()).toBe("");
    expect((await p.save("a".repeat(RULEBOOK_MAX_BYTES), rulebookVersion(""), false)).ok).toBe(true);
  });

  it("쓰기가 던지면 write", async () => {
    const { store } = page();
    const failing = { ...store, writeRulebookIf: async () => Promise.reject(new Error("EROFS")) };
    const { page: p } = page({ store: failing });
    expect(await p.save("x", rulebookVersion(""), false)).toEqual({ ok: false, reason: "write" });
  });
});

describe("읽는 파일 목록", () => {
  it("최근 프로젝트가 없으면 고르기 없이 전역만, 비었으면 empty", async () => {
    const { page: p, store } = page();
    expect(await p.files()).toEqual({
      projects: [],
      files: [{ path: store.paths.rulebook, display: "~/.config/app/harness/AGENTS.md", kind: "global", empty: true }],
    });
  });

  it("기본은 가장 최근 프로젝트, 대화와 같은 순서(전역 → AGENTS.md → CLAUDE.md → .claude/CLAUDE.md)", async () => {
    const a = await project("a", { "AGENTS.md": "에이", "CLAUDE.md": "씨", ".claude/CLAUDE.md": "닷" });
    const b = await project("b", { "AGENTS.md": "비" });
    const { page: p, store } = page({ recentProjects: async () => [a, b] });
    await store.writeRulebook("전역");
    const result = await p.files();
    expect(result).toEqual({
      projects: [
        { path: a, label: "a" },
        { path: b, label: "b" },
      ],
      selected: a,
      files: [
        { path: store.paths.rulebook, display: "~/.config/app/harness/AGENTS.md", kind: "global", empty: false },
        { path: join(a, "AGENTS.md"), display: "~/a/AGENTS.md", kind: "project", empty: false },
        { path: join(a, "CLAUDE.md"), display: "~/a/CLAUDE.md", kind: "project", empty: false },
        { path: join(a, ".claude", "CLAUDE.md"), display: "~/a/.claude/CLAUDE.md", kind: "project", empty: false },
      ],
    });
  });

  it("고른 프로젝트가 목록에 있으면 그것, 없으면 가장 최근", async () => {
    const a = await project("a", { "AGENTS.md": "에이" });
    const b = await project("b", { "CLAUDE.md": "비" });
    const { page: p } = page({ recentProjects: async () => [a, b] });
    const picked = await p.files(b);
    expect("selected" in picked && picked.selected).toBe(b);
    const outside = await p.files(join(root, "모르는 곳"));
    expect("selected" in outside && outside.selected).toBe(a);
  });

  it("이름 설정을 따르고, 프로젝트 루트는 .git이 있는 위 폴더", async () => {
    const a = await project("a", { "AGENTS.md": "에이", "CLAUDE.md": "씨" });
    const inner = join(a, "pkg");
    await mkdir(inner);
    await writeFile(join(inner, "AGENTS.md"), "하위");
    const { page: p } = page({ recentProjects: async () => [inner], rulebookNames: () => ["CLAUDE.md"] });
    const result = await p.files();
    if ("error" in result) throw new Error("목록 실패");
    expect(result.files.map((file) => file.display)).toEqual(["~/.config/app/harness/AGENTS.md", "~/a/CLAUDE.md"]);
  });

  it("목록을 만들다 던지면 read 오류 코드", async () => {
    const { page: p } = page({ recentProjects: async () => Promise.reject(new Error("깨짐")) });
    expect(await p.files()).toEqual({ error: "read" });
  });
});

function fakeShell(openResult: string | Promise<string> = "") {
  return { openPath: vi.fn(async () => openResult), showItemInFolder: vi.fn() };
}

describe("열기", () => {
  it("마지막 목록에 든 경로만 연다(링크를 푼 실제 경로로)", async () => {
    const a = await project("a", { "AGENTS.md": "에이" });
    const shell = fakeShell();
    const { page: p } = page({ recentProjects: async () => [a], shell });
    expect(await p.open(join(a, "AGENTS.md"))).toBe(false);
    await p.files();
    expect(await p.open(join(a, "AGENTS.md"))).toBe(true);
    expect(await p.open(join(a, "README.md"))).toBe(false);
    expect(shell.openPath).toHaveBeenCalledTimes(1);
    expect(shell.openPath).toHaveBeenCalledWith(await realpath(join(a, "AGENTS.md")));
  });

  it(".md가 아니면 목록에 있어도 열지 않는다", async () => {
    const a = await project("a", { "RULES.txt": "규칙" });
    const shell = fakeShell();
    const { page: p } = page({ recentProjects: async () => [a], rulebookNames: () => ["RULES.txt"], shell });
    const result = await p.files();
    if ("error" in result) throw new Error("목록 실패");
    expect(result.files.map((file) => file.path)).toContain(join(a, "RULES.txt"));
    expect(await p.open(join(a, "RULES.txt"))).toBe(false);
    expect(shell.openPath).not.toHaveBeenCalled();
  });

  it("링크가 실행 파일을 가리키면 열지 않고 Finder에서 위치만 보인다", async () => {
    const a = await project("a", { "tools/run.command": "echo hi" });
    await symlink(join(a, "tools", "run.command"), join(a, "AGENTS.md"));
    const shell = fakeShell();
    const { page: p } = page({ recentProjects: async () => [a], shell });
    const result = await p.files();
    if ("error" in result) throw new Error("목록 실패");
    expect(result.files.map((file) => file.path)).toContain(join(a, "AGENTS.md"));
    expect(await p.open(join(a, "AGENTS.md"))).toBe(true);
    expect(shell.openPath).not.toHaveBeenCalled();
    expect(shell.showItemInFolder).toHaveBeenCalledWith(await realpath(join(a, "tools", "run.command")));
  });

  it("링크가 .md가 아닌 파일을 가리키면 열지 않는다", async () => {
    const a = await project("a", { "notes.txt": "글" });
    await symlink(join(a, "notes.txt"), join(a, "AGENTS.md"));
    const shell = fakeShell();
    const { page: p } = page({ recentProjects: async () => [a], shell });
    await p.files();
    expect(await p.open(join(a, "AGENTS.md"))).toBe(false);
    expect(shell.openPath).not.toHaveBeenCalled();
  });

  it("실행 비트가 있는 .md는 위치만 보인다", async () => {
    const a = await project("a", { "AGENTS.md": "에이" });
    await chmod(join(a, "AGENTS.md"), 0o755);
    const shell = fakeShell();
    const { page: p } = page({ recentProjects: async () => [a], shell });
    await p.files();
    expect(await p.open(join(a, "AGENTS.md"))).toBe(true);
    expect(shell.openPath).not.toHaveBeenCalled();
    expect(shell.showItemInFolder).toHaveBeenCalledTimes(1);
  });

  it("열기가 실패하거나 던지면 false", async () => {
    const shell = { openPath: vi.fn(async () => Promise.reject(new Error("x"))), showItemInFolder: vi.fn() };
    const { page: p, store } = page({ shell });
    await store.writeRulebook("전역");
    await p.files();
    expect(await p.open(store.paths.rulebook)).toBe(false);
    const failing = fakeShell("열 수 없음");
    const { page: q } = page({ shell: failing });
    await q.files();
    expect(await q.open(store.paths.rulebook)).toBe(false);
  });

  it("늦게 끝난 옛 목록 요청은 열기 허용 목록을 바꾸지 않는다", async () => {
    const a = await project("a", { "AGENTS.md": "에이" });
    const b = await project("b", { "AGENTS.md": "비" });
    let releaseFirst: (() => void) | undefined;
    let calls = 0;
    const recentProjects = async (): Promise<string[]> => {
      calls += 1;
      if (calls === 1) await new Promise<void>((resolve) => { releaseFirst = resolve; });
      return [a, b];
    };
    const shell = fakeShell();
    const { page: p } = page({ recentProjects, shell });
    const older = p.files(a);
    const newer = await p.files(b);
    expect("selected" in newer && newer.selected).toBe(b);
    releaseFirst?.();
    await older;
    expect(await p.open(join(b, "AGENTS.md"))).toBe(true);
  });
});
