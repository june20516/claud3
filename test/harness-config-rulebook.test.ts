import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { HookInput } from "../src/harness/hooks.js";
import {
  DEFAULT_RULEBOOK_NAMES,
  expandImports,
  findProjectRoot,
  readRulebookChain,
} from "../src/harness/config/rulebook.js";
import { createSubdirRulebookHandler } from "../src/harness/config/subdirRulebook.js";

/** root는 chmod 000 파일도 읽으므로 권한 오류 테스트를 건너뛴다 */
const runningAsRoot = process.getuid?.() === 0;

let base: string;
let home: string;
let project: string;

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "harness config rulebook ")));
  home = join(base, "home");
  project = join(base, "project");
  await mkdir(home, { recursive: true });
  await mkdir(project, { recursive: true });
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

async function put(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
}

describe("findProjectRoot", () => {
  it("위로 올라가 .git 폴더가 있는 첫 디렉터리를 찾는다", async () => {
    await mkdir(join(project, ".git"), { recursive: true });
    await mkdir(join(project, "a", "b"), { recursive: true });
    expect(await findProjectRoot(join(project, "a", "b"))).toBe(project);
  });

  it(".git이 파일이어도(worktree) 루트로 본다", async () => {
    await put(join(project, "a", ".git"), "gitdir: /x");
    await mkdir(join(project, "a", "b"), { recursive: true });
    expect(await findProjectRoot(join(project, "a", "b"))).toBe(join(project, "a"));
  });

  it("git 루트가 없으면 cwd다", async () => {
    const cwd = join(base, "nogit", "x");
    await mkdir(cwd, { recursive: true });
    expect(await findProjectRoot(cwd)).toBe(cwd);
  });
});

describe("readRulebookChain", () => {
  it("전역 → 루트 → 중간 → cwd, 디렉터리 안은 AGENTS.md → CLAUDE.md → .claude/CLAUDE.md 순서다", async () => {
    const global = join(base, "config", "AGENTS.md");
    await put(global, "전역");
    await put(join(project, "AGENTS.md"), "루트 A");
    await put(join(project, "CLAUDE.md"), "루트 C");
    await put(join(project, ".claude", "CLAUDE.md"), "루트 점C");
    await put(join(project, "mid", "CLAUDE.md"), "중간 C");
    await put(join(project, "mid", "cwd", "AGENTS.md"), "cwd A");
    await put(join(project, "mid", "cwd", "sub", "AGENTS.md"), "아래는 넣지 않음");

    const result = await readRulebookChain({
      globalRulebook: global,
      projectRoot: project,
      cwd: join(project, "mid", "cwd"),
      names: DEFAULT_RULEBOOK_NAMES,
      homeDir: home,
    });
    expect(result.text).toBe(["전역", "루트 A", "루트 C", "루트 점C", "중간 C", "cwd A"].join("\n\n"));
    expect(result.files).toEqual([
      global,
      join(project, "AGENTS.md"),
      join(project, "CLAUDE.md"),
      join(project, ".claude", "CLAUDE.md"),
      join(project, "mid", "CLAUDE.md"),
      join(project, "mid", "cwd", "AGENTS.md"),
    ]);
  });

  it("names가 AGENTS.md뿐이면 CLAUDE.md와 .claude/CLAUDE.md는 보지 않는다", async () => {
    await put(join(project, "AGENTS.md"), "A");
    await put(join(project, "CLAUDE.md"), "C");
    await put(join(project, ".claude", "CLAUDE.md"), "점C");
    const result = await readRulebookChain({
      globalRulebook: join(base, "없음.md"),
      projectRoot: project,
      cwd: project,
      names: ["AGENTS.md"],
      homeDir: home,
    });
    expect(result).toEqual({ text: "A", files: [join(project, "AGENTS.md")] });
  });

  it.skipIf(runningAsRoot)("읽을 수 없는 룰북 파일(EACCES)은 경고하고 건너뛴다", async () => {
    await put(join(project, "AGENTS.md"), "막힘");
    await chmod(join(project, "AGENTS.md"), 0o000);
    await put(join(project, "CLAUDE.md"), "C");
    const warnings: string[] = [];
    const result = await readRulebookChain({
      globalRulebook: join(base, "없음.md"),
      projectRoot: project,
      cwd: project,
      names: DEFAULT_RULEBOOK_NAMES,
      homeDir: home,
      onWarning: (message) => warnings.push(message),
    });
    expect(result).toEqual({ text: "C", files: [join(project, "CLAUDE.md")] });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(`${join(project, "AGENTS.md")}을 읽지 못해 건너뜁니다`);
  });

  it("룰북 안의 @경로를 펼친다", async () => {
    await put(join(project, "docs", "style.md"), "스타일");
    await put(join(project, "AGENTS.md"), "본문\n@docs/style.md");
    const result = await readRulebookChain({
      globalRulebook: join(base, "없음.md"),
      projectRoot: project,
      cwd: project,
      names: DEFAULT_RULEBOOK_NAMES,
      homeDir: home,
    });
    expect(result.text).toBe("본문\n스타일");
  });
});

describe("expandImports", () => {
  it("상대 경로와 ~/ 경로를 펼치고 공백 뒤 @도 본다", async () => {
    await put(join(project, "a.md"), "가");
    await put(join(home, "b.md"), "나");
    const text = await expandImports("@a.md\n참고 @~/b.md 끝", project, home);
    expect(text).toBe("가\n참고 나 끝");
  });

  it("펼친 파일 안의 @는 그 파일 기준으로 펼친다", async () => {
    await put(join(project, "x", "a.md"), "@b.md");
    await put(join(project, "x", "b.md"), "깊은 곳");
    expect(await expandImports("@x/a.md", project, home)).toBe("깊은 곳");
  });

  it("깊이 5까지 펼치고 6단계는 그대로 둔다", async () => {
    for (let level = 1; level <= 6; level += 1) {
      await put(join(project, `l${level}.md`), level < 6 ? `${level} @l${level + 1}.md` : "6단계");
    }
    expect(await expandImports("@l1.md", project, home)).toBe("1 2 3 4 5 @l6.md");
  });

  it("코드 블록 안은 펼치지 않는다", async () => {
    await put(join(project, "a.md"), "가");
    const text = "```\n@a.md\n```\n@a.md";
    expect(await expandImports(text, project, home)).toBe("```\n@a.md\n```\n가");
  });

  it("인라인 코드 안의 @는 펼치지 않는다", async () => {
    await put(join(project, "a.md"), "가");
    const text = "`npm i @a.md` 그리고 @a.md 또 ``x @a.md``";
    expect(await expandImports(text, project, home)).toBe("`npm i @a.md` 그리고 가 또 ``x @a.md``");
  });

  it("백틱이 홀수 개인 줄에서도 코드 구간 밖의 @경로는 펼친다", async () => {
    await put(join(project, "rules.md"), "규칙");
    expect(await expandImports("`` ` `` 다음 @rules.md", project, home)).toBe("`` ` `` 다음 규칙");
    expect(await expandImports("짝 없는 ` 백틱 @rules.md", project, home)).toBe("짝 없는 ` 백틱 규칙");
  });

  it.skipIf(runningAsRoot)("읽을 수 없는 @ 대상(EACCES)은 경고하고 그대로 둔다", async () => {
    await put(join(project, "a.md"), "가");
    await chmod(join(project, "a.md"), 0o000);
    const warnings: string[] = [];
    expect(await expandImports("@a.md", project, home, 0, (message) => warnings.push(message))).toBe("@a.md");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(`${join(project, "a.md")}을 읽지 못해 건너뜁니다`);
  });

  it("없는 파일과 메일 주소는 그대로 둔다", async () => {
    const text = "@없음.md\nme@example.com";
    expect(await expandImports(text, project, home)).toBe(text);
  });
});

function postToolUse(toolName: string, toolInput: Record<string, unknown>): HookInput {
  return {
    point: "PostToolUse",
    sessionId: "s",
    cwd: project,
    permissionMode: "default",
    toolName,
    toolInput,
    toolUseId: "t",
    toolResult: "",
  };
}

describe("createSubdirRulebookHandler", () => {
  async function run(
    handler: ReturnType<typeof createSubdirRulebookHandler>,
    input: HookInput,
  ): Promise<string | undefined> {
    const postToolUse = handler.handlers.PostToolUse;
    if (!postToolUse) throw new Error("PostToolUse 처리기가 없습니다");
    return (await postToolUse.run(input, new AbortController().signal)).additionalContext;
  }

  it("cwd 아래 디렉터리의 룰북을 바깥부터 한 번만 더하고 reset 뒤 다시 더한다", async () => {
    await put(join(project, "AGENTS.md"), "루트는 이미 시스템에");
    await put(join(project, "pkg", "AGENTS.md"), "pkg 지침");
    await put(join(project, "pkg", "src", "CLAUDE.md"), "src 지침");
    await put(join(project, "pkg", "src", "a.ts"), "");
    const handler = createSubdirRulebookHandler({
      projectRoot: project,
      cwd: project,
      names: DEFAULT_RULEBOOK_NAMES,
      homeDir: home,
    });

    const first = await run(handler, postToolUse("Read", { file_path: "pkg/src/a.ts" }));
    expect(first).toBe("이 디렉터리의 지침(pkg):\npkg 지침\n\n이 디렉터리의 지침(pkg/src):\nsrc 지침");
    expect(await run(handler, postToolUse("Edit", { file_path: join(project, "pkg", "src", "a.ts") }))).toBeUndefined();

    handler.reset();
    expect(await run(handler, postToolUse("Read", { file_path: "pkg/src/a.ts" }))).toBe(first);
  });

  it("cwd가 루트의 하위 폴더여도 머리 경로는 프로젝트 루트 기준이다", async () => {
    await put(join(project, "app", "pkg", "AGENTS.md"), "pkg 지침");
    const cwd = join(project, "app");
    const handler = createSubdirRulebookHandler({
      projectRoot: project,
      cwd,
      names: DEFAULT_RULEBOOK_NAMES,
      homeDir: home,
    });
    const input = { ...postToolUse("Read", { file_path: "pkg/a.ts" }), cwd };
    expect(await run(handler, input)).toBe("이 디렉터리의 지침(app/pkg):\npkg 지침");
  });

  it("Grep의 path 디렉터리도 보고, cwd 밖이나 경로 없는 도구는 넘어간다", async () => {
    await put(join(project, "lib", "AGENTS.md"), "lib 지침");
    await put(join(base, "outside", "AGENTS.md"), "밖");
    const handler = createSubdirRulebookHandler({
      projectRoot: project,
      cwd: project,
      names: DEFAULT_RULEBOOK_NAMES,
      homeDir: home,
    });
    expect(await run(handler, postToolUse("Bash", { command: "ls lib" }))).toBeUndefined();
    expect(await run(handler, postToolUse("Read", { file_path: join(base, "outside", "x.ts") }))).toBeUndefined();
    expect(await run(handler, postToolUse("Grep", { pattern: "x", path: "lib" }))).toBe("이 디렉터리의 지침(lib):\nlib 지침");
  });
});
