import { describe, expect, it } from "vitest";
import { buildAlwaysAllow } from "../src/harness/permissionRules/alwaysAllow.js";
import { parseRule, type ParsedRule } from "../src/harness/permissionRules/parse.js";
import { ruleMatches, rulesMatch, type RuleContext, type ToolCallView } from "../src/harness/permissionRules/match.js";

const ruleCtx: RuleContext = { projectRoot: "/p", homeDir: "/h", cwd: "/p/sub" };

function parsed(texts: string[]): ParsedRule[] {
  return texts.map((text) => {
    const rule = parseRule(text);
    if ("invalid" in rule) throw new Error(text);
    return rule;
  });
}

function bash(command: string): ToolCallView {
  return { toolName: "Bash", input: { command } };
}

describe("buildAlwaysAllow", () => {
  const cases: {
    name: string;
    call: ToolCallView;
    existing?: string[];
    expected: { rules: string[]; label: string } | undefined;
  }[] = [
    { name: "하위 명령 도구는 둘째 단어까지", call: bash("npm test -- x"), expected: { rules: ["Bash(npm test *)"], label: "이 프로젝트에서 `npm test`로 시작하는 명령" } },
    { name: "그 밖의 명령은 첫 단어", call: bash("ls -la"), expected: { rules: ["Bash(ls *)"], label: "이 프로젝트에서 `ls`로 시작하는 명령" } },
    { name: "래퍼와 환경 변수 대입은 벗긴다", call: bash("NODE_ENV=test timeout 5 cargo build"), expected: { rules: ["Bash(cargo build *)"], label: "이 프로젝트에서 `cargo build`로 시작하는 명령" } },
    { name: "벗길 수 없는 환경 변수가 앞에 있으면 보이지 않는다", call: bash("FOO=1 ls"), expected: undefined },
    {
      name: "복합 명령은 하위 명령마다",
      call: bash("git add . && git commit -m x"),
      expected: { rules: ["Bash(git add *)", "Bash(git commit *)"], label: "이 프로젝트에서 `git add`, `git commit`로 시작하는 명령" },
    },
    { name: "같은 접두어는 한 번만", call: bash("ls a; ls b"), expected: { rules: ["Bash(ls *)"], label: "이 프로젝트에서 `ls`로 시작하는 명령" } },
    {
      name: "이미 allow에 맞는 하위 명령은 뺀다",
      call: bash("git add . && git commit -m x"),
      existing: ["Bash(git add *)"],
      expected: { rules: ["Bash(git commit *)"], label: "이 프로젝트에서 `git commit`로 시작하는 명령" },
    },
    {
      name: "5개까지는 보인다",
      call: bash("a1 && a2 && a3 && a4 && a5"),
      expected: { rules: ["Bash(a1 *)", "Bash(a2 *)", "Bash(a3 *)", "Bash(a4 *)", "Bash(a5 *)"], label: "이 프로젝트에서 `a1`, `a2`, `a3`, `a4`, `a5`로 시작하는 명령" },
    },
    { name: "하위 6개 이상이면 보이지 않는다", call: bash("a1 && a2 && a3 && a4 && a5 && a6"), expected: undefined },
    { name: "인자 없는 하위 명령 도구는 그 명령만", call: bash("git"), expected: { rules: ["Bash(git)"], label: "이 프로젝트에서 `git` 명령" } },
    {
      name: "접두어와 인자 없는 명령이 섞이면 문구를 나눈다",
      call: bash("git add . && npm"),
      expected: { rules: ["Bash(git add *)", "Bash(npm)"], label: "이 프로젝트에서 `git add`로 시작하는 명령, `npm` 명령" },
    },
    { name: "상대 경로는 cwd 기준으로 풀고 규칙은 루트 기준", call: { toolName: "Edit", input: { file_path: "src/x.ts" } }, expected: { rules: ["Edit(sub/src/**)"], label: "이 프로젝트에서 `sub/src/` 아래 파일 편집" } },
    { name: "cwd 바로 밑 상대 경로도 cwd 기준", call: { toolName: "Edit", input: { file_path: "a.ts" } }, expected: { rules: ["Edit(sub/**)"], label: "이 프로젝트에서 `sub/` 아래 파일 편집" } },
    { name: "cwd 위로 올라간 상대 경로가 루트 바로 밑 파일이면 그 파일만", call: { toolName: "Edit", input: { file_path: "../a.ts" } }, expected: { rules: ["Edit(/a.ts)"], label: "이 프로젝트에서 이 파일 편집" } },
    { name: "나눌 수 없는 명령은 보이지 않는다", call: bash("npm test &&"), expected: undefined },
    { name: "명령 치환이 있으면 보이지 않는다", call: bash("echo $(whoami)"), expected: undefined },
    { name: "명령이 없으면 보이지 않는다", call: { toolName: "Bash", input: {} }, expected: undefined },
    { name: "프로젝트 안 편집은 폴더", call: { toolName: "Edit", input: { file_path: "/p/src/a/b.ts" } }, expected: { rules: ["Edit(src/a/**)"], label: "이 프로젝트에서 `src/a/` 아래 파일 편집" } },
    { name: "Write도 Edit 규칙", call: { toolName: "Write", input: { file_path: "/p/src/c.ts" } }, expected: { rules: ["Edit(src/**)"], label: "이 프로젝트에서 `src/` 아래 파일 편집" } },
    { name: "NotebookEdit은 notebook_path", call: { toolName: "NotebookEdit", input: { notebook_path: "/p/nb/x.ipynb" } }, expected: { rules: ["Edit(nb/**)"], label: "이 프로젝트에서 `nb/` 아래 파일 편집" } },
    { name: "프로젝트 루트의 파일은 그 파일만", call: { toolName: "Edit", input: { file_path: "/p/README.md" } }, expected: { rules: ["Edit(/README.md)"], label: "이 프로젝트에서 이 파일 편집" } },
    { name: "프로젝트 밖 파일은 절대 경로", call: { toolName: "Edit", input: { file_path: "/etc/hosts" } }, expected: { rules: ["Edit(//etc/hosts)"], label: "이 프로젝트에서 이 파일 편집" } },
    { name: "WebFetch는 호스트", call: { toolName: "WebFetch", input: { url: "https://docs.x.com/a?b=1" } }, expected: { rules: ["WebFetch(domain:docs.x.com)"], label: "이 프로젝트에서 `docs.x.com`에서 가져오기" } },
    { name: "WebFetch URL이 잘못되면 보이지 않는다", call: { toolName: "WebFetch", input: { url: "nope" } }, expected: undefined },
    { name: "MCP 도구는 이름", call: { toolName: "mcp__x__y", input: {} }, expected: { rules: ["mcp__x__y"], label: "이 프로젝트에서 이 도구 전부" } },
    { name: "그 밖의 도구는 이름", call: { toolName: "WebSearch", input: { query: "q" } }, expected: { rules: ["WebSearch"], label: "이 프로젝트에서 이 도구 전부" } },
  ];

  it.each(cases)("$name", ({ call, existing, expected }) => {
    expect(buildAlwaysAllow(call, { ...ruleCtx, scope: "project", existingAllow: parsed(existing ?? []) })).toEqual(expected);
  });

  it("전역 저장이면 문구 앞이 '모든 프로젝트에서'", () => {
    expect(buildAlwaysAllow(bash("ls"), { ...ruleCtx, scope: "global", existingAllow: [] })?.label).toBe(
      "모든 프로젝트에서 `ls`로 시작하는 명령",
    );
  });

  it("인자 없는 명령으로 저장한 규칙은 그 명령과만 맞는다", () => {
    const result = buildAlwaysAllow(bash("git"), { ...ruleCtx, scope: "project", existingAllow: [] });
    const rule = parsed(result?.rules ?? [])[0];
    expect(ruleMatches(rule, bash("git"), "allow", ruleCtx)).toBe(true);
    expect(ruleMatches(rule, bash("git status"), "allow", ruleCtx)).toBe(false);
  });

  it("접두어로 저장한 규칙은 원래 호출과 맞는다", () => {
    const result = buildAlwaysAllow(bash("npm test -- x"), { ...ruleCtx, scope: "project", existingAllow: [] });
    const rule = parsed(result?.rules ?? [])[0];
    expect(ruleMatches(rule, bash("npm test -- x"), "allow", ruleCtx)).toBe(true);
  });

  it.each(["a.ts", "src/b.ts", "../a.ts", "/p/c/d.ts", "../../x"])("상대 경로 %s로 저장한 규칙은 같은 호출과 맞는다", (filePath) => {
    const call: ToolCallView = { toolName: "Edit", input: { file_path: filePath } };
    const result = buildAlwaysAllow(call, { ...ruleCtx, scope: "project", existingAllow: [] });
    expect(rulesMatch(parsed(result?.rules ?? []), call, "allow", ruleCtx)).toBe(true);
  });
});
