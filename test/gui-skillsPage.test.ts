import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SKILL_FILES_MAX } from "../src/gui/main/skillFiles.js";
import { createSkillsPage, type SkillsPageDeps } from "../src/gui/main/skillsPage.js";
import { TEXT_FILE_MAX_BYTES, type SkillRow } from "../src/gui/shared/ipc.js";
import { resolveHarnessConfig } from "../src/harness/config/resolve.js";
import { contentVersion, createHarnessStore } from "../src/harness/store/store.js";
import type { SourceRecord } from "../src/harness/store/types.js";
import { applyItem } from "../src/harness/import/apply.js";
import { pendingCount, scanSources } from "../src/harness/import/status.js";
import { fakeSource, memorySettings, putEntry, skillEntry } from "./importFakes.js";

let root: string;
let configDir: string;
let trash: string;
let warnings: string[];

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "skills page ")));
  configDir = join(root, "config");
  trash = join(root, "trash");
  warnings = [];
  await mkdir(trash);
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function setup(over: Partial<SkillsPageDeps> = {}) {
  const store = createHarnessStore({ configDir, onWarning: (text) => warnings.push(text) });
  const deps: SkillsPageDeps = {
    store,
    recentProjects: async () => [],
    showItemInFolder: vi.fn(),
    trashItem: vi.fn(async (path: string) => rename(path, join(trash, basename(path)))),
    onWarning: (text) => warnings.push(text),
    ...over,
  };
  return { page: createSkillsPage(deps), deps, store };
}

async function put(path: string, content: string | Uint8Array): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content);
}

const doc = (name: string, description = ""): string => `---\nname: ${name}\ndescription: ${description}\n---\n본문\n`;
const appSkill = (folder: string): string => join(configDir, "harness", "skills", folder);

function record(kind: SourceRecord["kind"], name: string, over: Partial<SourceRecord> = {}): SourceRecord {
  return {
    kind,
    name,
    source: "claude-code",
    sourcePath: "/s",
    importedFingerprint: "fp",
    appFingerprint: "fp",
    ...over,
  };
}

type Setup = ReturnType<typeof setup>;

async function rows(page: Setup["page"], projectPath?: string): Promise<SkillRow[]> {
  const list = await page.list(projectPath);
  if ("error" in list) throw new Error("목록 실패");
  return list.skills;
}

/** 플러그인 복사본과 그 기록 */
async function plugin(store: Setup["store"], name: string, skills: Record<string, string>): Promise<void> {
  const folder = `${name}@1.0.0`;
  await mkdir(join(store.paths.vendorDir, folder), { recursive: true });
  for (const [skill, text] of Object.entries(skills)) {
    await put(join(store.paths.vendorDir, folder, "skills", skill, "SKILL.md"), text);
  }
  await store.updateSources((file) => ({
    items: { ...file.items, [`claude-code:${name}`]: record("plugin", name, { appFingerprint: folder }) },
  }));
}

async function project(name: string, skills: Record<string, string>): Promise<string> {
  const dir = join(root, name);
  await mkdir(join(dir, ".git"), { recursive: true });
  for (const [path, text] of Object.entries(skills)) await put(join(dir, path, "SKILL.md"), text);
  return dir;
}

describe("스킬 목록", () => {
  it("앱 → 플러그인 → 신뢰한 프로젝트 순서로, 끈 것과 가려진 것을 알린다", async () => {
    const dir = await project("proj", { ".agents/skills/b": doc("tdd"), ".claude/skills/c": doc("deploy", "배포") });
    const { page, store } = setup({ recentProjects: async () => [dir] });
    await put(join(appSkill("a"), "SKILL.md"), doc("review", "검토"));
    await put(join(appSkill("z"), "SKILL.md"), doc("review"));
    await plugin(store, "super", { t: doc("tdd", "테스트") });
    await store.updateProject(dir, (previous) => ({ ...previous, trusted: true }));

    const list = await page.list();
    expect(list).toMatchObject({ projects: [{ path: dir, label: "proj" }], selected: dir, projectTrusted: true });
    expect(await rows(page)).toEqual([
      { id: appSkill("a"), name: "review", description: "검토", origin: "app", enabled: true, shadowed: false },
      { id: appSkill("z"), name: "review", description: "", origin: "app", enabled: true, shadowed: true },
      {
        id: join(store.paths.vendorDir, "super@1.0.0", "skills", "t"),
        name: "tdd", description: "테스트", origin: "plugin", plugin: "super", enabled: true, shadowed: false,
      },
      { id: join(dir, ".agents/skills/b"), name: "tdd", description: "", origin: "project", enabled: true, shadowed: true },
      { id: join(dir, ".claude/skills/c"), name: "deploy", description: "배포", origin: "project", enabled: true, shadowed: false },
    ]);
  });

  it("쓰는 스킬(켜짐·안 가려짐)은 대화의 구성 해석과 같다. 끈 스킬은 가리지 않는다", async () => {
    const dir = await project("proj", { ".claude/skills/x": doc("x") });
    const { page, store } = setup({ recentProjects: async () => [dir] });
    await put(join(appSkill("x"), "SKILL.md"), doc("x"));
    await store.updateProject(dir, (previous) => ({ ...previous, trusted: true }));
    await rows(page);
    expect(await page.setEnabled(appSkill("x"), false)).toBe(true);

    const used = (await rows(page)).filter((row) => row.enabled && !row.shadowed).map((row) => row.id);
    const config = await resolveHarnessConfig({ store, cwd: dir, homeDir: root, userConfig: {}, onWarning: () => undefined });
    expect(used).toEqual(config.skills.map((skill) => skill.dir));
    expect(used).toEqual([join(dir, ".claude/skills/x")]);
  });

  it("신뢰하지 않은 프로젝트의 스킬은 읽지 않고, 목록에 없는 경로는 가장 최근 프로젝트로 본다", async () => {
    const dir = await project("proj", { ".claude/skills/x": doc("x") });
    const { page } = setup({ recentProjects: async () => [dir] });
    expect(await page.list("/etc")).toEqual({
      projects: [{ path: dir, label: "proj" }],
      selected: dir,
      projectTrusted: false,
      skills: [],
    });
  });

  it("최근 프로젝트가 없으면 고르기 없이, 읽기 실패면 오류 코드", async () => {
    expect(await setup().page.list()).toEqual({ projects: [], skills: [] });
    const failing = setup({ recentProjects: async () => { throw new Error("깨짐"); } });
    expect(await failing.page.list()).toEqual({ error: "read" });
  });
});

describe("켜기·끄기", () => {
  it("플러그인 스킬도 끄고 켠다", async () => {
    const { page, store } = setup();
    await plugin(store, "super", { t: doc("tdd") });
    const id = (await rows(page))[0]?.id ?? "";
    expect(await page.setEnabled(id, false)).toBe(true);
    expect((await rows(page))[0]?.enabled).toBe(false);
    expect((await store.readSources()).items["app:skill:plugin:super:tdd"]?.disabled).toBe(true);
    expect(await page.setEnabled(id, true)).toBe(true);
    expect((await rows(page))[0]?.enabled).toBe(true);
  });

  it("프로젝트 스킬과 목록에 없는 id는 받지 않는다", async () => {
    const dir = await project("proj", { ".claude/skills/x": doc("x") });
    const { page, store } = setup({ recentProjects: async () => [dir] });
    await store.updateProject(dir, (previous) => ({ ...previous, trusted: true }));
    await rows(page);
    expect(await page.setEnabled(join(dir, ".claude/skills/x"), false)).toBe(false);
    expect(await page.setEnabled(appSkill("없음"), false)).toBe(false);
  });

  it("기록이 깨져 저장하지 못하면 false이고 파일을 덮어쓰지 않는다", async () => {
    const { page, store } = setup();
    await put(join(appSkill("x"), "SKILL.md"), doc("x"));
    await rows(page);
    await put(store.paths.sources, "{깨짐");
    expect(await page.setEnabled(appSkill("x"), false)).toBe(false);
    expect(await readFile(store.paths.sources, "utf8")).toBe("{깨짐");
  });
});

describe("딸린 파일 목록", () => {
  it("SKILL.md가 맨 앞, 나머지는 상대 경로순. 숨김 파일과 링크는 뺀다", async () => {
    const { page } = setup();
    const dir = appSkill("x");
    await put(join(dir, "z.md"), "z");
    await put(join(dir, "SKILL.md"), doc("x"));
    await put(join(dir, "scripts", "run.sh"), "echo");
    await put(join(dir, "a.txt"), "a");
    await put(join(dir, ".hidden"), "h");
    await put(join(dir, ".git", "config"), "h");
    await symlink(join(dir, "a.txt"), join(dir, "link.txt"));
    await symlink(root, join(dir, "outside"));
    await rows(page);
    expect(await page.files(dir)).toEqual({ files: ["SKILL.md", "a.txt", "scripts/run.sh", "z.md"], more: 0 });
  });

  it("링크로 둔 SKILL.md도 넣고, 읽고 저장하면 링크를 둔 채 실제 파일을 바꾼다", async () => {
    const { page } = setup();
    const target = join(root, "shared.md");
    await put(target, doc("x"));
    await mkdir(appSkill("x"), { recursive: true });
    await symlink(target, join(appSkill("x"), "SKILL.md"));
    await rows(page);
    expect(await page.files(appSkill("x"))).toEqual({ files: ["SKILL.md"], more: 0 });
    const read = await page.readFile(appSkill("x"), "SKILL.md");
    if ("error" in read) throw new Error("읽기 실패");
    expect((await page.saveFile(appSkill("x"), "SKILL.md", "새 글", read.version, false)).ok).toBe(true);
    expect(await readFile(target, "utf8")).toBe("새 글");
    expect((await lstat(join(appSkill("x"), "SKILL.md"))).isSymbolicLink()).toBe(true);
  });

  it("상한을 넘으면 수만 알리고, 보이지 않은 파일은 읽지도 쓰지도 않는다", async () => {
    const { page } = setup();
    const dir = appSkill("x");
    await put(join(dir, "SKILL.md"), doc("x"));
    const names = Array.from({ length: SKILL_FILES_MAX + 1 }, (_, index) => `f${String(index).padStart(4, "0")}.md`);
    await Promise.all(names.map((name) => put(join(dir, name), name)));
    await rows(page);
    const listed = await page.files(dir);
    if ("error" in listed) throw new Error("목록 실패");
    expect(listed.files).toHaveLength(SKILL_FILES_MAX);
    expect(listed.more).toBe(2);
    const hidden = names.at(-1) ?? "";
    expect(await page.readFile(dir, hidden)).toEqual({ error: "read" });
    expect(await page.saveFile(dir, hidden, "x", contentVersion(hidden), true)).toEqual({ ok: false, reason: "write" });
  });

  it("목록에 없는 id나 사라진 폴더면 오류 코드", async () => {
    const { page } = setup();
    await put(join(appSkill("x"), "SKILL.md"), doc("x"));
    expect(await page.files(appSkill("x"))).toEqual({ error: "read" });
    await rows(page);
    await rm(appSkill("x"), { recursive: true });
    expect(await page.files(appSkill("x"))).toEqual({ error: "read" });
  });
});

describe("파일 읽기", () => {
  async function readBytes(content: string | Uint8Array) {
    const { page } = setup();
    await put(join(appSkill("x"), "SKILL.md"), doc("x"));
    await put(join(appSkill("x"), "f.txt"), content);
    await rows(page);
    return page.readFile(appSkill("x"), "f.txt");
  }

  it("글과 버전을 돌려주고 BOM을 그대로 둔다", async () => {
    expect(await readBytes("\uFEFF한글")).toEqual({ text: "\uFEFF한글", version: contentVersion("\uFEFF한글") });
  });

  it("UTF-8이 아니거나 NUL이 있으면 binary, 1MB를 넘으면 tooLarge", async () => {
    expect(await readBytes(new Uint8Array([0xff, 0xfe, 0x41]))).toEqual({ error: "binary" });
    expect(await readBytes("a\0b")).toEqual({ error: "binary" });
    expect(await readBytes("a".repeat(TEXT_FILE_MAX_BYTES))).toMatchObject({ version: expect.any(String) });
    expect(await readBytes("a".repeat(TEXT_FILE_MAX_BYTES + 1))).toEqual({ error: "tooLarge" });
  });

  it("스킬 폴더 밖 경로와 링크는 받지 않는다", async () => {
    const { page } = setup();
    const dir = appSkill("x");
    await put(join(root, "secret.txt"), "비밀");
    await put(join(dir, "SKILL.md"), doc("x"));
    await symlink(join(root, "secret.txt"), join(dir, "link.txt"));
    await rows(page);
    for (const file of ["../../../../secret.txt", join(root, "secret.txt"), "link.txt", "./SKILL.md"]) {
      expect(await page.readFile(dir, file)).toEqual({ error: "read" });
      expect(await page.saveFile(dir, file, "x", contentVersion("비밀"), true)).toEqual({ ok: false, reason: "write" });
    }
    expect(await readFile(join(root, "secret.txt"), "utf8")).toBe("비밀");
  });
});

describe("파일 저장", () => {
  const RUN = "scripts/run.sh";

  async function opened(over: Partial<SkillsPageDeps> = {}) {
    const made = setup(over);
    const dir = appSkill("x");
    await put(join(dir, "SKILL.md"), doc("x"));
    await put(join(dir, RUN), "echo 1");
    await chmod(join(dir, RUN), 0o755);
    await rows(made.page);
    await made.page.files(dir);
    return { ...made, dir };
  }

  it("버전이 맞으면 쓰고 실행 권한을 지키며, 스킬 폴더에 다른 파일을 남기지 않는다", async () => {
    const { page, dir } = await opened();
    expect(await page.saveFile(dir, RUN, "echo 2", contentVersion("echo 1"), false)).toEqual({
      ok: true,
      version: contentVersion("echo 2"),
    });
    expect(await readFile(join(dir, RUN), "utf8")).toBe("echo 2");
    expect((await stat(join(dir, RUN))).mode & 0o777).toBe(0o755);
    expect(await readdir(join(dir, "scripts"))).toEqual(["run.sh"]);
    expect((await readdir(dir)).sort()).toEqual(["SKILL.md", "scripts"]);
  });

  it("다른 곳에서 바뀌었으면 conflict이고 두고, 덮어쓰기면 쓴다", async () => {
    const { page, dir } = await opened();
    await writeFile(join(dir, RUN), "밖에서");
    expect(await page.saveFile(dir, RUN, "나", contentVersion("echo 1"), false)).toEqual({ ok: false, reason: "conflict" });
    expect(await readFile(join(dir, RUN), "utf8")).toBe("밖에서");
    expect((await page.saveFile(dir, RUN, "나", contentVersion("echo 1"), true)).ok).toBe(true);
    expect(await readFile(join(dir, RUN), "utf8")).toBe("나");
  });

  it("파일이 사라졌으면 conflict, 덮어쓰기면 다시 만든다(하위 폴더까지)", async () => {
    const { page, dir } = await opened();
    await rm(join(dir, "scripts"), { recursive: true });
    expect(await page.saveFile(dir, RUN, "나", contentVersion("echo 1"), false)).toEqual({ ok: false, reason: "conflict" });
    expect((await page.saveFile(dir, RUN, "나", contentVersion("echo 1"), true)).ok).toBe(true);
    expect(await readFile(join(dir, RUN), "utf8")).toBe("나");
  });

  it("사라진 하위 폴더 자리에 밖을 가리키는 링크가 있으면 덮어쓰지 않는다", async () => {
    const { page, dir } = await opened();
    await rm(join(dir, "scripts"), { recursive: true });
    await mkdir(join(root, "elsewhere"));
    await symlink(join(root, "elsewhere"), join(dir, "scripts"));
    expect(await page.saveFile(dir, RUN, "나", contentVersion("echo 1"), true)).toEqual({ ok: false, reason: "write" });
    expect(await readdir(join(root, "elsewhere"))).toEqual([]);
  });

  it("스킬 폴더가 사라졌으면 conflict, 덮어쓰기는 write이고 폴더를 되살리지 않는다", async () => {
    const { page, dir } = await opened();
    await rm(dir, { recursive: true });
    expect(await page.saveFile(dir, RUN, "나", contentVersion("echo 1"), false)).toEqual({ ok: false, reason: "conflict" });
    expect(await page.saveFile(dir, RUN, "나", contentVersion("echo 1"), true)).toEqual({ ok: false, reason: "write" });
    await expect(stat(dir)).rejects.toThrow();
  });

  it("보인 적 없는 새 파일은 덮어쓰기로도 만들지 않고, 너무 큰 글은 tooLarge", async () => {
    const { page, dir } = await opened();
    expect(await page.saveFile(dir, "new.md", "x", contentVersion(""), true)).toEqual({ ok: false, reason: "write" });
    const big = "a".repeat(TEXT_FILE_MAX_BYTES + 1);
    expect(await page.saveFile(dir, RUN, big, contentVersion("echo 1"), false)).toEqual({ ok: false, reason: "tooLarge" });
  });

  it("앱 스킬이 아니면 저장하지 않는다", async () => {
    const { page, store } = setup();
    await plugin(store, "super", { t: doc("tdd") });
    const id = (await rows(page))[0]?.id ?? "";
    expect(await page.saveFile(id, "SKILL.md", "x", contentVersion(doc("tdd")), false)).toEqual({ ok: false, reason: "write" });
  });

  it("끈 스킬의 이름을 바꿔 저장하면 새 이름도 꺼지고 옛 끄기는 남지 않는다", async () => {
    const { page, store, dir } = await opened();
    await page.setEnabled(dir, false);
    expect((await page.saveFile(dir, "SKILL.md", doc("y"), contentVersion(doc("x")), false)).ok).toBe(true);
    expect(await rows(page)).toMatchObject([{ name: "y", enabled: false }]);
    expect(Object.keys((await store.readSources()).items)).toEqual(["app:skill:y"]);
  });

  it("켜진 스킬을 끄기만 남은 이름으로 바꿔 저장하면 켜진 채다", async () => {
    const { page, dir } = await opened();
    await put(join(appSkill("gone"), "SKILL.md"), doc("gone"));
    await rows(page);
    await page.setEnabled(appSkill("gone"), false);
    await rm(appSkill("gone"), { recursive: true });
    await page.saveFile(dir, "SKILL.md", doc("gone"), contentVersion(doc("x")), false);
    expect(await rows(page)).toMatchObject([{ name: "gone", enabled: true }]);
  });

  it("옛 이름을 쓰는 다른 앱 스킬이 있으면 그 스킬도 계속 꺼져 있다", async () => {
    const { page, dir } = await opened();
    await put(join(appSkill("z"), "SKILL.md"), doc("x"));
    await page.setEnabled(dir, false);
    await page.saveFile(dir, "SKILL.md", doc("y"), contentVersion(doc("x")), false);
    expect((await rows(page)).map((row) => [row.name, row.enabled])).toEqual([["y", false], ["x", false]]);
  });
});

describe("만들기", () => {
  it("폴더와 SKILL.md를 만들고 바로 읽고 쓸 수 있다. 설명의 줄바꿈은 공백이 된다", async () => {
    const { page } = setup();
    expect(await page.create("review-pr", ' "PR": 검토\n할 때 ')).toEqual({ ok: true, id: appSkill("review-pr") });
    expect(await page.files(appSkill("review-pr"))).toEqual({ files: ["SKILL.md"], more: 0 });
    expect(await rows(page)).toMatchObject([{ name: "review-pr", description: '"PR": 검토 할 때', enabled: true }]);
  });

  it.each([
    ["", "설명"], ["Review", "설명"], ["a--b", "설명"], ["-a", "설명"], ["../x", "설명"], ["a".repeat(65), "설명"],
    ["ok", " \n "], ["ok", "가".repeat(1025)],
    ["ok", "---"], ["ok", "\n --- \n"],
  ])("이름 %j·설명 규칙에 맞지 않으면 invalid", async (name, description) => {
    expect(await setup().page.create(name, description)).toEqual({ ok: false, reason: "invalid" });
  });

  it("폴더가 있거나 같은 이름의 앱 스킬이 있으면 exists이고 있던 것을 두고 간다", async () => {
    const { page } = setup();
    await put(join(appSkill("folder"), "note.txt"), "둠");
    await put(join(appSkill("other"), "SKILL.md"), doc("titled"));
    expect(await page.create("folder", "설명")).toEqual({ ok: false, reason: "exists" });
    expect(await page.create("titled", "설명")).toEqual({ ok: false, reason: "exists" });
    expect(await readdir(appSkill("folder"))).toEqual(["note.txt"]);
  });

  it("그 이름에 남은 끄기가 있으면 지워 켜진 채로 만든다", async () => {
    const { page, store } = setup();
    await store.updateSources(() => ({ items: { a: record("skill", "again", { disabled: true }) } }));
    await page.create("again", "설명");
    expect(await rows(page)).toMatchObject([{ name: "again", enabled: true }]);
  });

  it("기록에 바꿀 것이 없으면 sources.json을 만들지 않는다(첫 실행 가져오기 판정)", async () => {
    const { page, store } = setup();
    await page.create("one", "설명");
    await page.remove(appSkill("one"));
    await expect(stat(store.paths.sources)).rejects.toThrow();
  });

  it("스킬 폴더를 만들 수 없으면 write", async () => {
    await put(join(configDir, "harness", "skills"), "폴더가 아님");
    expect(await setup().page.create("x", "설명")).toEqual({ ok: false, reason: "write" });
  });
});

describe("지우기", () => {
  it("폴더째 휴지통으로 옮기고 가져온 기록은 다시 묻지 않기로 바꾼다", async () => {
    const { page, store } = setup();
    await put(join(appSkill("x"), "SKILL.md"), doc("x"));
    await store.updateSources(() => ({ items: { "claude-code:skill:x": record("skill", "x", { disabled: true }) } }));
    await rows(page);
    expect(await page.remove(appSkill("x"))).toBe(true);
    expect(await readdir(trash)).toEqual(["x"]);
    expect((await store.readSources()).items).toEqual({
      "claude-code:skill:x": record("skill", "x", { importedFingerprint: "", appFingerprint: "", ignored: { fingerprint: "fp" } }),
    });
    expect(await rows(page)).toEqual([]);
    expect(await page.remove(appSkill("x"))).toBe(false);
  });

  it("가져온 스킬을 지우면 가져오기가 다시 묻지 않고, 소스가 바뀌면 새 항목으로 묻고 가져올 수 있다", async () => {
    const { page, store } = setup();
    const sourceDir = join(root, "source", "x");
    await put(join(sourceDir, "SKILL.md"), doc("x"));
    const source = fakeSource("claude-code", join(root, "source"), [await skillEntry(sourceDir, "x")]);
    const appSettings = memorySettings();
    const importIt = () =>
      applyItem({ store, source, item: source.entries[0]!.item, choice: "import", homeDir: root, appSettings });
    const pending = async () => pendingCount(await scanSources({ sources: [source], store, appSettings }));
    expect(await importIt()).toEqual({ ok: true });
    await rows(page);
    expect(await page.remove(appSkill("x"))).toBe(true);
    expect(await pending()).toBe(0);

    await put(join(sourceDir, "SKILL.md"), doc("x", "바뀜"));
    putEntry(source, await skillEntry(sourceDir, "x"));
    expect(await pending()).toBe(1);
    expect(await importIt()).toEqual({ ok: true });
    expect(await rows(page)).toMatchObject([{ name: "x", description: "바뀜", enabled: true }]);
  });

  it("소스가 바뀐 것을 다시 묻지 않기로 고른 스킬을 지워도 다시 묻지 않는다", async () => {
    const { page, store } = setup();
    const sourceDir = join(root, "source", "x");
    await put(join(sourceDir, "SKILL.md"), doc("x", "A"));
    const source = fakeSource("claude-code", join(root, "source"), [await skillEntry(sourceDir, "x")]);
    const appSettings = memorySettings();
    const apply = (choice: "import" | "ignore") =>
      applyItem({ store, source, item: source.entries[0]!.item, choice, homeDir: root, appSettings });
    const pending = async () => pendingCount(await scanSources({ sources: [source], store, appSettings }));
    await apply("import");
    await put(join(sourceDir, "SKILL.md"), doc("x", "B"));
    putEntry(source, await skillEntry(sourceDir, "x"));
    await apply("ignore");
    expect(await pending()).toBe(0);
    await rows(page);
    expect(await page.remove(appSkill("x"))).toBe(true);
    expect(await pending()).toBe(0);
  });

  it("휴지통으로 옮기지 못하면 false이고 기록을 바꾸지 않는다", async () => {
    const { page, store } = setup({ trashItem: async () => { throw new Error("안 됨"); } });
    await put(join(appSkill("x"), "SKILL.md"), doc("x"));
    await store.updateSources(() => ({ items: { k: record("skill", "x") } }));
    await rows(page);
    expect(await page.remove(appSkill("x"))).toBe(false);
    expect((await store.readSources()).items).toEqual({ k: record("skill", "x") });
    expect(await rows(page)).toHaveLength(1);
  });

  it("기록 정리가 실패하면 경고만 하고 지우기는 성공이다", async () => {
    const { page, store } = setup();
    await put(join(appSkill("x"), "SKILL.md"), doc("x"));
    await rows(page);
    vi.spyOn(store, "readSources").mockRejectedValue(new Error("기록 오류"));
    expect(await page.remove(appSkill("x"))).toBe(true);
    expect(warnings.join("\n")).toContain("기록 오류");
  });

  it("앱 스킬만 지운다", async () => {
    const { page, store, deps } = setup();
    await plugin(store, "super", { t: doc("tdd") });
    expect(await page.remove((await rows(page))[0]?.id ?? "")).toBe(false);
    expect(deps.trashItem).not.toHaveBeenCalled();
  });
});

describe("폴더 열기", () => {
  it("목록에 든 폴더의 위치만 보인다. 사라졌거나 모르는 id면 false", async () => {
    const { page, deps } = setup();
    await put(join(appSkill("x"), "SKILL.md"), doc("x"));
    expect(await page.reveal(appSkill("x"))).toBe(false);
    await rows(page);
    expect(await page.reveal(appSkill("x"))).toBe(true);
    expect(deps.showItemInFolder).toHaveBeenCalledWith(appSkill("x"));
    await rm(appSkill("x"), { recursive: true });
    expect(await page.reveal(appSkill("x"))).toBe(false);
  });
});
