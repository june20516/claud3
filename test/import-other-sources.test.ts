import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fingerprintDir, fingerprintJson, fingerprintText } from "../src/harness/import/fingerprint.js";
import { createCodexSource } from "../src/harness/import/sources/codex.js";
import { createCommonSkillsSource } from "../src/harness/import/sources/commonSkills.js";
import { createCopilotSource } from "../src/harness/import/sources/copilot.js";
import { createCursorSource } from "../src/harness/import/sources/cursor.js";
import { createGeminiSource } from "../src/harness/import/sources/gemini.js";
import { allSources } from "../src/harness/import/sources/index.js";
import { createOpenCodeSource } from "../src/harness/import/sources/opencode.js";
import { createPiSource } from "../src/harness/import/sources/pi.js";
import type { ImportSource, SourceItem } from "../src/harness/import/types.js";

const runningAsRoot = process.getuid?.() === 0;
const NOT_YET = "아직 가져올 수 없음";

let home: string;

beforeEach(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), "import other ")));
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

async function put(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
}

async function putSkill(root: string, folder: string, name = folder): Promise<string> {
  const dir = join(root, folder);
  await put(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: ${name} 설명\n---\n본문\n`);
  return dir;
}

function summary(items: SourceItem[]): { id: string; kind: string; name: string; importable: boolean }[] {
  return items.map(({ id, kind, name, importable }) => ({ id, kind, name, importable }));
}

async function rulebookOf(source: ImportSource) {
  const items = await source.listItems();
  const item = items.find((candidate) => candidate.kind === "rulebook");
  if (!item) return undefined;
  return { item, payload: await source.readItem(item.id) };
}

describe("Codex", () => {
  it("감지: 폴더가 없으면 설치 안 됨, 있으면 configDir", async () => {
    const source = createCodexSource({ homeDir: home, env: {} });
    expect(await source.detect()).toEqual({ installed: false });
    await mkdir(join(home, ".codex"));
    expect(await source.detect()).toEqual({ installed: true, configDir: join(home, ".codex") });
    expect(source.id).toBe("codex");
  });

  it("환경 변수가 빈 문자열이면 설정되지 않은 것으로 보고 기본 경로를 쓴다", async () => {
    await mkdir(join(home, ".codex"));
    await mkdir(join(home, ".copilot"));
    await mkdir(join(home, ".pi", "agent"), { recursive: true });
    await mkdir(join(home, ".gemini"));
    expect((await createCodexSource({ homeDir: home, env: { CODEX_HOME: "" } }).detect()).configDir).toBe(join(home, ".codex"));
    expect((await createCopilotSource({ homeDir: home, env: { COPILOT_HOME: "" } }).detect()).configDir).toBe(join(home, ".copilot"));
    expect((await createPiSource({ homeDir: home, env: { PI_CODING_AGENT_DIR: "" } }).detect()).configDir).toBe(join(home, ".pi", "agent"));
    expect((await createGeminiSource({ homeDir: home, env: { GEMINI_CLI_HOME: "" } }).detect()).configDir).toBe(join(home, ".gemini"));
  });

  it("CODEX_HOME이 있으면 그 폴더를 쓰고 ~/.codex는 보지 않는다", async () => {
    await put(join(home, ".codex", "AGENTS.md"), "기본");
    await put(join(home, "custom", "AGENTS.md"), "지정");
    const source = createCodexSource({ homeDir: home, env: { CODEX_HOME: join(home, "custom") } });
    expect((await source.detect()).configDir).toBe(join(home, "custom"));
    const rulebook = await rulebookOf(source);
    expect(rulebook?.payload).toEqual({ kind: "rulebook", text: "지정", files: [] });
  });

  it("AGENTS.override.md가 있으면 그것을, 없으면 AGENTS.md를 룰북으로 쓴다", async () => {
    const dir = join(home, ".codex");
    await put(join(dir, "AGENTS.md"), "일반");
    const source = createCodexSource({ homeDir: home, env: {} });
    let rulebook = await rulebookOf(source);
    expect(rulebook?.item.name).toBe("AGENTS.md");
    expect(rulebook?.item.id).toBe("rulebook");
    expect(rulebook?.item.fingerprint).toBe(fingerprintJson({ text: "일반", files: [] }));

    await put(join(dir, "AGENTS.override.md"), "덮어쓰기");
    rulebook = await rulebookOf(source);
    expect(rulebook?.item.name).toBe("AGENTS.md");
    expect(rulebook?.payload).toEqual({ kind: "rulebook", text: "덮어쓰기", files: [] });
  });

  it("룰북의 @ 참조는 따라가지 않는다", async () => {
    await put(join(home, ".codex", "AGENTS.md"), "@other.md\n");
    await put(join(home, ".codex", "other.md"), "다른 파일");
    const rulebook = await rulebookOf(createCodexSource({ homeDir: home, env: {} }));
    expect(rulebook?.payload).toMatchObject({ files: [] });
  });

  it("config.toml이 있으면 파일마다 가져올 수 없는 항목 하나", async () => {
    await put(join(home, ".codex", "config.toml"), "[mcp_servers.x]\ncommand = 'y'\n");
    const items = await createCodexSource({ homeDir: home, env: {} }).listItems();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "mcp", name: "config.toml", importable: false, reason: NOT_YET });
    expect(items[0]?.fingerprint).toBe(fingerprintText("[mcp_servers.x]\ncommand = 'y'\n"));
    await expect(createCodexSource({ homeDir: home, env: {} }).readItem(items[0]?.id ?? "")).rejects.toThrow();
  });

  it("스킬은 공통 위치 소스의 몫이라 여기에 나오지 않는다", async () => {
    await mkdir(join(home, ".codex"), { recursive: true });
    await putSkill(join(home, ".agents", "skills"), "shared");
    await putSkill(join(home, ".codex", "skills"), "own");
    expect(await createCodexSource({ homeDir: home, env: {} }).listItems()).toEqual([]);
  });

  it("없는 항목 id는 던진다", async () => {
    await mkdir(join(home, ".codex"), { recursive: true });
    await expect(createCodexSource({ homeDir: home, env: {} }).readItem("rulebook")).rejects.toThrow();
  });

  it.skipIf(runningAsRoot)("룰북을 읽지 못하면(EACCES) 이유를 담아 던진다", async () => {
    const file = join(home, ".codex", "AGENTS.md");
    await put(file, "x");
    await chmod(file, 0o000);
    try {
      await expect(createCodexSource({ homeDir: home, env: {} }).listItems()).rejects.toThrow(/EACCES/);
    } finally {
      await chmod(file, 0o644);
    }
  });
});

describe("Gemini CLI", () => {
  const dir = () => join(home, ".gemini");

  it("감지: GEMINI_CLI_HOME이 있으면 그 아래 .gemini", async () => {
    const source = createGeminiSource({ homeDir: home, env: { GEMINI_CLI_HOME: join(home, "alt") } });
    expect(await source.detect()).toEqual({ installed: false });
    await mkdir(join(home, "alt", ".gemini"), { recursive: true });
    expect(await source.detect()).toEqual({ installed: true, configDir: join(home, "alt", ".gemini") });
    expect(source.id).toBe("gemini");
  });

  it("기본 룰북은 GEMINI.md", async () => {
    await put(join(dir(), "GEMINI.md"), "제미니");
    const rulebook = await rulebookOf(createGeminiSource({ homeDir: home, env: {} }));
    expect(rulebook?.item.name).toBe("GEMINI.md");
    expect(rulebook?.payload).toEqual({ kind: "rulebook", text: "제미니", files: [] });
  });

  it("context.fileName 문자열", async () => {
    await put(join(dir(), "settings.json"), JSON.stringify({ context: { fileName: "RULES.md" } }));
    await put(join(dir(), "RULES.md"), "규칙");
    await put(join(dir(), "GEMINI.md"), "무시");
    const rulebook = await rulebookOf(createGeminiSource({ homeDir: home, env: {} }));
    expect(rulebook?.item.name).toBe("RULES.md");
    expect(rulebook?.payload).toMatchObject({ text: "규칙" });
  });

  it("context.fileName 배열은 있는 파일을 배열 순서대로 이어 하나의 룰북, 각 파일은 files", async () => {
    await put(join(dir(), "settings.json"), JSON.stringify({ context: { fileName: ["C.md", "A.md", "none.md", "B.md"] } }));
    await put(join(dir(), "A.md"), "에이");
    await put(join(dir(), "B.md"), "비");
    await put(join(dir(), "C.md"), "씨");
    await put(join(dir(), "GEMINI.md"), "배열에 없으니 무시");
    const rulebook = await rulebookOf(createGeminiSource({ homeDir: home, env: {} }));
    const files = [
      { relPath: "C.md", text: "씨" },
      { relPath: "A.md", text: "에이" },
      { relPath: "B.md", text: "비" },
    ];
    expect(rulebook?.payload).toEqual({ kind: "rulebook", text: "씨\n\n에이\n\n비", files });
    expect(rulebook?.item.fingerprint).toBe(fingerprintJson({ text: "씨\n\n에이\n\n비", files }));
  });

  it("context.fileName 배열 중 하나만 있으면 그 파일 하나가 룰북", async () => {
    await put(join(dir(), "settings.json"), JSON.stringify({ context: { fileName: ["A.md", "B.md"] } }));
    await put(join(dir(), "B.md"), "비");
    const rulebook = await rulebookOf(createGeminiSource({ homeDir: home, env: {} }));
    expect(rulebook?.payload).toEqual({ kind: "rulebook", text: "비", files: [] });
  });

  it("배열 중 일부만 있어도 모두 있어도 name·id가 같다(설정 순서의 목록)", async () => {
    await put(join(dir(), "settings.json"), JSON.stringify({ context: { fileName: ["C.md", "A.md", "B.md"] } }));
    const source = createGeminiSource({ homeDir: home, env: {} });
    await put(join(dir(), "A.md"), "에이");
    const partial = (await rulebookOf(source))?.item;
    await put(join(dir(), "B.md"), "비");
    await put(join(dir(), "C.md"), "씨");
    const all = (await rulebookOf(source))?.item;
    expect(partial?.name).toBe("C.md + A.md + B.md");
    expect(all?.name).toBe(partial?.name);
    expect(all?.id).toBe(partial?.id);
  });

  it("배열 룰북에 @ 참조가 섞이면 files는 목록 파일 다음에 참조 파일 순서", async () => {
    await put(join(dir(), "settings.json"), JSON.stringify({ context: { fileName: ["A.md", "B.md"] } }));
    await put(join(dir(), "A.md"), "에이 @extra.md");
    await put(join(dir(), "B.md"), "비");
    await put(join(dir(), "extra.md"), "추가");
    const rulebook = await rulebookOf(createGeminiSource({ homeDir: home, env: {} }));
    const files = [
      { relPath: "A.md", text: "에이 @extra.md" },
      { relPath: "B.md", text: "비" },
      { relPath: "extra.md", text: "추가" },
    ];
    expect(rulebook?.payload).toEqual({ kind: "rulebook", text: "에이 @extra.md\n\n비", files });
    expect(rulebook?.item.fingerprint).toBe(fingerprintJson({ text: "에이 @extra.md\n\n비", files }));
  });

  it("룰북의 @ 참조 파일을 files에 담고 지문에 함께 쓴다", async () => {
    await put(join(dir(), "GEMINI.md"), "@extra.md\n");
    await put(join(dir(), "extra.md"), "추가");
    const rulebook = await rulebookOf(createGeminiSource({ homeDir: home, env: {} }));
    expect(rulebook?.payload).toEqual({ kind: "rulebook", text: "@extra.md\n", files: [{ relPath: "extra.md", text: "추가" }] });
    expect(rulebook?.item.fingerprint).toBe(
      fingerprintJson({ text: "@extra.md\n", files: [{ relPath: "extra.md", text: "추가" }] }),
    );
  });

  it("폴더를 가리키는 참조는 경고 없이 건너뛴다", async () => {
    await put(join(dir(), "GEMINI.md"), "@sub\n");
    await mkdir(join(dir(), "sub"));
    const warnings: string[] = [];
    const items = await createGeminiSource({ homeDir: home, env: {}, onWarning: (m) => warnings.push(m) }).listItems();
    expect(items).toHaveLength(1);
    expect(warnings).toEqual([]);
  });

  it("스킬 목록", async () => {
    await putSkill(join(dir(), "skills"), "alpha");
    await putSkill(join(dir(), "skills"), "beta-dir", "beta");
    const source = createGeminiSource({ homeDir: home, env: {} });
    const items = await source.listItems();
    expect(summary(items)).toEqual([
      { id: "skill:alpha", kind: "skill", name: "alpha", importable: true },
      { id: "skill:beta-dir", kind: "skill", name: "beta", importable: true },
    ]);
    expect(items[0]?.fingerprint).toBe(await fingerprintDir(join(dir(), "skills", "alpha")));
    expect(await source.readItem("skill:alpha")).toEqual({ kind: "skill", name: "alpha", dir: join(dir(), "skills", "alpha") });
  });

  it("settings.json에 mcpServers가 있으면 가져올 수 없는 항목", async () => {
    await put(join(dir(), "settings.json"), JSON.stringify({ mcpServers: { a: { command: "x" } }, theme: "dark" }));
    const items = await createGeminiSource({ homeDir: home, env: {} }).listItems();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "mcp", name: "settings.json", importable: false, reason: NOT_YET });
    expect(items[0]?.fingerprint).toBe(fingerprintJson({ a: { command: "x" } }));
  });

  it("mcpServers가 없으면 항목이 없다", async () => {
    await put(join(dir(), "settings.json"), JSON.stringify({ theme: "dark" }));
    expect(await createGeminiSource({ homeDir: home, env: {} }).listItems()).toEqual([]);
  });

  it("깨진 settings.json은 이유를 담아 던진다", async () => {
    await put(join(dir(), "settings.json"), "{");
    await expect(createGeminiSource({ homeDir: home, env: {} }).listItems()).rejects.toThrow(/settings\.json/);
  });
});

describe("Pi", () => {
  const dir = () => join(home, ".pi", "agent");

  it("감지와 PI_CODING_AGENT_DIR", async () => {
    expect(await createPiSource({ homeDir: home, env: {} }).detect()).toEqual({ installed: false });
    await mkdir(dir(), { recursive: true });
    expect(await createPiSource({ homeDir: home, env: {} }).detect()).toEqual({ installed: true, configDir: dir() });
    await put(join(home, "pi-alt", "AGENTS.md"), "지정");
    const source = createPiSource({ homeDir: home, env: { PI_CODING_AGENT_DIR: join(home, "pi-alt") } });
    expect((await source.detect()).configDir).toBe(join(home, "pi-alt"));
    expect((await rulebookOf(source))?.payload).toMatchObject({ text: "지정" });
    expect(source.id).toBe("pi");
  });

  it("룰북 이름 순서: override → AGENTS.md → CLAUDE.md", async () => {
    await put(join(dir(), "CLAUDE.md"), "클로드");
    const source = createPiSource({ homeDir: home, env: {} });
    expect((await rulebookOf(source))?.payload).toMatchObject({ text: "클로드" });
    await put(join(dir(), "AGENTS.md"), "에이전트");
    expect((await rulebookOf(source))?.payload).toMatchObject({ text: "에이전트" });
    await put(join(dir(), "AGENTS.override.md"), "덮어쓰기");
    const rulebook = await rulebookOf(source);
    // 어떤 파일이 쓰이든 항목 이름은 같다(가져오기 기록이 name으로 맞춤)
    expect(rulebook?.item.name).toBe("AGENTS.md");
    expect(rulebook?.payload).toEqual({ kind: "rulebook", text: "덮어쓰기", files: [] });
  });

  it("스킬 목록은 skills/", async () => {
    await putSkill(join(dir(), "skills"), "s1");
    expect(summary(await createPiSource({ homeDir: home, env: {} }).listItems())).toEqual([
      { id: "skill:s1", kind: "skill", name: "s1", importable: true },
    ]);
  });
});

describe("OpenCode", () => {
  const dir = () => join(home, ".config", "opencode");

  it("감지, AGENTS.md, 스킬", async () => {
    const source = createOpenCodeSource({ homeDir: home, env: {} });
    expect(await source.detect()).toEqual({ installed: false });
    await put(join(dir(), "AGENTS.md"), "룰");
    await putSkill(join(dir(), "skills"), "k");
    expect(await source.detect()).toEqual({ installed: true, configDir: dir() });
    expect(summary(await source.listItems())).toEqual([
      { id: "rulebook", kind: "rulebook", name: "AGENTS.md", importable: true },
      { id: "skill:k", kind: "skill", name: "k", importable: true },
    ]);
    expect(source.id).toBe("opencode");
  });

  it("opencode.json이나 opencode.jsonc가 있으면 파일마다 가져올 수 없는 항목 하나", async () => {
    await put(join(dir(), "opencode.jsonc"), "// 주석\n{}\n");
    const items = await createOpenCodeSource({ homeDir: home, env: {} }).listItems();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "mcp", name: "opencode.jsonc", importable: false, reason: NOT_YET });
    await put(join(dir(), "opencode.json"), "{}");
    const both = await createOpenCodeSource({ homeDir: home, env: {} }).listItems();
    expect(both.map((item) => item.name)).toEqual(["opencode.json", "opencode.jsonc"]);
    expect(both.every((item) => item.kind === "mcp" && !item.importable)).toBe(true);
  });
});

describe("Cursor", () => {
  const dir = () => join(home, ".cursor");

  it("감지에 User rules 안내 note", async () => {
    const source = createCursorSource({ homeDir: home, env: {} });
    expect(await source.detect()).toEqual({ installed: false });
    await mkdir(dir());
    expect(await source.detect()).toEqual({
      installed: true,
      configDir: dir(),
      note: "Cursor 앱 설정의 User rules는 파일이 아니라 가져올 수 없습니다",
    });
    expect(source.id).toBe("cursor");
  });

  it("rules가 파일이면 그 파일이 룰북", async () => {
    await put(join(dir(), "rules"), "단일 규칙");
    const rulebook = await rulebookOf(createCursorSource({ homeDir: home, env: {} }));
    expect(rulebook?.item.name).toBe("rules");
    expect(rulebook?.payload).toEqual({ kind: "rulebook", text: "단일 규칙", files: [] });
  });

  it("rules가 폴더면 .md·.mdc를 이름순으로 이어 하나의 룰북, 각 파일은 files", async () => {
    await put(join(dir(), "rules", "b.mdc"), "비");
    await put(join(dir(), "rules", "a.md"), "에이");
    await put(join(dir(), "rules", "c.txt"), "무시");
    await put(join(dir(), "rules", "nested", "d.md"), "하위 폴더도 무시");
    const rulebook = await rulebookOf(createCursorSource({ homeDir: home, env: {} }));
    const files = [
      { relPath: "rules/a.md", text: "에이" },
      { relPath: "rules/b.mdc", text: "비" },
    ];
    expect(rulebook?.payload).toEqual({ kind: "rulebook", text: "에이\n\n비", files });
    expect(rulebook?.item.fingerprint).toBe(fingerprintJson({ text: "에이\n\n비", files }));
  });

  it("규칙 파일이 없는 폴더는 항목이 없다", async () => {
    await put(join(dir(), "rules", "memo.txt"), "x");
    expect(await createCursorSource({ homeDir: home, env: {} }).listItems()).toEqual([]);
  });

  it("rules 폴더 안 개별 파일의 오류는 경고하고 건너뛴다", async () => {
    await put(join(dir(), "rules", "a.md"), "에이");
    await symlink(join(dir(), "rules", "missing-target.md"), join(dir(), "rules", "broken.md"));
    const warnings: string[] = [];
    const rulebook = await rulebookOf(createCursorSource({ homeDir: home, env: {}, onWarning: (m) => warnings.push(m) }));
    expect(rulebook?.payload).toEqual({ kind: "rulebook", text: "에이", files: [{ relPath: "rules/a.md", text: "에이" }] });
    expect(warnings.some((message) => message.includes("broken.md"))).toBe(true);
  });

  it.skipIf(runningAsRoot)("rules 폴더 자체를 읽지 못하면 다른 어댑터와 같은 문구로 던진다", async () => {
    await put(join(dir(), "rules", "a.md"), "에이");
    await chmod(join(dir(), "rules"), 0o000);
    try {
      await expect(createCursorSource({ homeDir: home, env: {} }).listItems()).rejects.toThrow(/rules을 읽지 못했습니다: EACCES/);
    } finally {
      await chmod(join(dir(), "rules"), 0o755);
    }
  });

  it("스킬은 skills/", async () => {
    await putSkill(join(dir(), "skills"), "cs");
    expect(summary(await createCursorSource({ homeDir: home, env: {} }).listItems())).toEqual([
      { id: "skill:cs", kind: "skill", name: "cs", importable: true },
    ]);
  });
});

describe("Copilot CLI", () => {
  it("감지와 COPILOT_HOME", async () => {
    expect(await createCopilotSource({ homeDir: home, env: {} }).detect()).toEqual({ installed: false });
    await put(join(home, ".copilot", "copilot-instructions.md"), "기본");
    await put(join(home, "cp", "copilot-instructions.md"), "지정");
    expect((await createCopilotSource({ homeDir: home, env: {} }).detect()).configDir).toBe(join(home, ".copilot"));
    const source = createCopilotSource({ homeDir: home, env: { COPILOT_HOME: join(home, "cp") } });
    expect((await source.detect()).configDir).toBe(join(home, "cp"));
    expect((await rulebookOf(source))?.payload).toMatchObject({ text: "지정" });
    expect(source.id).toBe("copilot");
  });

  it("스킬과 config.json 항목", async () => {
    await putSkill(join(home, ".copilot", "skills"), "cp1");
    await put(join(home, ".copilot", "config.json"), "{\"trusted_folders\":[]}");
    const items = await createCopilotSource({ homeDir: home, env: {} }).listItems();
    expect(summary(items)).toEqual([
      { id: "skill:cp1", kind: "skill", name: "cp1", importable: true },
      { id: "unsupported:config.json", kind: "mcp", name: "config.json", importable: false },
    ]);
    expect(items[1]?.reason).toBe(NOT_YET);
    expect(items[1]?.fingerprint).toBe(fingerprintText("{\"trusted_folders\":[]}"));
  });
});

describe("공통 위치(~/.agents/skills)", () => {
  it("감지와 스킬 목록", async () => {
    const source = createCommonSkillsSource({ homeDir: home, env: {} });
    expect(source.id).toBe("agents-skills");
    expect(await source.detect()).toEqual({ installed: false });
    const root = join(home, ".agents", "skills");
    await putSkill(root, "one");
    expect(await source.detect()).toEqual({ installed: true, configDir: root });
    const items = await source.listItems();
    expect(summary(items)).toEqual([{ id: "skill:one", kind: "skill", name: "one", importable: true }]);
    expect(await source.readItem("skill:one")).toEqual({ kind: "skill", name: "one", dir: join(root, "one") });
  });

  it("다른 소스에는 섞이지 않는다", async () => {
    await putSkill(join(home, ".agents", "skills"), "shared");
    for (const dirName of [".codex", ".gemini", ".pi/agent", ".config/opencode", ".cursor", ".copilot"]) {
      await mkdir(join(home, dirName), { recursive: true });
    }
    for (const source of allSources({ homeDir: home, env: {} })) {
      const items = await source.listItems();
      const skills = items.filter((item) => item.kind === "skill").map((item) => item.name);
      expect(skills, source.id).toEqual(source.id === "agents-skills" ? ["shared"] : []);
    }
  });
});

describe("allSources", () => {
  it("모든 어댑터가 정해진 순서로 들어 있다", () => {
    expect(allSources({ homeDir: home, env: {} }).map((source) => source.id)).toEqual([
      "claude-code",
      "codex",
      "gemini",
      "pi",
      "opencode",
      "cursor",
      "copilot",
      "agents-skills",
    ]);
  });

  it.skipIf(runningAsRoot)("onWarning이 어댑터에 전달된다", async () => {
    // Gemini 룰북의 참조 파일 읽기 오류는 onWarning으로 나간다
    const dir = join(home, ".gemini");
    await put(join(dir, "GEMINI.md"), "@locked.md\n");
    const locked = join(dir, "locked.md");
    await put(locked, "x");
    await chmod(locked, 0o000);
    const warnings: string[] = [];
    try {
      const gemini = allSources({ homeDir: home, env: {}, onWarning: (m) => warnings.push(m) }).find((s) => s.id === "gemini");
      await gemini?.listItems();
    } finally {
      await chmod(locked, 0o644);
    }
    expect(warnings.some((message) => message.includes("locked.md"))).toBe(true);
  });
});
