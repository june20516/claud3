import { chmod, mkdir, mkdtemp, realpath, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fingerprintDir, fingerprintJson, fingerprintText } from "../src/harness/import/fingerprint.js";
import { createClaudeCodeSource } from "../src/harness/import/sources/claudeCode.js";
import { allSources } from "../src/harness/import/sources/index.js";
import type { SourceItem } from "../src/harness/import/types.js";

/** root는 chmod 000 파일도 읽으므로 권한 오류 테스트를 건너뛴다 */
const runningAsRoot = process.getuid?.() === 0;

let home: string;
let claudeDir: string;

beforeEach(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), "import claude code ")));
  claudeDir = join(home, ".claude");
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

async function put(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
}

async function putJson(path: string, value: unknown): Promise<void> {
  await put(path, JSON.stringify(value, null, 2));
}

function byId(items: SourceItem[], id: string): SourceItem {
  const item = items.find((candidate) => candidate.id === id);
  if (!item) throw new Error(`항목 없음: ${id} (${items.map((candidate) => candidate.id).join(", ")})`);
  return item;
}

function summary(items: SourceItem[]): { kind: string; name: string; importable: boolean }[] {
  return items.map(({ kind, name, importable }) => ({ kind, name, importable }));
}

describe("지문", () => {
  it("글은 sha256이고 내용이 바뀌면 바뀐다", () => {
    expect(fingerprintText("a")).toMatch(/^[0-9a-f]{64}$/);
    expect(fingerprintText("a")).toBe(fingerprintText("a"));
    expect(fingerprintText("a")).not.toBe(fingerprintText("b"));
  });

  it("JSON은 키 순서와 상관없이 같다", () => {
    expect(fingerprintJson({ a: 1, b: { c: [1, 2], d: "x" } })).toBe(fingerprintJson({ b: { d: "x", c: [1, 2] }, a: 1 }));
    expect(fingerprintJson({ a: [1, 2] })).not.toBe(fingerprintJson({ a: [2, 1] }));
  });

  it("폴더는 상대 경로와 내용으로 정하고, 파일 이름이나 내용이 바뀌면 바뀐다", async () => {
    const dir = join(home, "skill");
    await put(join(dir, "SKILL.md"), "본문");
    await put(join(dir, "ref", "a.md"), "참고");
    const first = await fingerprintDir(dir);
    expect(await fingerprintDir(dir)).toBe(first);
    await put(join(dir, "ref", "a.md"), "참고 2");
    const second = await fingerprintDir(dir);
    expect(second).not.toBe(first);
    await rm(join(dir, "ref", "a.md"));
    await put(join(dir, "ref", "b.md"), "참고 2");
    expect(await fingerprintDir(dir)).not.toBe(second);
  });
});

describe("Claude Code 감지", () => {
  it("~/.claude가 있으면 설치됨, 없으면 아님", async () => {
    const source = createClaudeCodeSource({ homeDir: home });
    expect(source.id).toBe("claude-code");
    expect(source.label).toBe("Claude Code");
    expect(await source.detect()).toEqual({ installed: false });
    expect(await source.listItems()).toEqual([]);
    await mkdir(claudeDir);
    expect(await source.detect()).toEqual({ installed: true, configDir: claudeDir });
  });

  it("allSources에 Claude Code가 들어 있다", () => {
    const sources = allSources({ homeDir: home, env: {} });
    expect(sources.map((source) => source.id)).toContain("claude-code");
  });
});

describe("Claude Code 항목", () => {
  beforeEach(async () => {
    await put(join(claudeDir, "CLAUDE.md"), "# 규칙\n@RTK.md\n@~/notes/extra.md\n`@not-ref.md`\n@missing.md\n");
    await put(join(claudeDir, "RTK.md"), "RTK 규칙");
    await put(join(home, "notes", "extra.md"), "더 있는 규칙");
    await put(join(claudeDir, "skills", "alpha", "SKILL.md"), "---\nname: alpha\ndescription: 첫\n---\n본문");
    await put(join(claudeDir, "skills", "no-skill", "README.md"), "SKILL.md 없음");
    await putJson(join(home, ".claude.json"), {
      mcpServers: {
        ctx: { type: "stdio", command: "npx", args: ["ctx"], env: { A: "1" } },
        web: { type: "http", url: "https://example.com/mcp" },
        broken: { type: "stdio" },
      },
      projects: { "/x": { mcpServers: { local: { command: "local" } } } },
    });
    await putJson(join(claudeDir, "settings.json"), {
      hooks: {
        PreToolUse: [
          { matcher: "Bash", hooks: [{ type: "command", command: "echo pre", timeout: 5, statusMessage: "확인" }] },
          { matcher: "Edit", hooks: [{ type: "prompt", prompt: "검사해" }] },
        ],
        Stop: [{ hooks: [{ type: "command", command: "say done", shell: "powershell" }] }],
      },
      permissions: {
        allow: ["Bash(npm test *)", "Read(/notes/**)"],
        ask: ["Edit(//etc/hosts)"],
        deny: ["Read(~/secret)", "Edit(/plans/**)"],
        defaultMode: "bypassPermissions",
        additionalDirectories: ["/tmp"],
      },
    });
  });

  it("종류·이름·importable 목록", async () => {
    const items = await createClaudeCodeSource({ homeDir: home }).listItems();
    expect(summary(items)).toEqual([
      { kind: "rulebook", name: "CLAUDE.md", importable: true },
      { kind: "skill", name: "alpha", importable: true },
      { kind: "mcp", name: "broken", importable: false },
      { kind: "mcp", name: "ctx", importable: true },
      { kind: "mcp", name: "web", importable: true },
      { kind: "hook", name: "PreToolUse/Bash/echo pre", importable: true },
      { kind: "hook", name: "PreToolUse/Edit/검사해", importable: false },
      { kind: "hook", name: "Stop//say done", importable: false },
      { kind: "permission", name: "permissions", importable: true },
    ]);
    expect(byId(items, "hook:PreToolUse/Edit/검사해").reason).toBe("지원하지 않는 훅 종류");
    expect(byId(items, "hook:Stop//say done").reason).toBe("지원하지 않는 훅 종류");
    expect(items.every((item) => /^[0-9a-f]{64}$/.test(item.fingerprint))).toBe(true);
  });

  it("룰북은 원문과 @ 참조 파일을 읽는다(코드 안·없는 파일은 뺀다)", async () => {
    const source = createClaudeCodeSource({ homeDir: home });
    expect(await source.readItem("rulebook")).toEqual({
      kind: "rulebook",
      text: "# 규칙\n@RTK.md\n@~/notes/extra.md\n`@not-ref.md`\n@missing.md\n",
      files: [
        { relPath: "RTK.md", text: "RTK 규칙" },
        { relPath: "~/notes/extra.md", text: "더 있는 규칙" },
      ],
    });
  });

  it("참조 파일만 바뀌어도 룰북 지문이 바뀐다", async () => {
    const source = createClaudeCodeSource({ homeDir: home });
    const before = byId(await source.listItems(), "rulebook").fingerprint;
    await put(join(claudeDir, "RTK.md"), "RTK 규칙 바뀜");
    expect(byId(await source.listItems(), "rulebook").fingerprint).not.toBe(before);
  });

  it("두 단계 참조(A → B → C)의 C도 files에 들어간다", async () => {
    await put(join(claudeDir, "CLAUDE.md"), "@a.md\n");
    await put(join(claudeDir, "a.md"), "A\n@sub/b.md\n");
    await put(join(claudeDir, "sub", "b.md"), "B\n@c.md\n```\n@code.md\n```\n");
    await put(join(claudeDir, "sub", "c.md"), "C");
    await put(join(claudeDir, "sub", "code.md"), "코드 안");
    const payload = await createClaudeCodeSource({ homeDir: home }).readItem("rulebook");
    expect(payload).toEqual({
      kind: "rulebook",
      text: "@a.md\n",
      files: [
        { relPath: "a.md", text: "A\n@sub/b.md\n" },
        { relPath: "sub/b.md", text: "B\n@c.md\n```\n@code.md\n```\n" },
        { relPath: "sub/c.md", text: "C" },
      ],
    });
  });

  it("순환 참조(A → B → A)에서도 끝난다", async () => {
    await put(join(claudeDir, "CLAUDE.md"), "@a.md\n");
    await put(join(claudeDir, "a.md"), "A\n@b.md\n");
    await put(join(claudeDir, "b.md"), "B\n@a.md\n@CLAUDE.md\n");
    const source = createClaudeCodeSource({ homeDir: home });
    const payload = await source.readItem("rulebook");
    expect(payload).toMatchObject({ files: [{ relPath: "a.md" }, { relPath: "b.md" }] });
    expect(byId(await source.listItems(), "rulebook").importable).toBe(true);
  });

  it("스킬·MCP·훅 payload", async () => {
    const source = createClaudeCodeSource({ homeDir: home });
    await source.listItems();
    expect(await source.readItem("skill:alpha")).toEqual({
      kind: "skill",
      name: "alpha",
      dir: join(claudeDir, "skills", "alpha"),
    });
    expect(await source.readItem("mcp:ctx")).toEqual({
      kind: "mcp",
      name: "ctx",
      server: { type: "stdio", command: "npx", args: ["ctx"], env: { A: "1" } },
    });
    expect(await source.readItem("hook:PreToolUse/Bash/echo pre")).toEqual({
      kind: "hook",
      event: "PreToolUse",
      group: { matcher: "Bash", hooks: [{ type: "command", command: "echo pre", timeout: 5 }] },
    });
    await expect(source.readItem("hook:PreToolUse/Edit/검사해")).rejects.toThrow("지원하지 않는 훅 종류");
    await expect(source.readItem("mcp:없음")).rejects.toThrow();
  });

  it("권한은 /경로를 ~/.claude/경로로 바꾸고 defaultMode bypassPermissions는 bypass로", async () => {
    const payload = await createClaudeCodeSource({ homeDir: home }).readItem("permission");
    expect(payload).toEqual({
      kind: "permission",
      lists: {
        allow: ["Bash(npm test *)", "Read(~/.claude/notes/**)"],
        ask: ["Edit(//etc/hosts)"],
        deny: ["Read(~/secret)", "Edit(~/.claude/plans/**)"],
      },
      defaultMode: "bypass",
    });
  });

  it("지원하지 않는 defaultMode는 넣지 않는다", async () => {
    await putJson(join(claudeDir, "settings.json"), { permissions: { allow: ["Read"], defaultMode: "dontAsk" } });
    const payload = await createClaudeCodeSource({ homeDir: home }).readItem("permission");
    expect(payload).toEqual({ kind: "permission", lists: { allow: ["Read"], ask: [], deny: [] } });
  });

  it("내용이 바뀌면 지문이 바뀐다", async () => {
    const source = createClaudeCodeSource({ homeDir: home });
    const before = await source.listItems();
    await put(join(claudeDir, "CLAUDE.md"), "다른 규칙");
    await put(join(claudeDir, "skills", "alpha", "SKILL.md"), "---\nname: alpha\n---\n바뀐 본문");
    await putJson(join(home, ".claude.json"), {
      mcpServers: { ctx: { command: "npx", args: ["ctx", "--new"] }, web: { type: "http", url: "https://example.com/mcp" } },
    });
    await putJson(join(claudeDir, "settings.json"), {
      hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "echo pre", timeout: 9 }] }] },
      permissions: { allow: ["Bash(npm test *)"] },
    });
    const after = await source.listItems();
    for (const id of ["rulebook", "skill:alpha", "mcp:ctx", "hook:PreToolUse/Bash/echo pre", "permission"]) {
      expect(byId(after, id).fingerprint, id).not.toBe(byId(before, id).fingerprint);
    }
    expect(byId(after, "mcp:web").fingerprint).toBe(byId(before, "mcp:web").fingerprint);
  });

  it("이름이 같은 훅 그룹은 id·name 모두 겹치지 않는다", async () => {
    await putJson(join(claudeDir, "settings.json"), {
      hooks: {
        Stop: [
          { hooks: [{ type: "command", command: "echo a" }] },
          { hooks: [{ type: "command", command: "echo a", timeout: 3 }] },
        ],
      },
    });
    const items = (await createClaudeCodeSource({ homeDir: home }).listItems()).filter((item) => item.kind === "hook");
    // 기본 이름이 겹치면 모두 원문 그룹 지문 앞 6자를 꼬리로 붙인다(R68)
    const first = fingerprintJson({ hooks: [{ type: "command", command: "echo a" }] }).slice(0, 6);
    const second = fingerprintJson({ hooks: [{ type: "command", command: "echo a", timeout: 3 }] }).slice(0, 6);
    expect(items.map((item) => item.name)).toEqual([`Stop//echo a#${first}`, `Stop//echo a#${second}`]);
    expect(items.map((item) => item.id)).toEqual([`hook:Stop//echo a#${first}`, `hook:Stop//echo a#${second}`]);
  });

  it("소스 파일을 쓰지 않는다(읽은 뒤에도 수정 시각이 같다)", async () => {
    const pluginDir = join(claudeDir, "plugins", "cache", "market", "tools", "1.0.0");
    await putJson(join(pluginDir, ".claude-plugin", "plugin.json"), { name: "tools", version: "1.0.0" });
    await putJson(join(pluginDir, "hooks", "hooks.json"), { hooks: { Stop: [{ hooks: [{ type: "command", command: "x" }] }] } });
    await putJson(join(pluginDir, ".mcp.json"), { mcpServers: { s: { command: "s" } } });
    await put(join(pluginDir, "skills", "find", "SKILL.md"), "찾기");
    await putJson(join(claudeDir, "plugins", "installed_plugins.json"), {
      version: 2,
      plugins: { "tools@market": [{ scope: "user", installPath: pluginDir, version: "1.0.0" }] },
    });
    await putJson(join(claudeDir, "settings.json"), {
      hooks: { Stop: [{ hooks: [{ type: "command", command: "echo" }] }] },
      permissions: { allow: ["Read"] },
      enabledPlugins: { "tools@market": true },
    });
    const sessionFile = join(claudeDir, "projects", "-w", "s1.jsonl");
    await put(sessionFile, `${JSON.stringify({ type: "user", entrypoint: "cli" })}\n`);
    const files = [
      join(claudeDir, "CLAUDE.md"),
      join(claudeDir, "RTK.md"),
      join(claudeDir, "skills", "alpha", "SKILL.md"),
      join(claudeDir, "settings.json"),
      join(home, ".claude.json"),
      join(claudeDir, "plugins", "installed_plugins.json"),
      join(pluginDir, ".claude-plugin", "plugin.json"),
      join(pluginDir, "hooks", "hooks.json"),
      join(pluginDir, ".mcp.json"),
      join(pluginDir, "skills", "find", "SKILL.md"),
      sessionFile,
    ];
    const old = new Date("2026-01-01T00:00:00Z");
    for (const file of files) await utimes(file, old, old);
    const source = createClaudeCodeSource({ homeDir: home });
    const items = [...(await source.listItems()), ...(await source.listSessions("/w"))];
    expect(items.map((item) => item.kind)).toEqual(expect.arrayContaining(["plugin", "session"]));
    for (const item of items.filter((candidate) => candidate.importable)) await source.readItem(item.id);
    for (const file of files) expect((await stat(file)).mtimeMs, file).toBe(old.getTime());
  });
});

describe("Claude Code 읽기 오류", () => {
  beforeEach(async () => {
    await put(join(claudeDir, "CLAUDE.md"), "규칙");
  });

  it("깨진 settings.json이면 listItems가 이유와 함께 reject된다", async () => {
    await put(join(claudeDir, "settings.json"), "{ 깨짐");
    await expect(createClaudeCodeSource({ homeDir: home }).listItems()).rejects.toThrow("settings.json");
  });

  it("깨진 ~/.claude.json이면 listItems가 reject된다. 객체가 아닌 JSON도 같다", async () => {
    await put(join(home, ".claude.json"), "{ 깨짐");
    await expect(createClaudeCodeSource({ homeDir: home }).listItems()).rejects.toThrow(".claude.json");
    await put(join(home, ".claude.json"), "[1]");
    await expect(createClaudeCodeSource({ homeDir: home }).listItems()).rejects.toThrow(".claude.json");
  });

  it.skipIf(runningAsRoot)("읽을 수 없는 settings.json(chmod 000)이면 reject된다", async () => {
    const path = join(claudeDir, "settings.json");
    await putJson(path, {});
    await chmod(path, 0o000);
    try {
      await expect(createClaudeCodeSource({ homeDir: home }).listItems()).rejects.toThrow("settings.json");
    } finally {
      await chmod(path, 0o644);
    }
  });

  it.skipIf(runningAsRoot)("읽을 수 없는 루트 CLAUDE.md(chmod 000)이면 reject된다", async () => {
    const path = join(claudeDir, "CLAUDE.md");
    await chmod(path, 0o000);
    try {
      await expect(createClaudeCodeSource({ homeDir: home }).listItems()).rejects.toThrow("CLAUDE.md");
    } finally {
      await chmod(path, 0o644);
    }
  });

  it.skipIf(runningAsRoot)("읽을 수 없는 @ 참조 파일(chmod 000)은 경고하고 건너뛴다", async () => {
    await put(join(claudeDir, "CLAUDE.md"), "@locked.md\n@ok.md\n");
    await put(join(claudeDir, "ok.md"), "됨");
    const locked = join(claudeDir, "locked.md");
    await put(locked, "잠김");
    await chmod(locked, 0o000);
    try {
      const warnings: string[] = [];
      const source = createClaudeCodeSource({ homeDir: home, onWarning: (message) => warnings.push(message) });
      expect(byId(await source.listItems(), "rulebook").importable).toBe(true);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain("locked.md");
      expect(await source.readItem("rulebook")).toMatchObject({ files: [{ relPath: "ok.md", text: "됨" }] });
    } finally {
      await chmod(locked, 0o644);
    }
  });

  it("두 파일이 없으면 빈 값으로 본다", async () => {
    const items = await createClaudeCodeSource({ homeDir: home }).listItems();
    expect(items.map((item) => item.id)).toEqual(["rulebook"]);
  });

  it("readItem은 그 종류만 읽는다(깨진 ~/.claude.json이 권한 읽기를 막지 않는다)", async () => {
    await putJson(join(claudeDir, "settings.json"), { permissions: { allow: ["Read"] } });
    await put(join(home, ".claude.json"), "{ 깨짐");
    const source = createClaudeCodeSource({ homeDir: home });
    expect(await source.readItem("permission")).toEqual({ kind: "permission", lists: { allow: ["Read"], ask: [], deny: [] } });
    await expect(source.readItem("mcp:ctx")).rejects.toThrow(".claude.json");
  });

  it("권한 목록이 글 배열이 아니면 onWarning으로 알리고 그 목록은 비운다", async () => {
    await putJson(join(claudeDir, "settings.json"), { permissions: { allow: "Read", deny: ["Edit"] } });
    const warnings: string[] = [];
    const source = createClaudeCodeSource({ homeDir: home, onWarning: (message) => warnings.push(message) });
    await source.listItems();
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("allow");
    expect(await source.readItem("permission")).toEqual({ kind: "permission", lists: { allow: [], ask: [], deny: ["Edit"] } });
  });

  it("모르는 훅 이벤트는 같은 이름 규칙으로 짓고 importable false", async () => {
    await putJson(join(claudeDir, "settings.json"), {
      hooks: { FutureEvent: [{ matcher: "x", hooks: [{ type: "command", command: "run" }] }] },
    });
    const items = await createClaudeCodeSource({ homeDir: home }).listItems();
    expect(byId(items, "hook:FutureEvent/x/run")).toMatchObject({
      name: "FutureEvent/x/run",
      importable: false,
      reason: "지원하지 않는 훅 이벤트",
    });
  });
});

describe("Claude Code 플러그인", () => {
  async function makePlugin(root: string, version: string): Promise<void> {
    await putJson(join(root, ".claude-plugin", "plugin.json"), { name: "tools", version });
    await putJson(join(root, "hooks", "hooks.json"), {
      hooks: {
        SessionStart: [{ hooks: [{ type: "command", command: "${CLAUDE_PLUGIN_ROOT}/start.sh" }] }],
        PreToolUse: [{ matcher: "Bash", hooks: [{ type: "prompt", prompt: "검사" }] }],
      },
    });
    await putJson(join(root, ".mcp.json"), { mcpServers: { search: { command: "${CLAUDE_PLUGIN_ROOT}/search" } } });
    await put(join(root, "skills", "find", "SKILL.md"), "---\nname: find\n---\n찾기");
    await put(join(root, "skills", "empty", "README.md"), "없음");
  }

  it("installed_plugins.json의 installPath·version을 쓰고, 꺼진 플러그인은 뺀다", async () => {
    const installPath = join(claudeDir, "plugins", "cache", "market", "tools", "1.2.0");
    await makePlugin(installPath, "1.2.0");
    await makePlugin(join(claudeDir, "plugins", "cache", "market", "off", "0.1.0"), "0.1.0");
    await putJson(join(claudeDir, "plugins", "installed_plugins.json"), {
      version: 2,
      plugins: {
        "tools@market": [{ scope: "user", installPath, version: "1.2.0" }],
        "off@market": [{ scope: "user", installPath: join(claudeDir, "plugins", "cache", "market", "off", "0.1.0"), version: "0.1.0" }],
      },
    });
    await putJson(join(claudeDir, "settings.json"), { enabledPlugins: { "tools@market": true, "off@market": false } });

    const source = createClaudeCodeSource({ homeDir: home });
    const items = (await source.listItems()).filter((item) => item.kind === "plugin");
    expect(summary(items)).toEqual([{ kind: "plugin", name: "tools", importable: true }]);
    expect(items[0]?.fingerprint).toBe("tools@1.2.0");
    expect(await source.readItem(items[0]?.id ?? "")).toEqual({
      kind: "plugin",
      name: "tools",
      version: "1.2.0",
      dir: installPath,
      hooks: { hooks: { SessionStart: [{ hooks: [{ type: "command", command: "${CLAUDE_PLUGIN_ROOT}/start.sh" }] }] } },
      mcpServers: { search: { command: "${CLAUDE_PLUGIN_ROOT}/search" } },
      skillDirs: [join(installPath, "skills", "find")],
    });
  });

  it("installed_plugins.json이 없으면 cache에서 가장 최근 버전 폴더를 쓴다", async () => {
    const oldDir = join(claudeDir, "plugins", "cache", "market", "tools", "1.0.0");
    const newDir = join(claudeDir, "plugins", "cache", "market", "tools", "1.1.0");
    await makePlugin(oldDir, "1.0.0");
    await makePlugin(newDir, "1.1.0");
    await utimes(oldDir, new Date("2026-01-01"), new Date("2026-01-01"));
    await utimes(newDir, new Date("2026-02-01"), new Date("2026-02-01"));
    await putJson(join(claudeDir, "settings.json"), { enabledPlugins: { "tools@market": true } });

    const source = createClaudeCodeSource({ homeDir: home });
    const items = (await source.listItems()).filter((item) => item.kind === "plugin");
    expect(items.map((item) => item.fingerprint)).toEqual(["tools@1.1.0"]);
    const payload = await source.readItem(items[0]?.id ?? "");
    expect(payload).toMatchObject({ kind: "plugin", name: "tools", version: "1.1.0", dir: newDir });
  });

  it("installed_plugins.json v1(객체) 형식도 읽는다", async () => {
    const installPath = join(claudeDir, "plugins", "cache", "market", "tools", "2.0.0");
    await makePlugin(installPath, "2.0.0");
    await putJson(join(claudeDir, "plugins", "installed_plugins.json"), {
      version: 1,
      plugins: { "tools@market": { installPath, version: "2.0.0" } },
    });
    await putJson(join(claudeDir, "settings.json"), { enabledPlugins: { "tools@market": true } });
    const items = (await createClaudeCodeSource({ homeDir: home }).listItems()).filter((item) => item.kind === "plugin");
    expect(items.map((item) => [item.fingerprint, item.importable])).toEqual([["tools@2.0.0", true]]);
  });

  it("v2에서 user 범위 설치가 없으면 importable false", async () => {
    const installPath = join(home, "proj", ".claude", "plugins", "tools");
    await makePlugin(installPath, "1.0.0");
    await makePlugin(join(claudeDir, "plugins", "cache", "market", "tools", "1.0.0"), "1.0.0");
    await putJson(join(claudeDir, "plugins", "installed_plugins.json"), {
      version: 2,
      plugins: { "tools@market": [{ scope: "project", projectPath: join(home, "proj"), installPath, version: "1.0.0" }] },
    });
    await putJson(join(claudeDir, "settings.json"), { enabledPlugins: { "tools@market": true } });
    const items = (await createClaudeCodeSource({ homeDir: home }).listItems()).filter((item) => item.kind === "plugin");
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ name: "tools", importable: false, reason: "프로젝트 범위로만 설치된 플러그인" });
  });

  it("마켓만 다르고 이름이 같은 켜진 플러그인은 처음 것만 가져온다", async () => {
    await makePlugin(join(claudeDir, "plugins", "cache", "a", "tools", "1.0.0"), "1.0.0");
    await makePlugin(join(claudeDir, "plugins", "cache", "b", "tools", "2.0.0"), "2.0.0");
    await putJson(join(claudeDir, "settings.json"), { enabledPlugins: { "tools@a": true, "tools@b": true } });
    const items = (await createClaudeCodeSource({ homeDir: home }).listItems()).filter((item) => item.kind === "plugin");
    expect(items.map((item) => [item.id, item.importable, item.reason])).toEqual([
      ["plugin:tools@a", true, undefined],
      ["plugin:tools@b", false, "같은 이름의 플러그인이 이미 있습니다"],
    ]);
  });

  it("켜졌지만 설치 폴더를 찾지 못하면 importable false", async () => {
    await putJson(join(claudeDir, "settings.json"), { enabledPlugins: { "ghost@market": true } });
    const items = (await createClaudeCodeSource({ homeDir: home }).listItems()).filter((item) => item.kind === "plugin");
    expect(summary(items)).toEqual([{ kind: "plugin", name: "ghost", importable: false }]);
    expect(items[0]?.reason).toBe("설치 폴더를 찾지 못함");
  });
});

describe("Claude Code 세션", () => {
  const cwd = "/Users/me/work/app";
  const projectDir = () => join(claudeDir, "projects", "-Users-me-work-app");

  function lines(...values: unknown[]): string {
    return values.map((value) => JSON.stringify(value)).join("\n") + "\n";
  }

  it("entrypoint가 cli인 세션만 나오고 sdk-ts는 안 나온다", async () => {
    await put(
      join(projectDir(), "cli-1.jsonl"),
      lines({ type: "summary" }, { type: "user", entrypoint: "cli", sessionId: "cli-1", cwd }),
    );
    await put(join(projectDir(), "sdk-1.jsonl"), lines({ type: "user", entrypoint: "sdk-ts", sessionId: "sdk-1" }));
    await put(join(projectDir(), "none.jsonl"), lines({ type: "user" }));
    await put(join(projectDir(), "sub", "cli-2.jsonl"), lines({ type: "user", entrypoint: "cli" }));

    const source = createClaudeCodeSource({ homeDir: home });
    const sessions = await source.listSessions(cwd);
    expect(summary(sessions)).toEqual([{ kind: "session", name: "cli-1", importable: true }]);
    expect(await source.readItem(sessions[0]?.id ?? "")).toEqual({
      kind: "session",
      sessionId: "cli-1",
      file: join(projectDir(), "cli-1.jsonl"),
    });
    expect((await source.listItems()).some((item) => item.kind === "session")).toBe(false);
  });

  it("프로젝트 폴더가 없으면 빈 목록", async () => {
    await mkdir(claudeDir);
    expect(await createClaudeCodeSource({ homeDir: home }).listSessions(cwd)).toEqual([]);
  });
});
