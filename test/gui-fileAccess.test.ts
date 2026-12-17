import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFileAccess, FILE_VIEW_MAX_BYTES, LIST_DIR_MAX } from "../src/gui/main/fileAccess.js";

let base: string;
let root: string;
let outside: string;

function fakeShell() {
  return {
    openPath: vi.fn(async (_path: string) => ""),
    showItemInFolder: vi.fn((_path: string) => undefined),
  };
}

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "file-access-"));
  root = join(base, "proj");
  outside = join(base, "secret");
  mkdirSync(root);
  mkdirSync(outside);
  writeFileSync(join(outside, "key.txt"), "비밀");
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

const noIgnore = async (): Promise<Set<string>> => new Set();

describe("createFileAccess", () => {
  it("프로젝트 밖 경로는 거절", async () => {
    const shell = fakeShell();
    const files = createFileAccess({ root, checkIgnored: noIgnore, shell });
    expect(await files.listDir(outside)).toEqual({ error: "outside" });
    expect(await files.listDir(join(root, ".."))).toEqual({ error: "outside" });
    expect(await files.readFile(join(outside, "key.txt"))).toEqual({ kind: "error", reason: "outside" });
    expect(await files.readFile(join(root, "..", "secret", "key.txt"))).toEqual({ kind: "error", reason: "outside" });
    expect(await files.openPath(join(outside, "key.txt"))).toBe(false);
    expect(await files.revealPath(join(outside, "key.txt"))).toBe(false);
    expect(await files.pathsExist([join(outside, "key.txt")])).toEqual([false]);
    expect(shell.openPath).not.toHaveBeenCalled();
    expect(shell.showItemInFolder).not.toHaveBeenCalled();
  });

  it("밖을 가리키는 심볼릭 링크는 목록에는 있고 읽기·열기는 거절", async () => {
    symlinkSync(join(outside, "key.txt"), join(root, "link.txt"));
    symlinkSync(outside, join(root, "linkdir"));
    // 가리키는 곳이 없는 링크도 대상을 따라 판정한다
    symlinkSync(join(outside, "없음.txt"), join(root, "dangling"));
    const shell = fakeShell();
    const files = createFileAccess({ root, checkIgnored: noIgnore, shell });
    const listing = await files.listDir(root);
    if ("error" in listing) throw new Error("목록을 읽지 못함");
    expect(listing.entries.map((entry) => entry.name)).toEqual(["linkdir", "dangling", "link.txt"]);
    expect(await files.readFile(join(root, "link.txt"))).toEqual({ kind: "error", reason: "outside" });
    expect(await files.listDir(join(root, "linkdir"))).toEqual({ error: "outside" });
    expect(await files.readFile(join(root, "linkdir", "없는.txt"))).toEqual({ kind: "error", reason: "outside" });
    expect(await files.openPath(join(root, "link.txt"))).toBe(false);
    expect(await files.openPath(join(root, "dangling"))).toBe(false);
    expect(await files.readFile(join(root, "dangling"))).toEqual({ kind: "error", reason: "outside" });
    expect(await files.revealPath(join(root, "link.txt"))).toBe(false);
    expect(await files.pathsExist([join(root, "link.txt")])).toEqual([false]);
    expect(shell.openPath).not.toHaveBeenCalled();
  });

  it("안쪽 파일은 열고 Finder에서 보이며, 있음·없음을 알린다", async () => {
    writeFileSync(join(root, "a.txt"), "a");
    const shell = fakeShell();
    const files = createFileAccess({ root, checkIgnored: noIgnore, shell });
    // 판정한 실제 경로로 연다
    const real = join(realpathSync(root), "a.txt");
    expect(await files.openPath(join(root, "a.txt"))).toBe(true);
    expect(shell.openPath).toHaveBeenCalledWith(real);
    expect(await files.revealPath(join(root, "a.txt"))).toBe(true);
    expect(shell.showItemInFolder).toHaveBeenCalledWith(real);
    expect(await files.pathsExist([join(root, "a.txt"), join(root, "없음.txt")])).toEqual([true, false]);
    // shell.openPath는 실패하면 오류 문구를 돌려준다
    shell.openPath.mockResolvedValueOnce("열 수 있는 앱이 없습니다");
    expect(await files.openPath(join(root, "a.txt"))).toBe(false);
    // 없는 파일은 보이지 않는다
    expect(await files.revealPath(join(root, "없음.txt"))).toBe(false);
  });

  it("실행될 수 있는 파일은 열지 않고 Finder에서 보인다", async () => {
    writeFileSync(join(root, "run"), "#!/bin/sh\necho hi\n");
    chmodSync(join(root, "run"), 0o755);
    writeFileSync(join(root, "go.command"), "echo hi\n");
    mkdirSync(join(root, "Tool.app"));
    mkdirSync(join(root, "plain"));
    const shell = fakeShell();
    const files = createFileAccess({ root, checkIgnored: noIgnore, shell });
    const realRoot = realpathSync(root);
    expect(await files.openPath(join(root, "run"))).toBe(true);
    expect(await files.openPath(join(root, "go.command"))).toBe(true);
    expect(await files.openPath(join(root, "Tool.app"))).toBe(true);
    expect(shell.openPath).not.toHaveBeenCalled();
    expect(shell.showItemInFolder.mock.calls.map(([path]) => path)).toEqual([
      join(realRoot, "run"),
      join(realRoot, "go.command"),
      join(realRoot, "Tool.app"),
    ]);
    // 실행 비트가 있는 보통 폴더는 연다
    expect(await files.openPath(join(root, "plain"))).toBe(true);
    expect(shell.openPath).toHaveBeenCalledWith(join(realRoot, "plain"));
  });

  it("실행 비트가 없어도 .py·.pyw(Python Launcher로 실행됨)는 열지 않고 Finder에서 보인다", async () => {
    writeFileSync(join(root, "a.py"), "print(1)\n");
    writeFileSync(join(root, "b.PYW"), "print(1)\n");
    const shell = fakeShell();
    const files = createFileAccess({ root, checkIgnored: noIgnore, shell });
    const realRoot = realpathSync(root);
    expect(await files.openPath(join(root, "a.py"))).toBe(true);
    expect(await files.openPath(join(root, "b.PYW"))).toBe(true);
    expect(shell.openPath).not.toHaveBeenCalled();
    expect(shell.showItemInFolder.mock.calls.map(([path]) => path)).toEqual([join(realRoot, "a.py"), join(realRoot, "b.PYW")]);
  });

  it("FIFO는 열기 전에 걸러 멈추지 않는다", async () => {
    const fifo = join(root, "pipe");
    execFileSync("mkfifo", [fifo]);
    const files = createFileAccess({ root, checkIgnored: noIgnore, shell: fakeShell() });
    expect(await files.readFile(fifo)).toEqual({ kind: "error", reason: "unreadable" });
  }, 2000);

  it("..로 시작하는 이름도 안쪽이다", async () => {
    writeFileSync(join(root, "..foo"), "안쪽");
    const files = createFileAccess({ root, checkIgnored: noIgnore, shell: fakeShell() });
    expect(await files.readFile(join(root, "..foo"))).toMatchObject({ kind: "text", text: "안쪽" });
    expect(await files.pathsExist([join(root, "..foo")])).toEqual([true]);
  });

  it("폴더 먼저 이름순, .git은 숨기고 gitignore 여부를 붙인다", async () => {
    mkdirSync(join(root, ".git"));
    mkdirSync(join(root, "src"));
    mkdirSync(join(root, "build"));
    writeFileSync(join(root, "b.txt"), "b");
    writeFileSync(join(root, "a.txt"), "a");
    const checkIgnored = vi.fn(async (_root: string, paths: string[]) => new Set(paths.filter((path) => path.endsWith("build"))));
    const files = createFileAccess({ root, checkIgnored, shell: fakeShell() });
    const listing = await files.listDir(root);
    expect(listing).toEqual({
      entries: [
        { name: "build", path: join(root, "build"), isDir: true, ignored: true },
        { name: "src", path: join(root, "src"), isDir: true, ignored: false },
        { name: "a.txt", path: join(root, "a.txt"), isDir: false, ignored: false },
        { name: "b.txt", path: join(root, "b.txt"), isDir: false, ignored: false },
      ],
      more: 0,
    });
    // git에는 실제 루트 기준 경로를 넘긴다
    expect(checkIgnored.mock.calls[0]?.[0]).toBe(realpathSync(root));
  });

  it("2,000개 상한과 more", async () => {
    for (let i = 0; i < LIST_DIR_MAX + 5; i++) writeFileSync(join(root, `f${String(i).padStart(4, "0")}.txt`), "");
    const files = createFileAccess({ root, checkIgnored: noIgnore, shell: fakeShell() });
    const listing = await files.listDir(root);
    if ("error" in listing) throw new Error("목록을 읽지 못함");
    expect(listing.entries).toHaveLength(LIST_DIR_MAX);
    expect(listing.more).toBe(5);
    expect(listing.entries[0]?.name).toBe("f0000.txt");
  });

  it("읽지 못하는 폴더·파일은 unreadable", async () => {
    const files = createFileAccess({ root, checkIgnored: noIgnore, shell: fakeShell() });
    expect(await files.listDir(join(root, "없는폴더"))).toEqual({ error: "unreadable" });
    expect(await files.readFile(join(root, "없는.txt"))).toEqual({ kind: "error", reason: "unreadable" });
    mkdirSync(join(root, "dir"));
    expect(await files.readFile(join(root, "dir"))).toEqual({ kind: "error", reason: "unreadable" });
  });

  it("1MB 초과·NUL·이미지 판정", async () => {
    writeFileSync(join(root, "big.txt"), Buffer.alloc(FILE_VIEW_MAX_BYTES + 1, 0x61));
    writeFileSync(join(root, "edge.txt"), Buffer.alloc(FILE_VIEW_MAX_BYTES, 0x61));
    const binary = Buffer.alloc(100, 0x61);
    binary[50] = 0;
    writeFileSync(join(root, "data.bin"), binary);
    // 8,000바이트 뒤의 NUL은 보지 않는다
    const late = Buffer.alloc(9000, 0x61);
    late[8500] = 0;
    writeFileSync(join(root, "late.txt"), late);
    writeFileSync(join(root, "pic.PNG"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0]));
    writeFileSync(join(root, "logo.svg"), "<svg/>");
    writeFileSync(join(root, "huge.jpg"), Buffer.alloc(FILE_VIEW_MAX_BYTES + 1));
    writeFileSync(join(root, "main.TS"), "const a = 1;\n");
    writeFileSync(join(root, "Makefile"), "all:\n");
    const files = createFileAccess({ root, checkIgnored: noIgnore, shell: fakeShell() });

    expect(await files.readFile(join(root, "big.txt"))).toEqual({ kind: "hidden", reason: "tooLarge" });
    expect((await files.readFile(join(root, "edge.txt"))).kind).toBe("text");
    expect(await files.readFile(join(root, "data.bin"))).toEqual({ kind: "hidden", reason: "binary" });
    expect((await files.readFile(join(root, "late.txt"))).kind).toBe("text");
    expect(await files.readFile(join(root, "pic.PNG"))).toEqual({
      kind: "image",
      dataUrl: `data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47, 0]).toString("base64")}`,
    });
    expect(await files.readFile(join(root, "logo.svg"))).toEqual({
      kind: "image",
      dataUrl: `data:image/svg+xml;base64,${Buffer.from("<svg/>").toString("base64")}`,
    });
    expect(await files.readFile(join(root, "huge.jpg"))).toEqual({ kind: "hidden", reason: "tooLarge" });
    expect(await files.readFile(join(root, "main.TS"))).toEqual({ kind: "text", text: "const a = 1;\n", language: "ts" });
    expect(await files.readFile(join(root, "Makefile"))).toEqual({ kind: "text", text: "all:\n" });
  });

  it("check-ignore 실패면 흐리게 하지 않는다", async () => {
    writeFileSync(join(root, "a.log"), "");
    const failing = async (): Promise<Set<string>> => {
      throw new Error("git 없음");
    };
    const files = createFileAccess({ root, checkIgnored: failing, shell: fakeShell() });
    const listing = await files.listDir(root);
    expect(listing).toEqual({ entries: [{ name: "a.log", path: join(root, "a.log"), isDir: false, ignored: false }], more: 0 });

    // 기본 구현: git 저장소가 아니면 빈 집합
    const plain = createFileAccess({ root, shell: fakeShell() });
    const plainListing = await plain.listDir(root);
    if ("error" in plainListing) throw new Error("목록을 읽지 못함");
    expect(plainListing.entries.map((entry) => entry.ignored)).toEqual([false]);
  });

  it("기본 check-ignore는 git 저장소의 무시 규칙을 읽는다", async () => {
    execFileSync("git", ["init", "-q"], { cwd: root });
    writeFileSync(join(root, ".gitignore"), "build/\n*.log\n");
    mkdirSync(join(root, "build"));
    writeFileSync(join(root, "a.log"), "");
    writeFileSync(join(root, "b.txt"), "");
    const files = createFileAccess({ root, shell: fakeShell() });
    const listing = await files.listDir(root);
    if ("error" in listing) throw new Error("목록을 읽지 못함");
    expect(listing.entries.map((entry) => [entry.name, entry.ignored])).toEqual([
      ["build", true],
      [".gitignore", false],
      ["a.log", true],
      ["b.txt", false],
    ]);
  });
});
