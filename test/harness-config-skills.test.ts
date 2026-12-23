import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { discoverSkills, readSkills, skillsSection, type SkillInfo } from "../src/harness/config/skills.js";
import { createUseSkillTool } from "../src/harness/tools.js";

/** root는 chmod 000 파일도 읽으므로 권한 오류 테스트를 건너뛴다 */
const runningAsRoot = process.getuid?.() === 0;

let base: string;

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "harness config skills ")));
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

async function put(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
}

describe("readSkills", () => {
  it("겹치거나 끈 스킬도 거르지 않고 폴더 순서대로 모두 읽는다", async () => {
    await put(join(base, "app", "a", "SKILL.md"), "---\nname: same\n---\n");
    await put(join(base, "app", "b", "SKILL.md"), "---\nname: same\n---\n");
    await put(join(base, "project", "c", "SKILL.md"), "본문");
    const found: SkillInfo[] = [];
    for await (const skill of readSkills([
      { dir: join(base, "app"), origin: "app" },
      { dir: join(base, "project"), origin: "project" },
    ])) {
      found.push(skill);
    }
    expect(found.map((skill) => [skill.name, skill.dir, skill.origin])).toEqual([
      ["same", join(base, "app", "a"), "app"],
      ["same", join(base, "app", "b"), "app"],
      ["c", join(base, "project", "c"), "project"],
    ]);
  });
});

describe("discoverSkills", () => {
  it("SKILL.md 앞머리의 name·description을 읽고, name이 없으면 폴더 이름을 쓴다", async () => {
    await put(join(base, "app", "one", "SKILL.md"), '---\nname: first\ndescription: "첫 스킬"\n---\n본문');
    await put(join(base, "app", "two", "SKILL.md"), "---\ndescription: >\n  여러 줄\n  설명\n---\n본문");
    await put(join(base, "app", "empty", "README.md"), "SKILL.md 없음");
    const skills = await discoverSkills([{ dir: join(base, "app"), origin: "app" }]);
    expect(skills).toEqual([
      { name: "first", description: "첫 스킬", dir: join(base, "app", "one"), origin: "app" },
      { name: "two", description: "여러 줄 설명", dir: join(base, "app", "two"), origin: "app" },
    ]);
  });

  it("이름이 겹치면 앞 출처가 이기고 진 것은 경고한다. 없는 폴더는 건너뛴다", async () => {
    await put(join(base, "app", "x", "SKILL.md"), "---\nname: x\ndescription: 앱\n---\n");
    await put(join(base, "project", "x", "SKILL.md"), "---\nname: x\ndescription: 프로젝트\n---\n");
    const warnings: string[] = [];
    const skills = await discoverSkills(
      [
        { dir: join(base, "app"), origin: "app" },
        { dir: join(base, "없음"), origin: "plugin:p" },
        { dir: join(base, "project"), origin: "project" },
      ],
      { onWarning: (message) => warnings.push(message) },
    );
    expect(skills.map((skill) => skill.description)).toEqual(["앱"]);
    expect(warnings).toEqual([`스킬 "x"가 겹쳐 project 쪽(${join(base, "project", "x")})은 쓰지 않습니다`]);
  });

  it("심볼릭 링크로 둔 스킬 폴더도 읽고, 깨진 링크는 경고하고 건너뛴다", async () => {
    await put(join(base, "shared", "linked", "SKILL.md"), "---\nname: linked\ndescription: 링크\n---\n");
    await mkdir(join(base, "app"), { recursive: true });
    await symlink(join(base, "shared", "linked"), join(base, "app", "linked"));
    await symlink(join(base, "nowhere"), join(base, "app", "broken"));
    const warnings: string[] = [];
    const skills = await discoverSkills([{ dir: join(base, "app"), origin: "app" }], {
      onWarning: (message) => warnings.push(message),
    });
    expect(skills).toEqual([{ name: "linked", description: "링크", dir: join(base, "app", "linked"), origin: "app" }]);
    expect(warnings).toEqual([`스킬 폴더 링크가 깨져 건너뜁니다: ${join(base, "app", "broken")}`]);
  });

  it("순환 링크(a → b → a)와 자기 자신을 가리키는 링크는 경고만 내고 끝난다", async () => {
    const app = join(base, "app");
    await put(join(app, "ok", "SKILL.md"), "---\nname: ok\n---\n");
    await symlink(join(app, "b"), join(app, "a"));
    await symlink(join(app, "a"), join(app, "b"));
    await symlink(join(app, "self"), join(app, "self"));
    const warnings: string[] = [];
    const skills = await discoverSkills([{ dir: app, origin: "app" }], { onWarning: (message) => warnings.push(message) });
    expect(skills.map((skill) => skill.name)).toEqual(["ok"]);
    expect(warnings).toEqual(["a", "b", "self"].map((name) => `스킬 폴더 링크가 깨져 건너뜁니다: ${join(app, name)}`));
  });

  it.skipIf(runningAsRoot)("읽을 수 없는 SKILL.md(EACCES)는 경고하고 건너뛴다", async () => {
    await put(join(base, "app", "locked", "SKILL.md"), "---\nname: locked\n---\n");
    await chmod(join(base, "app", "locked", "SKILL.md"), 0o000);
    await put(join(base, "app", "ok", "SKILL.md"), "---\nname: ok\n---\n");
    const warnings: string[] = [];
    const skills = await discoverSkills([{ dir: join(base, "app"), origin: "app" }], {
      onWarning: (message) => warnings.push(message),
    });
    expect(skills.map((skill) => skill.name)).toEqual(["ok"]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(`${join(base, "app", "locked", "SKILL.md")}을 읽지 못해 건너뜁니다`);
  });

  it("isDisabled로 뺀 스킬은 이름 충돌에서도 이기지 않는다", async () => {
    await put(join(base, "app", "x", "SKILL.md"), "---\nname: x\n---\n");
    await put(join(base, "project", "x", "SKILL.md"), "---\nname: x\n---\n");
    const skills = await discoverSkills(
      [
        { dir: join(base, "app"), origin: "app" },
        { dir: join(base, "project"), origin: "project" },
      ],
      { isDisabled: (skill) => skill.origin === "app" },
    );
    expect(skills.map((skill) => skill.origin)).toEqual(["project"]);
  });
});

describe("skillsSection", () => {
  it("스킬 목록 문단을 만들고, 없으면 빈 문자열이다", () => {
    const skills: SkillInfo[] = [
      { name: "a", description: "에이", dir: "/a", origin: "app" },
      { name: "b", description: "비", dir: "/b", origin: "app" },
    ];
    expect(skillsSection(skills)).toBe(
      "## 스킬\n스킬이 할 일과 맞으면 use_skill로 불러 그 지시를 따른다.\n- a — 에이\n- b — 비",
    );
    expect(skillsSection([])).toBe("");
  });
});

describe("createUseSkillTool", () => {
  const signal = new AbortController().signal;

  it("SKILL.md 본문(앞머리 제외)을 이름·폴더와 함께 돌려준다", async () => {
    const dir = join(base, "s");
    await put(join(dir, "SKILL.md"), "---\nname: s\ndescription: d\n---\n할 일\n순서");
    const tool = createUseSkillTool(() => [{ name: "s", description: "d", dir, origin: "app" }]);
    expect(tool.name).toBe("use_skill");
    expect(await tool.handler({ name: "s" }, signal)).toEqual({ text: `# s\n폴더: ${dir}\n\n할 일\n순서` });
  });

  it.skipIf(runningAsRoot)("SKILL.md를 읽을 수 없으면 던지지 않고 isError", async () => {
    const dir = join(base, "s");
    await put(join(dir, "SKILL.md"), "본문");
    await chmod(join(dir, "SKILL.md"), 0o000);
    const tool = createUseSkillTool(() => [{ name: "s", description: "", dir, origin: "app" }]);
    const result = await tool.handler({ name: "s" }, signal);
    expect(result.isError).toBe(true);
  });

  it("모르는 이름이면 isError와 있는 스킬 목록", async () => {
    const tool = createUseSkillTool(() => [
      { name: "a", description: "", dir: "/a", origin: "app" },
      { name: "b", description: "", dir: "/b", origin: "app" },
    ]);
    expect(await tool.handler({ name: "z" }, signal)).toEqual({
      text: "그런 스킬이 없습니다. 있는 스킬: a, b",
      isError: true,
    });
    expect((await tool.handler({}, signal)).isError).toBe(true);
  });
});
