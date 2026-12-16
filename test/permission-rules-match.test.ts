import { describe, expect, it } from "vitest";
import {
  matchBashPattern,
  splitBashCommand,
  splitBashCommandLoose,
  stripWrappers,
} from "../src/harness/permissionRules/bash.js";
import {
  collectRules,
  ruleMatches,
  rulesMatch,
  type RuleContext,
  type ToolCallView,
} from "../src/harness/permissionRules/match.js";
import { parseRule, type ParsedRule } from "../src/harness/permissionRules/parse.js";
import { matchPathPattern } from "../src/harness/permissionRules/paths.js";

const ctx: RuleContext = { projectRoot: "/p", homeDir: "/h", cwd: "/p" };
type Kind = "allow" | "ask" | "deny";

function rule(text: string): ParsedRule {
  const parsed = parseRule(text);
  if ("invalid" in parsed) throw new Error(`해석 못함: ${text}`);
  return parsed;
}

function bash(command: string): ToolCallView {
  return { toolName: "Bash", input: { command } };
}

describe("parseRule", () => {
  it.each([
    ["Bash", { tool: "Bash", text: "Bash" }],
    ["Bash(npm test *)", { tool: "Bash", specifier: "npm test *", text: "Bash(npm test *)" }],
    ["Bash(echo $(date))", { tool: "Bash", specifier: "echo $(date)", text: "Bash(echo $(date))" }],
    ["Read(//etc/hosts)", { tool: "Read", specifier: "//etc/hosts", text: "Read(//etc/hosts)" }],
    ["WebFetch(domain:x.com)", { tool: "WebFetch", specifier: "domain:x.com", text: "WebFetch(domain:x.com)" }],
    ["mcp__figma", { tool: "mcp__figma", text: "mcp__figma" }],
    ["mcp__figma__*", { tool: "mcp__figma__*", text: "mcp__figma__*" }],
    ["mcp__plugin_a-b_srv__get", { tool: "mcp__plugin_a-b_srv__get", text: "mcp__plugin_a-b_srv__get" }],
    ["Grep", { tool: "Grep", text: "Grep" }],
  ])("%s 해석", (text, expected) => {
    expect(parseRule(text)).toEqual(expected);
  });

  it.each([
    "Bash(",
    "Bash(npm",
    "",
    "1Bash",
    "Ba sh",
    "Bash)(",
    "Read()",
    "WebFetch(x.com)",
    "mcp__figma(x)",
    "Grep(foo)",
    "mcp__",
    "Bash(a) b)",
    "Bash(a(b)",
    "WebFetch(domain:)",
  ])("%j 는 invalid", (text) => {
    expect(parseRule(text)).toEqual({ invalid: text });
  });
});

describe("splitBashCommand", () => {
  it.each<[string, string[] | undefined]>([
    ["ls", ["ls"]],
    ["git add . && git commit -m x", ["git add .", "git commit -m x"]],
    ["a || b; c | d |& e & f\ng", ["a", "b", "c", "d", "e", "f", "g"]],
    ['echo "a && b"', ['echo "a && b"']],
    ["echo 'a ; b'", ["echo 'a ; b'"]],
    ["echo $(a && b) && c", ["echo $(a && b)", "c"]],
    ["echo `a | b`", ["echo `a | b`"]],
    ["cmd 2>&1 | tee x", ["cmd 2>&1", "tee x"]],
    ["cmd &>log", ["cmd &>log"]],
    ["echo a\\;b", ["echo a\\;b"]],
    ["npm test &&", undefined],
    ["&& ls", undefined],
    ["a && && b", undefined],
    ['echo "abc', undefined],
    ["", undefined],
    ["echo $(echo ')') && rm x", ["echo $(echo ')')", "rm x"]],
    ["diff <(ls a) >(cat) && b", ["diff <(ls a) >(cat)", "b"]],
    ["cat <(a && b)", ["cat <(a && b)"]],
    ["(rm x)", undefined],
    ["ls # it's\nrm x", ["ls", "rm x"]],
    ["echo a#b && c", ["echo a#b", "c"]],
    ["echo '#' && c", ["echo '#'", "c"]],
    ["cat <<EOF\nit's\nEOF\nrm x", undefined],
    ["{ rm x; }", undefined],
    ["echo $((1<<2))", undefined],
    ["((x++)) && ls", undefined],
    ['echo "$((1+2))"', ['echo "$((1+2))"']],
  ])("%j", (command, expected) => {
    expect(splitBashCommand(command)).toEqual(expected);
  });
});

describe("splitBashCommandLoose", () => {
  it.each<[string, string[]]>([
    ["ls\nrm -rf x\nls &&", ["ls", "rm -rf x", "ls"]],
    ["(rm x)", ["rm x"]],
    ["{ rm x; }", ["rm x"]],
    ["ls && (cd a && rm x)", ["ls", "cd a", "rm x"]],
    ['rm x && echo "abc', ["rm x", 'echo "abc']],
    ["&&", ["&&"]],
    ["echo $(rm x)", ["echo $(rm x)", "rm x"]],
    ["echo `rm x`", ["echo `rm x`", "rm x"]],
    ["cat <(rm x) >(mv a b)", ["cat <(rm x) >(mv a b)", "rm x", "mv a b"]],
    ['echo "$(a && b)"', ['echo "$(a && b)"', "a", "b"]],
    ["echo $(a $(rm x))", ["echo $(a $(rm x))", "a $(rm x)", "rm x"]],
    ["echo $(rm x", ["echo $(rm x", "rm x"]],
    ["echo '$(rm x)'", ["echo '$(rm x)'"]],
    ["ls # it's\nrm x", ["ls", "rm x"]],
    ["cat <<EOF\nit's\nEOF\nrm x", ["cat <<EOF", "rm x", "it's"]],
    ["cat <<'EOF' && ls\na; b\nEOF\nrm x", ["cat <<'EOF'", "ls", "rm x", "a", "b"]],
    ["cat <<-EOF\n\tit's\n\tEOF\nrm x", ["cat <<-EOF", "rm x", "it's"]],
    ["cat <<EOF\n$(rm x)\nEOF", ["cat <<EOF", "$(rm x)", "rm x"]],
    ["echo $((1<<2))\nrm x", ["echo $((1<<2))", "rm x"]],
    ["((x<<2))\nrm x", ["((x<<2))", "rm x"]],
    ["echo $(( $(rm x) ))", ["echo $(( $(rm x) ))", "rm x"]],
    ["echo $(( `rm x` ))", ["echo $(( `rm x` ))", "rm x"]],
    ["(( $(rm x) ))", ["(( $(rm x) ))", "rm x"]],
    ["echo $(( (1+$(rm x)) * 2 ))\nls", ["echo $(( (1+$(rm x)) * 2 ))", "ls", "rm x"]],
    ["echo $(( $((1<<2)) + 1 ))\nrm x", ["echo $(( $((1<<2)) + 1 ))", "rm x"]],
    ["echo \\ #x; rm y", ["echo \\ #x", "rm y"]],
    ["cat <<< \"it's\" && rm x", ["cat <<< \"it's\"", "rm x"]],
  ])("%j", (command, expected) => {
    expect(splitBashCommandLoose(command)).toEqual(expected);
  });
});

describe("stripWrappers", () => {
  it.each<[string, boolean, string]>([
    ["timeout 5 rm x", false, "rm x"],
    ["timeout -s KILL 5 rm x", false, "rm x"],
    ["time rm x", false, "rm x"],
    ["nice -n 10 rm x", false, "rm x"],
    ["nohup rm x", false, "rm x"],
    ["stdbuf -oL rm x", false, "rm x"],
    ["command rm x", false, "rm x"],
    ["builtin echo x", false, "echo x"],
    ["noglob rm x", false, "rm x"],
    ["xargs rm", false, "rm"],
    ["xargs -0 rm", false, "xargs -0 rm"],
    ["nohup timeout 5 rm x", false, "rm x"],
    ["FOO=1 rm x", false, "rm x"],
    ['FOO="a b" BAR=2 rm x', false, "rm x"],
    ["FOO=1 rm x", true, "FOO=1 rm x"],
    ["LANG=C NODE_ENV=test npm test", true, "npm test"],
    ["npx rm x", false, "npx rm x"],
    ["docker exec c rm x", false, "docker exec c rm x"],
  ])("%j (allow=%s)", (command, forAllow, expected) => {
    expect(stripWrappers(command, forAllow)).toBe(expected);
  });
});

describe("matchBashPattern", () => {
  it.each<[string, string, boolean]>([
    ["npm test *", "npm test", true],
    ["npm test *", "npm test -- foo", true],
    ["npm test *", "npm testx", false],
    ["npm test:*", "npm test", true],
    ["npm test:*", "npm test -- foo", true],
    ["npm test:*", "npm testx", false],
    ["ls *", "lsof", false],
    ["ls *", "ls -la", true],
    ["git * main", "git push origin main", true],
    ["git * main", "git push origin dev", false],
    ["npm test", "npm test", true],
    ["npm test", "npm test -x", false],
    ["*", "anything at all", true],
  ])("%j ~ %j → %s", (pattern, command, expected) => {
    expect(matchBashPattern(pattern, command)).toBe(expected);
  });
});

describe("matchPathPattern", () => {
  it.each<[string, string, Kind, boolean]>([
    ["src/**", "/p/src/a.ts", "allow", true],
    ["src/**", "/p/x/src/a.ts", "allow", false],
    ["./src/**", "/p/src/a.ts", "allow", true],
    ["/src/**", "/p/src/a.ts", "allow", true],
    ["/src/**", "/p/x/src/a.ts", "deny", false],
    ["secrets/**", "/p/a/secrets/k", "deny", true],
    ["secrets/**", "/p/a/secrets/k", "ask", true],
    ["secrets/**", "/p/secrets/k", "deny", true],
    [".env", "/p/a/.env", "allow", true],
    [".env", "/p/.env", "deny", true],
    [".env", "/p/a/.envx", "deny", false],
    ["//etc/hosts", "/etc/hosts", "deny", true],
    ["//etc/hosts", "/p/etc/hosts", "deny", false],
    ["~/x", "/h/x", "deny", true],
    ["~/x", "/p/x", "deny", false],
    ["~/x", "/h/x/y", "deny", true],
    ["*.ts", "/p/a/b.ts", "allow", true],
    ["src/*.ts", "/p/src/a/b.ts", "allow", false],
    ["src/?.ts", "/p/src/a.ts", "allow", true],
    ["src/**/*.ts", "/p/src/a/b/c.ts", "allow", true],
    ["src/**/*.ts", "/p/src/c.ts", "allow", true],
    ["docs/", "/p/docs/a.md", "allow", true],
    ["src/**", "/q/src/a.ts", "deny", false],
  ])("%j ~ %j (%s) → %s", (pattern, absPath, kind, expected) => {
    expect(matchPathPattern(pattern, absPath, { projectRoot: "/p", homeDir: "/h", kind })).toBe(expected);
  });
});

describe("ruleMatches", () => {
  it.each<[string, ToolCallView, Kind, boolean]>([
    ["Bash(npm test *)", bash("npm test"), "allow", true],
    ["Bash(npm test:*)", bash("npm test -- foo"), "allow", true],
    ["Bash(npm test *)", bash("npm testx"), "allow", false],
    ["Bash(ls *)", bash("lsof"), "allow", false],
    ["Bash(echo *)", bash('echo "a && b"'), "allow", true],
    ["Bash(git add *)", bash("git add . && git commit -m x"), "allow", false],
    ["Bash(rm *)", bash("ls && rm x"), "deny", true],
    ["Bash(rm *)", bash("ls && rm x"), "ask", true],
    ["Bash(rm *)", bash("timeout 5 rm x"), "deny", true],
    ["Bash(rm *)", bash("FOO=1 rm x"), "deny", true],
    ["Bash(rm *)", bash("FOO=1 rm x"), "allow", false],
    ["Bash(rm *)", bash("rm x &&"), "deny", true],
    ["Bash(npm test *)", bash("npm test &&"), "allow", false],
    ["Bash(timeout *)", bash("timeout 5 rm x"), "deny", true],
    ["Bash(timeout *)", bash("timeout 5 rm x"), "allow", false],
    ["Bash(echo *)", bash("echo $(rm -rf x)"), "allow", false],
    ["Bash(echo *)", bash("echo '$(not run)'"), "allow", true],
    ["Bash(rm *)", bash("ls\nrm -rf x\nls &&"), "deny", true],
    ["Bash(rm *)", bash("ls\nrm -rf x\nls &&"), "ask", true],
    ["Bash(rm *)", bash('rm x && echo "abc'), "deny", true],
    ["Bash(rm *)", bash("echo $(echo ')') && rm x"), "deny", true],
    ["Bash(echo *)", bash("echo <(rm x)"), "allow", false],
    ["Bash(echo *)", bash("echo >(rm x)"), "allow", false],
    ["Bash(rm *)", bash("(rm x)"), "deny", true],
    ["Bash(rm *)", bash("{ rm x; }"), "deny", true],
    ["Bash(rm *)", bash("ls && (cd a && rm x)"), "ask", true],
    ["Bash(rm *)", bash("(rm x)"), "allow", false],
    ["Bash(rm *)", bash("echo $(rm x)"), "deny", true],
    ["Bash(rm *)", bash("echo `rm x`"), "deny", true],
    ["Bash(rm *)", bash("cat <(rm x)"), "deny", true],
    ["Bash(rm *)", bash("echo $(ls && rm x)"), "ask", true],
    ["Bash(rm *)", bash("echo '$(rm x)'"), "deny", false],
    ["Bash(echo *)", bash("echo `rm x`"), "allow", false],
    ["Bash(rm *)", bash("ls # it's\nrm x"), "deny", true],
    ["Bash(rm *)", bash("cat <<EOF\nit's\nEOF\nrm x"), "deny", true],
    ["Bash(rm *)", bash("cat <<'EOF'\nrm x\nEOF"), "deny", true],
    ["Bash(rm *)", bash("cat <<'EOF' | sh\nrm x\nEOF"), "deny", true],
    ["Bash(rm *)", bash("cat <<EOF\n$(rm x)\nEOF"), "deny", true],
    ["Bash(rm *)", bash("cat <<EOF\nrm x\nEOF"), "ask", true],
    ["Bash(rm *)", bash("echo $((1<<2))\nrm x"), "deny", true],
    ["Bash(echo *)", bash("echo \\ #x; rm y"), "allow", false],
    ["Bash(rm *)", bash("echo \\ #x; rm y"), "deny", true],
    ["Bash(echo *)", bash("echo $((1<<2))"), "allow", false],
    ["Bash(rm *)", bash("echo $(( $(rm x) ))"), "deny", true],
    ["Bash(rm *)", bash("echo $(( `rm x` ))"), "deny", true],
    ["Bash(rm *)", bash("(( $(rm x) ))"), "deny", true],
    ["Bash(rm *)", bash("echo $(( $(rm x) ))"), "ask", true],
    ["Bash(echo *)", bash("echo $(( $(rm x) ))"), "allow", false],
    ["Bash(echo *)", bash("echo $(( `rm x` ))"), "allow", false],
    ["Bash(*)", bash("echo $(( $(rm x) ))"), "allow", false],
    ["Bash(*)", bash("echo $(( `rm x` ))"), "allow", false],
    ["Bash(*)", bash("(( $(rm x) ))"), "allow", false],
    ["Bash(ls *)", bash("ls # it's"), "allow", true],
    ["Bash(cat *)", bash("cat <<EOF\nhi\nEOF"), "allow", false],
    ["Bash(rm *)", bash("{ rm x; }"), "allow", false],
    ["Bash", bash("npm test &&"), "allow", true],
    ["Bash(rm *)", { toolName: "Read", input: { file_path: "/p/rm" } }, "deny", false],
    ["Edit(src/**)", { toolName: "Edit", input: { file_path: "/p/src/a.ts" } }, "allow", true],
    ["Edit(src/**)", { toolName: "Edit", input: { file_path: "/p/x/src/a.ts" } }, "allow", false],
    ["Edit(src/**)", { toolName: "Write", input: { file_path: "src/a.ts" } }, "allow", true],
    ["Edit(src/**)", { toolName: "Read", input: { file_path: "/p/src/a.ts" } }, "allow", false],
    ["Edit(nb/**)", { toolName: "NotebookEdit", input: { notebook_path: "/p/nb/a.ipynb" } }, "allow", true],
    ["Read(secrets/**)", { toolName: "Read", input: { file_path: "/p/a/secrets/k" } }, "deny", true],
    ["Read(.env)", { toolName: "Read", input: { file_path: "/p/a/.env" } }, "deny", true],
    ["Read(//etc/hosts)", { toolName: "Read", input: { file_path: "/etc/hosts" } }, "deny", true],
    ["Read(~/x)", { toolName: "Read", input: { file_path: "/h/x" } }, "deny", true],
    ["Read(.env)", { toolName: "Write", input: { file_path: "/p/.env" } }, "deny", true],
    ["Read(.env)", { toolName: "Write", input: { file_path: "/p/.env" } }, "allow", false],
    ["Read(.env)", { toolName: "Write", input: { file_path: "/p/.env" } }, "ask", false],
    ["Read(secrets/**)", { toolName: "Grep", input: { pattern: "x", path: "/p/secrets/sub" } }, "deny", true],
    ["Read(secrets)", { toolName: "Grep", input: { pattern: "x", path: "/p/secrets" } }, "deny", true],
    ["Read(src/**)", { toolName: "Glob", input: { pattern: "*.ts" } }, "allow", false],
    ["Read", { toolName: "Glob", input: { pattern: "*.ts" } }, "allow", true],
    ["Read(src/**)", { toolName: "Read", input: {} }, "allow", false],
    ["WebFetch(domain:*.x.com)", { toolName: "WebFetch", input: { url: "https://a.b.x.com/p" } }, "allow", true],
    ["WebFetch(domain:*.x.com)", { toolName: "WebFetch", input: { url: "https://x.com/p" } }, "allow", false],
    ["WebFetch(domain:x.com)", { toolName: "WebFetch", input: { url: "https://X.com/p" } }, "allow", true],
    ["WebFetch(domain:x.com)", { toolName: "WebFetch", input: { url: "https://evilx.com/" } }, "allow", false],
    ["WebFetch(domain:*)", { toolName: "WebFetch", input: { url: "https://any.org/" } }, "allow", true],
    ["WebFetch(domain:x.com)", { toolName: "WebFetch", input: { url: "not a url" } }, "allow", false],
    ["mcp__figma", { toolName: "mcp__figma__get", input: {} }, "allow", true],
    ["mcp__figma__*", { toolName: "mcp__figma__get", input: {} }, "allow", true],
    ["mcp__figma__get", { toolName: "mcp__figma__get", input: {} }, "allow", true],
    ["mcp__figma__get", { toolName: "mcp__figma__put", input: {} }, "allow", false],
    ["mcp__figma", { toolName: "mcp__figmax__get", input: {} }, "allow", false],
    ["Grep", { toolName: "Grep", input: {} }, "allow", true],
    ["Grep", { toolName: "Glob", input: {} }, "allow", false],
  ])("%s · %j (%s) → %s", (text, call, kind, expected) => {
    expect(ruleMatches(rule(text), call, kind, ctx)).toBe(expected);
  });
});

describe("rulesMatch", () => {
  it.each<[string[], string, Kind, boolean]>([
    [["Bash(git add *)"], "git add . && git commit -m x", "allow", false],
    [["Bash(git add *)", "Bash(git commit *)"], "git add . && git commit -m x", "allow", true],
    [["Bash(git add *)", "Bash(git commit *)"], "git add . &&", "allow", false],
    [["Bash(rm *)", "Bash(mv *)"], "ls && mv a b", "deny", true],
    [["Bash(rm *)"], "ls && mv a b", "deny", false],
    [[], "ls", "allow", false],
  ])("%j · %j (%s) → %s", (texts, command, kind, expected) => {
    expect(rulesMatch(texts.map(rule), bash(command), kind, ctx)).toBe(expected);
  });

  it("Bash가 아닌 도구는 규칙 하나라도 맞으면 참", () => {
    const rules = ["Edit(a/**)", "Edit(b/**)"].map(rule);
    expect(rulesMatch(rules, { toolName: "Edit", input: { file_path: "/p/b/x" } }, "allow", ctx)).toBe(true);
  });
});

describe("collectRules", () => {
  it("여러 목록을 모으고 해석 못한 규칙은 invalid로", () => {
    const collected = collectRules([
      { allow: ["Bash(npm test *)", "Bash("], ask: [], deny: ["Read(.env)"] },
      { allow: ["mcp__figma"], ask: ["WebFetch"], deny: [] },
    ]);
    expect(collected.allow.map((r) => r.text)).toEqual(["Bash(npm test *)", "mcp__figma"]);
    expect(collected.ask).toEqual([{ tool: "WebFetch", text: "WebFetch" }]);
    expect(collected.deny).toEqual([{ tool: "Read", specifier: ".env", text: "Read(.env)" }]);
    expect(collected.invalid).toEqual(["Bash("]);
  });
});
