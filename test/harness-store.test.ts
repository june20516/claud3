import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { harnessPaths } from "../src/harness/store/paths.js";
import { readJsonFile, writeFileAtomic } from "../src/harness/store/jsonFile.js";
import { createHarnessStore, projectSettingsKey, rulebookVersion } from "../src/harness/store/store.js";

let configDir: string;
let warnings: string[];

beforeEach(async () => {
  configDir = await mkdtemp(join(tmpdir(), "harness store "));
  warnings = [];
});
afterEach(async () => {
  await rm(configDir, { recursive: true, force: true });
});

function newStore() {
  return createHarnessStore({ configDir, onWarning: (m) => warnings.push(m) });
}

describe("harnessPaths", () => {
  it("spec 2절 경로를 만든다", () => {
    const p = harnessPaths("/c");
    expect(p.root).toBe("/c/harness");
    expect(p.rulebook).toBe("/c/harness/AGENTS.md");
    expect(p.mcp).toBe("/c/harness/mcp.json");
    expect(p.hooks).toBe("/c/harness/hooks.json");
    expect(p.permissions).toBe("/c/harness/permissions.json");
    expect(p.sources).toBe("/c/harness/sources.json");
    expect(p.skillsDir).toBe("/c/harness/skills");
    expect(p.rulesDir).toBe("/c/harness/rules");
    expect(p.importsDir).toBe("/c/harness/imports");
    expect(p.vendorDir).toBe("/c/harness/vendor");
    expect(p.pluginDataDir).toBe("/c/harness/plugin-data");
    expect(p.projectsDir).toBe("/c/projects");
  });
});

describe("readJsonFile", () => {
  const validate = (v: unknown) =>
    typeof v === "object" && v !== null && "n" in v ? { value: { n: Number((v as { n: unknown }).n) }, warnings: [] } : undefined;

  it("없으면 empty", async () => {
    const r = await readJsonFile(join(configDir, "a.json"), validate, { n: 0 });
    expect(r).toEqual({ value: { n: 0 }, warnings: [] });
  });
  it("깨진 JSON이면 empty와 경고", async () => {
    const file = join(configDir, "a.json");
    await writeFile(file, "{oops");
    const r = await readJsonFile(file, validate, { n: 0 });
    expect(r.value).toEqual({ n: 0 });
    expect(r.warnings[0]).toContain("a.json을 읽지 못해 비어 있는 것으로 봅니다");
    expect(await readFile(file, "utf8")).toBe("{oops");
  });
});

describe("writeFileAtomic", () => {
  it("쓰고 tmp를 남기지 않는다", async () => {
    const file = join(configDir, "x", "a.txt");
    await writeFileAtomic(file, "hi");
    expect(await readFile(file, "utf8")).toBe("hi");
    expect(await readdir(join(configDir, "x"))).toEqual(["a.txt"]);
  });
  it("rename이 실패하면 tmp를 지운다", async () => {
    const dir = join(configDir, "d");
    await mkdir(join(dir, "target"), { recursive: true });
    await expect(writeFileAtomic(join(dir, "target"), "x")).rejects.toThrow();
    expect(await readdir(dir)).toEqual(["target"]);
  });
});

describe("writeFileAtomic 권한", () => {
  it("mode를 넘기면 umask와 상관없이 그 권한으로 쓴다", async () => {
    const file = join(configDir, "run.sh");
    await writeFileAtomic(file, "echo hi", 0o777);
    expect((await stat(file)).mode & 0o777).toBe(0o777);
  });
});

describe("HarnessStore", () => {
  it("파일이 없으면 빈 값", async () => {
    const s = newStore();
    expect(await s.readMcp()).toEqual({ mcpServers: {} });
    expect(await s.readHooks()).toEqual({ hooks: {} });
    expect(await s.readPermissions()).toEqual({ allow: [], ask: [], deny: [], newProjects: "ask" });
    expect(await s.readSources()).toEqual({ items: {} });
    expect(await s.readRulebook()).toBe("");
    expect(await s.readProject("/a b")).toEqual({ trusted: null, applyGlobal: null, permissions: { allow: [], ask: [], deny: [] } });
    expect(warnings).toEqual([]);
  });

  it("깨진 JSON은 빈 값, 경고는 한 번, 파일은 그대로", async () => {
    const s = newStore();
    const paths = harnessPaths(configDir);
    await mkdir(paths.root, { recursive: true });
    await writeFile(paths.mcp, "{nope");
    expect(await s.readMcp()).toEqual({ mcpServers: {} });
    expect(await s.readMcp()).toEqual({ mcpServers: {} });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("mcp.json");
    expect(await readFile(paths.mcp, "utf8")).toBe("{nope");
  });

  it("검증 실패(hooks가 배열)면 빈 값과 경고", async () => {
    const s = newStore();
    const paths = harnessPaths(configDir);
    await mkdir(paths.root, { recursive: true });
    await writeFile(paths.hooks, JSON.stringify({ hooks: [] }));
    expect(await s.readHooks()).toEqual({ hooks: {} });
    expect(warnings).toHaveLength(1);
  });

  it("잘못된 항목은 그 항목만 버리고 경고", async () => {
    const s = newStore();
    const paths = harnessPaths(configDir);
    await mkdir(paths.root, { recursive: true });
    await writeFile(
      paths.mcp,
      JSON.stringify({ mcpServers: { ok: { command: "x", args: ["a"] }, bad: { type: "http" }, web: { type: "http", url: "u" } } }),
    );
    const r = await s.readMcp();
    expect(Object.keys(r.mcpServers).sort()).toEqual(["ok", "web"]);
    expect(warnings).toHaveLength(1);
    await writeFile(
      paths.hooks,
      JSON.stringify({
        hooks: {
          Stop: [{ hooks: [{ type: "command", command: "echo", timeout: 5, onFailure: "block" }, { type: "prompt" }] }],
          Bogus: [],
        },
      }),
    );
    const h = await s.readHooks();
    expect(h.hooks).toEqual({ Stop: [{ hooks: [{ type: "command", command: "echo", timeout: 5, onFailure: "block" }] }] });
  });

  it("쓰고 다시 읽는다", async () => {
    const s = newStore();
    await s.writePermissions({ allow: ["Bash(ls)"], ask: [], deny: [], newProjects: "apply" });
    expect((await s.readPermissions()).newProjects).toBe("apply");
    await s.writeRulebook("# 룰");
    expect(await s.readRulebook()).toBe("# 룰");
    await s.writeMcp({ mcpServers: { a: { command: "c" } } });
    expect(await s.readMcp()).toEqual({ mcpServers: { a: { command: "c" } } });
    await s.writeHooks({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "x" }] }] } });
    expect((await s.readHooks()).hooks.PreToolUse?.[0]?.matcher).toBe("Bash");
  });

  it("updateProject 동시 호출도 JSON이 깨지지 않는다", async () => {
    const s = newStore();
    const cwd = "/Users/me/내 프로젝트";
    await Promise.all([
      s.updateProject(cwd, (p) => ({ ...p, trusted: true })),
      s.updateProject(cwd, (p) => ({ ...p, applyGlobal: false })),
    ]);
    const r = await s.readProject(cwd);
    expect(r.trusted).toBe(true);
    expect(r.applyGlobal).toBe(false);
    const files = await readdir(harnessPaths(configDir).projectsDir);
    expect(files.filter((f) => f.endsWith(".json"))).toHaveLength(1);
  });

  it("프로젝트 설정 키는 projectKey 뒤에 루트 경로 sha256 앞 8자를 붙여 /a/b-c와 /a/b/c가 겹치지 않는다 (R98)", async () => {
    expect(projectSettingsKey("/a/b-c")).toMatch(/^-a-b-c-[0-9a-f]{8}$/);
    expect(projectSettingsKey("/a/b/c")).toMatch(/^-a-b-c-[0-9a-f]{8}$/);
    expect(projectSettingsKey("/a/b-c")).not.toBe(projectSettingsKey("/a/b/c"));

    const s = newStore();
    await s.updateProject("/a/b-c", (p) => ({ ...p, trusted: true }));
    expect((await s.readProject("/a/b/c")).trusted).toBeNull();
    expect((await s.readProject("/a/b-c")).trusted).toBe(true);
  });

  it("updateSources는 잠금 안에서 다시 읽고 바꾼다", async () => {
    const s = newStore();
    const record = {
      kind: "skill" as const, name: "n", source: "app", sourcePath: "p", importedFingerprint: "a", appFingerprint: "b",
    };
    await Promise.all([
      s.updateSources((p) => ({ items: { ...p.items, "app:1": record } })),
      s.updateSources((p) => ({ items: { ...p.items, "app:2": record } })),
    ]);
    expect(Object.keys((await s.readSources()).items).sort()).toEqual(["app:1", "app:2"]);
  });

  it("isEmpty", async () => {
    const s = newStore();
    expect(await s.isEmpty()).toBe(true);
    await s.writeRulebook("x");
    expect(await s.isEmpty()).toBe(false);
    await s.writeRulebook("");
    expect(await s.isEmpty()).toBe(true);
    await mkdir(join(harnessPaths(configDir).skillsDir, "a"), { recursive: true });
    expect(await s.isEmpty()).toBe(false);
  });

  it("isEmpty: sources.json이 있으면 비어 있지 않다", async () => {
    const s = newStore();
    await s.updateSources((p) => p);
    expect(await s.isEmpty()).toBe(false);
  });

  it("깨진 sources.json·프로젝트 파일은 update가 던지고 파일을 그대로 둔다", async () => {
    const s = newStore();
    const paths = harnessPaths(configDir);
    await mkdir(paths.root, { recursive: true });
    await writeFile(paths.sources, "{nope");
    await expect(s.updateSources((p) => p)).rejects.toThrow("sources.json이 깨져 있어 저장하지 않았습니다");
    expect(await readFile(paths.sources, "utf8")).toBe("{nope");

    const cwd = "/p/q";
    await mkdir(paths.projectsDir, { recursive: true });
    const file = join(paths.projectsDir, `${projectSettingsKey(cwd)}.json`);
    await writeFile(file, JSON.stringify([1]));
    await expect(s.updateProject(cwd, (p) => p)).rejects.toThrow(`${projectSettingsKey(cwd)}.json이 깨져 있어 저장하지 않았습니다`);
    expect(await readFile(file, "utf8")).toBe("[1]");
  });

  it("skills 폴더에 숨김 파일만 있으면 비어 있다", async () => {
    const s = newStore();
    await mkdir(harnessPaths(configDir).skillsDir, { recursive: true });
    await writeFile(join(harnessPaths(configDir).skillsDir, ".DS_Store"), "");
    expect(await s.isEmpty()).toBe(true);
  });

  it("permissions·sources·project에서 잘못된 항목만 빠지고 경고한다", async () => {
    const s = newStore();
    const paths = harnessPaths(configDir);
    await mkdir(paths.projectsDir, { recursive: true });
    await mkdir(paths.root, { recursive: true });
    await writeFile(paths.permissions, JSON.stringify({ allow: ["a"], ask: "x", newProjects: "zzz" }));
    expect(await s.readPermissions()).toEqual({ allow: ["a"], ask: [], deny: [], newProjects: "ask" });
    const good = { kind: "mcp", name: "n", source: "s", sourcePath: "p", importedFingerprint: "a", appFingerprint: "b" };
    await writeFile(paths.sources, JSON.stringify({ items: { "s:1": good, "s:2": { kind: "nope" } } }));
    expect(Object.keys((await s.readSources()).items)).toEqual(["s:1"]);
    await writeFile(
      join(paths.projectsDir, `${projectSettingsKey("/x")}.json`),
      JSON.stringify({ trusted: "yes", applyGlobal: true, permissions: { deny: [1] } }),
    );
    expect(await s.readProject("/x")).toEqual({ trusted: null, applyGlobal: true, permissions: { allow: [], ask: [], deny: [] } });
    expect(warnings).toHaveLength(4);
  });
});

describe("hooks.json 그룹 name (R68)", () => {
  it("글이면 name을 남기고, 글이 아니면 그 그룹을 뺀다", async () => {
    const s = newStore();
    await mkdir(join(configDir, "harness"), { recursive: true });
    await writeFile(
      join(configDir, "harness", "hooks.json"),
      JSON.stringify({
        hooks: {
          Stop: [
            { name: "Stop//a#abcdef", hooks: [{ type: "command", command: "a" }] },
            { name: 3, hooks: [{ type: "command", command: "b" }] },
          ],
        },
      }),
    );
    expect(await s.readHooks()).toEqual({ hooks: { Stop: [{ name: "Stop//a#abcdef", hooks: [{ type: "command", command: "a" }] }] } });
    expect(warnings.length).toBe(1);
  });
});

describe("룰북 버전 확인 쓰기 (spec 3c-2a)", () => {
  it("rulebookVersion은 내용의 sha256이고, 파일이 없으면 빈 글의 것", async () => {
    expect(rulebookVersion("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(rulebookVersion("a")).not.toBe(rulebookVersion("b"));
  });

  it("바탕 version이 지금 디스크와 같으면 쓰고 새 version을 돌려준다", async () => {
    const s = newStore();
    const result = await s.writeRulebookIf("# 새 룰", rulebookVersion(""), false);
    expect(result).toEqual({ written: true, version: rulebookVersion("# 새 룰") });
    expect(await s.readRulebook()).toBe("# 새 룰");
  });

  it("디스크가 바탕과 다르면 쓰지 않고 지금 version을 돌려준다", async () => {
    const s = newStore();
    await s.writeRulebook("다른 곳에서 고침");
    const result = await s.writeRulebookIf("내 편집", rulebookVersion(""), false);
    expect(result).toEqual({ written: false, version: rulebookVersion("다른 곳에서 고침") });
    expect(await s.readRulebook()).toBe("다른 곳에서 고침");
  });

  it("force면 바탕이 달라도 덮어쓴다", async () => {
    const s = newStore();
    await s.writeRulebook("다른 곳에서 고침");
    const result = await s.writeRulebookIf("내 편집", rulebookVersion(""), true);
    expect(result).toEqual({ written: true, version: rulebookVersion("내 편집") });
    expect(await s.readRulebook()).toBe("내 편집");
  });

  it("빈 글도 쓴다(룰북 비우기)", async () => {
    const s = newStore();
    await s.writeRulebook("x");
    expect((await s.writeRulebookIf("", rulebookVersion("x"), false)).written).toBe(true);
    expect(await s.readRulebook()).toBe("");
  });
});
