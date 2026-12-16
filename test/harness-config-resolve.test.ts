import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hookGroupNames, hookItemName, hookItemNames, pluginItemRecordName, resolveHarnessConfig } from "../src/harness/config/resolve.js";
import { fingerprintJson } from "../src/harness/import/fingerprint.js";
import { createHarnessStore, type HarnessStore } from "../src/harness/store/store.js";
import type { SourceRecord } from "../src/harness/store/types.js";

/** root는 chmod 000 파일도 읽으므로 권한 오류 테스트를 건너뛴다 */
const runningAsRoot = process.getuid?.() === 0;

let base: string;
let home: string;
let configDir: string;
let project: string;
let cwd: string;
let store: HarnessStore;
let warnings: string[];

async function put(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, typeof value === "string" ? value : JSON.stringify(value));
}

function command(text: string) {
  return { type: "command" as const, command: text };
}

function pluginRecord(name: string, version: string, disabled?: boolean): SourceRecord {
  const record: SourceRecord = {
    kind: "plugin",
    name,
    source: "claude-code",
    sourcePath: `/src/${name}`,
    importedFingerprint: `${name}@${version}`,
    appFingerprint: `${name}@${version}`,
  };
  if (disabled !== undefined) record.disabled = disabled;
  return record;
}

/** 끈 기록. 사용자가 직접 쓴 항목은 `source: "app"`, 가져온 항목은 소스 id */
function itemRecord(kind: SourceRecord["kind"], name: string, source = "claude-code"): SourceRecord {
  return {
    kind,
    name,
    source,
    sourcePath: "/src",
    importedFingerprint: "f",
    appFingerprint: "f",
    disabled: true,
  };
}

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "harness config resolve ")));
  home = join(base, "home");
  configDir = join(base, "config");
  project = join(base, "project");
  cwd = join(project, "app");
  warnings = [];
  await mkdir(join(project, ".git"), { recursive: true });
  await mkdir(cwd, { recursive: true });
  await mkdir(home, { recursive: true });
  store = createHarnessStore({ configDir, onWarning: (message) => warnings.push(message) });
  const paths = store.paths;

  // 앱 저장소
  await put(paths.rulebook, "전역 룰북");
  await put(join(paths.skillsDir, "shared", "SKILL.md"), "---\nname: shared\ndescription: 앱\n---\n");
  await put(join(paths.skillsDir, "app-only", "SKILL.md"), "---\nname: app-only\n---\n");
  await store.writeMcp({ mcpServers: { shared: { command: "app-mcp" }, "app-off": { command: "off" } } });
  await store.writeHooks({
    hooks: {
      Stop: [{ hooks: [command("app-stop")] }],
      PreToolUse: [{ matcher: "Bash", hooks: [command("app-pre-off")] }],
    },
  });
  await store.writePermissions({ allow: ["Bash(git *)"], ask: [], deny: [], newProjects: "ask" });

  // 플러그인 복사본 두 개: plugin.json에 MCP, hooks/hooks.json에 훅 / .mcp.json에 MCP, plugin.json에 훅
  const first = join(paths.vendorDir, "my.plugin@1.0.0");
  await put(join(first, ".claude-plugin", "plugin.json"), { name: "my.plugin", mcpServers: { srv: { command: "p1" } } });
  await put(join(first, "hooks", "hooks.json"), { hooks: { Stop: [{ hooks: [command("p1-stop")] }] } });
  await put(join(first, "skills", "plugin-skill", "SKILL.md"), "---\nname: plugin-skill\n---\n");
  const second = join(paths.vendorDir, "other@2.0");
  await put(join(second, ".mcp.json"), { mcpServers: { "a b": { command: "p2" }, shared: { command: "p2-shared" } } });
  await put(join(second, ".claude-plugin", "plugin.json"), {
    name: "other",
    hooks: { SessionStart: [{ matcher: "startup", hooks: [command("p2-start")] }] },
  });
  const off = join(paths.vendorDir, "off@1");
  await put(join(off, ".mcp.json"), { mcpServers: { x: { command: "off" } } });
  await store.writeSources({
    items: {
      "claude-code:plugin:my.plugin": pluginRecord("my.plugin", "1.0.0"),
      "claude-code:plugin:other": pluginRecord("other", "2.0"),
      "claude-code:plugin:off": pluginRecord("off", "1", true),
      "claude-code:mcp:app-off": itemRecord("mcp", "app-off"),
      "claude-code:skill:app-only": itemRecord("skill", "app-only"),
      "app:hook:x": itemRecord("hook", hookItemName("PreToolUse", { matcher: "Bash", hooks: [command("app-pre-off")] }), "app"),
    },
  });

  // 프로젝트
  await put(join(project, "AGENTS.md"), "프로젝트 룰북");
  await put(join(project, "app", "CLAUDE.md"), "cwd 룰북");
  await put(join(project, ".agents", "skills", "shared", "SKILL.md"), "---\nname: shared\ndescription: 프로젝트\n---\n");
  await put(join(project, ".claude", "skills", "proj", "SKILL.md"), "---\nname: proj\n---\n");
  await put(join(project, ".mcp.json"), { mcpServers: { proj: { type: "http", url: "https://x" }, shared: { command: "p" } } });
  await put(join(project, ".claude", "settings.json"), {
    hooks: { Stop: [{ hooks: [command("proj-stop")] }] },
    permissions: { allow: ["Read"], deny: ["Bash(rm *)"] },
  });
  await put(join(project, ".claude", "settings.local.json"), {
    hooks: { Stop: [{ hooks: [command("local-stop")] }] },
    permissions: { ask: ["WebFetch"] },
  });
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

function resolve(userConfig: { rulebookNames?: string[] } = {}) {
  return resolveHarnessConfig({ store, cwd, homeDir: home, userConfig, onWarning: (message) => warnings.push(message) });
}

async function setProject(trusted: boolean | null, applyGlobal: boolean | null): Promise<void> {
  await store.writeProject(project, { trusted, applyGlobal, permissions: { allow: ["Edit"], ask: [], deny: [] } });
}

describe("resolveHarnessConfig", () => {
  it("신뢰한 프로젝트: 출처 순서대로 합치고 이름이 겹치면 앞 출처가 이긴다", async () => {
    await setProject(true, true);
    const config = await resolve();

    expect(config.projectRoot).toBe(project);
    expect(config.trusted).toBe(true);
    expect(config.applyGlobal).toBe(true);
    expect(config.scope).toBe("global");
    expect(config.rulebook.text).toBe("전역 룰북\n\n프로젝트 룰북\n\ncwd 룰북");

    expect(config.skills.map((skill) => [skill.name, skill.origin])).toEqual([
      ["shared", "app"],
      ["plugin-skill", "plugin:my.plugin"],
      ["proj", "project"],
    ]);

    expect(config.mcpServers).toEqual({
      shared: { command: "app-mcp" },
      plugin_my_plugin_srv: { command: "p1" },
      plugin_other_a_b: { command: "p2" },
      plugin_other_shared: { command: "p2-shared" },
      proj: { type: "http", url: "https://x" },
    });

    const stop = config.hooks.groups.Stop ?? [];
    expect(stop.map((group) => [group.hooks[0]?.command, group.origin])).toEqual([
      ["app-stop", "app"],
      ["p1-stop", "plugin"],
      ["proj-stop", "project"],
      ["local-stop", "project"],
    ]);
    expect(stop[1]?.pluginRoot).toBe(join(store.paths.vendorDir, "my.plugin@1.0.0"));
    expect(stop[1]?.pluginData).toBe(join(store.paths.pluginDataDir, "my.plugin"));
    expect(config.hooks.groups.SessionStart?.[0]?.hooks[0]?.command).toBe("p2-start");
    expect(config.hooks.env(stop[1]!)).toMatchObject({
      CLAUDE_PROJECT_DIR: project,
      CLAUDE_PLUGIN_ROOT: join(store.paths.vendorDir, "my.plugin@1.0.0"),
    });

    expect(config.rules.lists).toEqual([
      { allow: ["Bash(git *)"], ask: [], deny: [] },
      { allow: ["Edit"], ask: [], deny: [] },
      { allow: ["Read"], ask: [], deny: ["Bash(rm *)"] },
      { allow: [], ask: ["WebFetch"], deny: [] },
    ]);
    // 저장소 규칙은 출처별 목록으로도 따로 있다(settings.json → settings.local.json)
    expect(config.rules.repository).toEqual([
      { allow: ["Read"], ask: [], deny: ["Bash(rm *)"] },
      { allow: [], ask: ["WebFetch"], deny: [] },
    ]);
    expect(config.rules.collected.allow.map((rule) => rule.tool)).toEqual(["Bash", "Edit", "Read"]);
    expect(config.rules.collected.deny).toHaveLength(1);
    expect(config.rules.collected.ask).toHaveLength(1);

    expect(warnings).toEqual([
      `스킬 "shared"가 겹쳐 project 쪽(${join(project, ".agents", "skills", "shared")})은 쓰지 않습니다`,
      'MCP 서버 "shared"가 겹쳐 project 쪽은 쓰지 않습니다',
    ]);
  });

  it("신뢰하지 않으면(null 포함) 프로젝트 MCP·훅·스킬·규칙을 빼지만 룰북은 넣는다", async () => {
    const config = await resolve();
    expect(config.trusted).toBe(false);
    expect(config.applyGlobal).toBe(true);
    expect(config.rulebook.text).toBe("전역 룰북\n\n프로젝트 룰북\n\ncwd 룰북");
    expect(config.skills.map((skill) => skill.origin)).not.toContain("project");
    expect(Object.keys(config.mcpServers)).not.toContain("proj");
    expect((config.hooks.groups.Stop ?? []).map((group) => group.origin)).toEqual(["app", "plugin"]);
    expect(config.rules.lists).toEqual([
      { allow: ["Bash(git *)"], ask: [], deny: [] },
      { allow: [], ask: [], deny: [] },
    ]);
    expect(config.rules.repository).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it("applyGlobal이 거짓이면 전역 규칙을 빼고 scope는 project다", async () => {
    await setProject(false, false);
    const config = await resolve();
    expect(config.applyGlobal).toBe(false);
    expect(config.scope).toBe("project");
    expect(config.rules.lists).toEqual([{ allow: ["Edit"], ask: [], deny: [] }]);
  });

  it("disabled 항목(플러그인·MCP·스킬·훅)은 넣지 않는다", async () => {
    const config = await resolve();
    expect(Object.keys(config.mcpServers)).not.toContain("app-off");
    expect(Object.keys(config.mcpServers)).not.toContain("plugin_off_x");
    expect(config.skills.map((skill) => skill.name)).not.toContain("app-only");
    expect(config.hooks.groups.PreToolUse ?? []).toEqual([]);
  });

  it("disabled는 (출처, 이름) 쌍으로 맞춘다: 앱 기록은 같은 이름의 플러그인 항목을 끄지 않는다", async () => {
    const stopGroup = { hooks: [command("p1-stop")] };
    await store.writeSources({
      items: {
        "claude-code:plugin:my.plugin": pluginRecord("my.plugin", "1.0.0"),
        "claude-code:plugin:other": pluginRecord("other", "2.0"),
        "a:skill": itemRecord("skill", "plugin-skill"),
        "app:hook": itemRecord("hook", hookItemName("Stop", stopGroup), "app"),
        "a:mcp": itemRecord("mcp", "srv"),
      },
    });
    const kept = await resolve();
    expect(kept.skills.map((skill) => skill.name)).toContain("plugin-skill");
    expect((kept.hooks.groups.Stop ?? []).map((group) => group.hooks[0]?.command)).toContain("p1-stop");
    expect(Object.keys(kept.mcpServers)).toContain("plugin_my_plugin_srv");

    await store.writeSources({
      items: {
        "claude-code:plugin:my.plugin": pluginRecord("my.plugin", "1.0.0"),
        "claude-code:plugin:other": pluginRecord("other", "2.0"),
        "p:skill": itemRecord("skill", pluginItemRecordName("my.plugin", "plugin-skill")),
        "p:hook": itemRecord("hook", pluginItemRecordName("my.plugin", hookItemName("Stop", stopGroup))),
        "p:mcp": itemRecord("mcp", pluginItemRecordName("my.plugin", "srv")),
        "p:mcp2": itemRecord("mcp", pluginItemRecordName("other", "shared")),
      },
    });
    const off = await resolve();
    expect(off.skills.map((skill) => skill.name)).not.toContain("plugin-skill");
    expect((off.hooks.groups.Stop ?? []).map((group) => group.hooks[0]?.command)).toEqual(["app-stop"]);
    expect(Object.keys(off.mcpServers)).not.toContain("plugin_my_plugin_srv");
    expect(Object.keys(off.mcpServers)).not.toContain("plugin_other_shared");
    // 플러그인 기록은 이름이 같은 앱 항목을 끄지 않는다
    expect(off.mcpServers.shared).toEqual({ command: "app-mcp" });
  });

  it.skipIf(runningAsRoot)("읽을 수 없는 룰북·SKILL.md가 있어도 실패하지 않고 그 파일만 경고한다", async () => {
    await chmod(join(project, "AGENTS.md"), 0o000);
    await chmod(join(store.paths.skillsDir, "shared", "SKILL.md"), 0o000);
    const config = await resolve();
    expect(config.rulebook.text).toBe("전역 룰북\n\ncwd 룰북");
    expect(config.skills.map((skill) => skill.name)).not.toContain("shared");
    expect(warnings.filter((message) => message.includes("을 읽지 못해 건너뜁니다"))).toHaveLength(2);
  });

  it("rulebookNames를 따른다", async () => {
    const config = await resolve({ rulebookNames: ["AGENTS.md"] });
    expect(config.rulebook.text).toBe("전역 룰북\n\n프로젝트 룰북");
  });

  it("plugin.json의 hooks·mcpServers가 파일 경로면 플러그인 폴더 기준으로 읽는다", async () => {
    const root = join(store.paths.vendorDir, "paths@1");
    await put(join(root, ".claude-plugin", "plugin.json"), { hooks: "./extra/hooks.json", mcpServers: "./extra/mcp.json" });
    await put(join(root, "extra", "hooks.json"), { hooks: { Stop: [{ hooks: [command("path-stop")] }] } });
    await put(join(root, "extra", "mcp.json"), { mcpServers: { s: { command: "path-mcp" } } });
    await store.writeSources({ items: { "claude-code:plugin:paths": pluginRecord("paths", "1") } });
    const config = await resolve();
    expect((config.hooks.groups.Stop ?? []).map((group) => group.hooks[0]?.command)).toEqual(["app-stop", "path-stop"]);
    expect(config.mcpServers.plugin_paths_s).toEqual({ command: "path-mcp" });
  });

  it("지문이 vendor/ 밖을 가리키는 플러그인 기록은 넣지 않는다", async () => {
    const record = { ...pluginRecord("evil", "1"), appFingerprint: "../../project" };
    await store.writeSources({ items: { "claude-code:plugin:evil": record } });
    await resolve();
    expect(warnings).toEqual(['플러그인 "evil"의 기록이 복사본 폴더를 가리키지 않아 넣지 않습니다: ../../project']);
  });

  it("기록은 있는데 복사본 폴더가 없는 플러그인은 경고하고 넘어간다", async () => {
    await store.writeSources({ items: { "claude-code:plugin:gone": pluginRecord("gone", "9") } });
    const config = await resolve();
    expect(Object.keys(config.mcpServers)).toEqual(["shared", "app-off"]);
    expect(warnings).toEqual([`플러그인 "gone"의 복사본(${join(store.paths.vendorDir, "gone@9")})이 없어 넣지 않습니다`]);
  });
});

describe("훅 그룹 이름 (R68)", () => {
  const hash = (group: unknown) => fingerprintJson(group).slice(0, 6);

  it("hookItemNames는 기본 이름이 겹치는 그룹을 모두 `#<내용 지문 앞 6자>`로 짓고, 겹치지 않으면 기본 이름이다", () => {
    const a = { matcher: "Bash", hooks: [command("check.sh")] };
    const b = { matcher: "Edit", hooks: [command("check.sh")] };
    const c = { matcher: "Bash", hooks: [command("check.sh"), command("other")] };
    expect(hookItemNames("PreToolUse", [a, b, c])).toEqual([
      `PreToolUse/Bash/check.sh#${hash(a)}`,
      "PreToolUse/Edit/check.sh",
      `PreToolUse/Bash/check.sh#${hash(c)}`,
    ]);
    // 위치와 무관하다
    expect(hookItemNames("PreToolUse", [c, b, a])).toEqual([
      `PreToolUse/Bash/check.sh#${hash(c)}`,
      "PreToolUse/Edit/check.sh",
      `PreToolUse/Bash/check.sh#${hash(a)}`,
    ]);
  });

  it("내용까지 같은 그룹은 나중 것에 #2를 더 붙여 이름이 겹치지 않는다", () => {
    const a = { hooks: [command("x")] };
    expect(hookItemNames("Stop", [a, a])).toEqual([`Stop//x#${hash(a)}`, `Stop//x#${hash(a)}#2`]);
  });

  it("hookGroupNames: name 없는 그룹은 그들끼리만 짓고, 같은 이벤트의 name과 겹쳐도 피하지 않는다 (R72, R75)", () => {
    const mine = { matcher: "Bash", hooks: [command("guard.sh")] };
    const imported = { matcher: "Bash", hooks: [command("guard.sh")], name: "PreToolUse/Bash/guard.sh" };
    expect(hookGroupNames("PreToolUse", [mine, imported])).toEqual(["PreToolUse/Bash/guard.sh", "PreToolUse/Bash/guard.sh"]);
    expect(hookGroupNames("PreToolUse", [mine])).toEqual(["PreToolUse/Bash/guard.sh"]);
  });

  it("앱 훅 끄기는 name 그룹은 가져오기 소스 기록만, name 없는 그룹은 source app 기록만 본다 (R75)", async () => {
    const mine = { matcher: "Bash", hooks: [{ ...command("guard.sh"), timeout: 99 }] };
    const imported = { matcher: "Bash", hooks: [command("guard.sh")], name: "PreToolUse/Bash/guard.sh" };
    await store.writeHooks({ hooks: { PreToolUse: [mine, imported] } });
    const timeouts = async () =>
      ((await resolve()).hooks.groups.PreToolUse ?? []).map((group) => group.hooks[0]?.timeout ?? "imported");

    await store.writeSources({ items: { "app:hook": itemRecord("hook", "PreToolUse/Bash/guard.sh", "app") } });
    expect(await timeouts()).toEqual(["imported"]);

    await store.writeSources({ items: { "claude-code:hook": itemRecord("hook", "PreToolUse/Bash/guard.sh") } });
    expect(await timeouts()).toEqual([99]);
  });

  it("그룹에 name이 있으면 그 이름으로 끄기를 맞춘다", async () => {
    await store.writeHooks({
      hooks: {
        PreToolUse: [
          { matcher: "Bash", hooks: [command("same.sh")], name: "가져온/이름" },
          { matcher: "Bash", hooks: [{ ...command("same.sh"), timeout: 3 }] },
        ],
      },
    });
    await store.writeSources({ items: { "a:hook": itemRecord("hook", "가져온/이름") } });
    const config = await resolve();
    expect((config.hooks.groups.PreToolUse ?? []).map((group) => group.hooks[0])).toEqual([{ ...command("same.sh"), timeout: 3 }]);
  });

  it("name이 없는 앱 훅: 기본 이름이 겹치면 지문 꼬리 이름으로 그 그룹만 끈다", async () => {
    const second = { matcher: "Bash", hooks: [{ ...command("same.sh"), timeout: 3 }] };
    await store.writeHooks({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [command("same.sh")] }, second] } });
    await store.writeSources({ items: { "a:hook": itemRecord("hook", `PreToolUse/Bash/same.sh#${hash(second)}`, "app") } });
    const config = await resolve();
    expect((config.hooks.groups.PreToolUse ?? []).map((group) => group.hooks[0])).toEqual([command("same.sh")]);
  });

  it("플러그인 훅: 복사본 그룹의 name으로 끈다", async () => {
    const root = join(configDir, "harness", "vendor", "dup@1.0.0");
    await put(join(root, "hooks", "hooks.json"), {
      hooks: { Stop: [{ hooks: [command("dup.sh")], name: "Stop//dup.sh#aaaaaa" }, { hooks: [{ ...command("dup.sh"), timeout: 7 }], name: "Stop//dup.sh#bbbbbb" }] },
    });
    await store.writeSources({
      items: {
        "claude-code:plugin:dup": pluginRecord("dup", "1.0.0"),
        "p:hook": itemRecord("hook", pluginItemRecordName("dup", "Stop//dup.sh#bbbbbb")),
      },
    });
    const config = await resolve();
    const dupGroups = (config.hooks.groups.Stop ?? []).filter((group) => group.hooks[0]?.command === "dup.sh");
    expect(dupGroups.map((group) => group.hooks[0]?.timeout)).toEqual([undefined]);
  });
});
