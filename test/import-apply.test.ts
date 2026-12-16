import { execFile } from "node:child_process";
import { appendFile, chmod, copyFile, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  applyItem,
  quotePluginVarsInCommand,
  type ApplyChoice,
  type ApplyResult,
  type RulebookMerger,
} from "../src/harness/import/apply.js";
import { importCliSessions } from "../src/harness/import/sessions.js";
import { hookItemNames, pluginItemRecordName, pluginMcpServerName, resolveHarnessConfig } from "../src/harness/config/resolve.js";
import { fingerprintDir, fingerprintJson } from "../src/harness/import/fingerprint.js";
import { scanSources } from "../src/harness/import/status.js";
import type { ImportSource, SourceItem } from "../src/harness/import/types.js";
import { withFileLock } from "../src/harness/fileLock.js";
import { migrateSdkSessions } from "../src/harness/record/migrate.js";
import { createRecordStore, type RecordStore } from "../src/harness/record/store.js";
import { createHarnessStore, type HarnessStore } from "../src/harness/store/store.js";
import type { SourceRecord } from "../src/harness/store/types.js";
import { readUserConfig, writeUserConfig } from "../src/userConfig.js";
import {
  fakeSource,
  hookEntry,
  mcpEntry,
  memorySettings,
  permissionEntry,
  pluginEntry,
  put,
  putEntry,
  rulebookEntry,
  skillEntry,
  unsupportedEntry,
  type FakeSource,
} from "./importFakes.js";

const exec = promisify(execFile);
const runningAsRoot = process.getuid?.() === 0;

let root: string;
let home: string;
let sourceDir: string;
let configDir: string;
let store: HarnessStore;
let settings: ReturnType<typeof memorySettings>;
let mergeCalls: Parameters<RulebookMerger>[0][];
let mergeResult: string | undefined;

beforeEach(async () => {
  // 앱 설정 폴더에 공백을 두어 플러그인 경로 따옴표 처리를 확인한다
  root = await realpath(await mkdtemp(join(tmpdir(), "import apply ")));
  home = join(root, "home");
  sourceDir = join(home, ".fake");
  configDir = join(root, "app config");
  store = createHarnessStore({ configDir, onWarning: () => undefined });
  settings = memorySettings();
  mergeCalls = [];
  mergeResult = "합친 룰북";
});
afterEach(async () => {
  await chmod(join(sourceDir, "plugins"), 0o755).catch(() => undefined);
  await rm(root, { recursive: true, force: true });
});

const merge: RulebookMerger = async (input) => {
  mergeCalls.push(input);
  return mergeResult;
};

function run(source: ImportSource, item: SourceItem | SourceRecord, choice: ApplyChoice = "import"): Promise<ApplyResult> {
  return applyItem({ store, source, item, choice, merge, homeDir: home, appSettings: settings });
}

async function apply(source: ImportSource, item: SourceItem | SourceRecord, choice: ApplyChoice = "import"): Promise<void> {
  const result = await run(source, item, choice);
  if (!result.ok) throw new Error(`적용 실패: ${result.reason}`);
}

function itemOf(source: FakeSource, name: string): SourceItem {
  const entry = source.entries.find((candidate) => candidate.item.name === name);
  if (!entry) throw new Error(`항목 없음: ${name}`);
  return entry.item;
}

async function records(): Promise<SourceRecord[]> {
  return Object.values((await store.readSources()).items);
}

async function recordNamed(name: string): Promise<SourceRecord | undefined> {
  return (await records()).find((record) => record.name === name);
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

describe("스킬", () => {
  it("skills/<이름>/에 폴더째 복사하고 기록을 남긴다", async () => {
    const dir = join(sourceDir, "skills", "writer-dir");
    await put(join(dir, "SKILL.md"), "---\nname: writer\ndescription: 글\n---\n본문");
    await put(join(dir, "ref", "a.md"), "참고");
    const source = fakeSource("fake", sourceDir, [await skillEntry(dir, "writer")]);
    await apply(source, itemOf(source, "writer"));

    const copy = join(store.paths.skillsDir, "writer");
    expect(await readFile(join(copy, "ref", "a.md"), "utf8")).toBe("참고");
    expect(await fingerprintDir(copy)).toBe(await fingerprintDir(dir));
    expect(await recordNamed("writer")).toMatchObject({ kind: "skill", source: "fake", sourcePath: dir });
  });

  it("다시 가져오면 소스에서 지운 파일도 사라진다", async () => {
    const dir = join(sourceDir, "skills", "writer");
    await put(join(dir, "SKILL.md"), "---\nname: writer\ndescription: 글\n---\n본문");
    await put(join(dir, "old.md"), "옛것");
    const source = fakeSource("fake", sourceDir, [await skillEntry(dir, "writer")]);
    await apply(source, itemOf(source, "writer"));
    await rm(join(dir, "old.md"));
    putEntry(source, await skillEntry(dir, "writer"));
    await apply(source, itemOf(source, "writer"));
    expect(await exists(join(store.paths.skillsDir, "writer", "old.md"))).toBe(false);
  });

  it("기록 없이 앱에 다른 내용의 같은 이름 스킬이 있으면 실패하고, 내용이 같으면 기록만 남긴다", async () => {
    const dir = join(sourceDir, "skills", "writer");
    await put(join(dir, "SKILL.md"), "---\nname: writer\ndescription: 글\n---\n본문");
    const source = fakeSource("fake", sourceDir, [await skillEntry(dir, "writer")]);
    const mine = join(store.paths.skillsDir, "writer", "SKILL.md");
    await put(mine, "---\nname: writer\ndescription: 내 것\n---\n본문");

    const failed = await run(source, itemOf(source, "writer"));
    expect(failed.ok).toBe(false);
    expect(await readFile(mine, "utf8")).toContain("내 것");

    await copyFile(join(dir, "SKILL.md"), mine);
    await apply(source, itemOf(source, "writer"));
    expect(await recordNamed("writer")).toBeDefined();
  });

  it("경로가 될 수 있는 이름은 거절한다", async () => {
    const dir = join(sourceDir, "skills", "bad");
    await put(join(dir, "SKILL.md"), "본문");
    const source = fakeSource("fake", sourceDir, [await skillEntry(dir, "../bad")]);
    const result = await run(source, itemOf(source, "../bad"));
    expect(result.ok).toBe(false);
  });
});

describe("MCP", () => {
  it("mcp.json에 이름으로 넣고 다른 서버는 둔다", async () => {
    await store.writeMcp({ mcpServers: { mine: { command: "mine" } } });
    const source = fakeSource("fake", sourceDir, [mcpEntry("srv", { command: "srv", args: ["-v"] })]);
    await apply(source, itemOf(source, "srv"));
    expect((await store.readMcp()).mcpServers).toEqual({ mine: { command: "mine" }, srv: { command: "srv", args: ["-v"] } });

    putEntry(source, mcpEntry("srv", { command: "srv2" }));
    await apply(source, itemOf(source, "srv"), "takeSource");
    expect((await store.readMcp()).mcpServers.srv).toEqual({ command: "srv2" });
  });

  it("다른 소스에서 가져온 같은 이름이 있으면 실패한다", async () => {
    const first = fakeSource("first", sourceDir, [mcpEntry("srv", { command: "a" })]);
    const second = fakeSource("second", join(home, ".second"), [mcpEntry("srv", { command: "b" })]);
    await apply(first, itemOf(first, "srv"));
    const result = await run(second, itemOf(second, "srv"));
    expect(result).toEqual({ ok: false, reason: '같은 이름의 MCP 서버을 이미 "first"에서 가져왔습니다' });
    expect((await store.readMcp()).mcpServers.srv).toEqual({ command: "a" });
  });

  it("같은 이름의 사용자 항목(source app)이 있으면 앱에 이미 있다고 알리고 실패한다", async () => {
    await store.writeSources({
      items: {
        "app:mcp:srv": {
          kind: "mcp", name: "srv", source: "app", sourcePath: "", importedFingerprint: "f", appFingerprint: "f",
        },
      },
    });
    const source = fakeSource("fake", sourceDir, [mcpEntry("srv", { command: "srv" })]);
    const result = await run(source, itemOf(source, "srv"));
    expect(result).toEqual({ ok: false, reason: "같은 이름의 MCP 서버이 앱에 이미 있습니다" });
  });

  it("mcp.json이 깨져 있으면 덮어쓰지 않고 실패한다", async () => {
    await put(store.paths.mcp, "{ 깨짐");
    const source = fakeSource("fake", sourceDir, [mcpEntry("srv", { command: "srv" })]);
    const result = await run(source, itemOf(source, "srv"));
    expect(result.ok).toBe(false);
    expect(await readFile(store.paths.mcp, "utf8")).toBe("{ 깨짐");
  });
});

describe("훅", () => {
  const group = { matcher: "Bash", hooks: [{ type: "command" as const, command: "check.sh", timeout: 5 }] };

  it("그 이벤트에 그룹을 더하고, 다시 가져오면 기록의 이름으로 찾아 바꾼다", async () => {
    await store.writeHooks({ hooks: { PreToolUse: [{ hooks: [{ type: "command", command: "mine.sh" }] }] } });
    const source = fakeSource("fake", sourceDir, [hookEntry("PreToolUse", group)]);
    const name = source.entries[0]?.item.name ?? "";
    await apply(source, itemOf(source, name));
    expect((await store.readHooks()).hooks.PreToolUse).toEqual([{ hooks: [{ type: "command", command: "mine.sh" }] }, { ...group, name }]);

    const changed = { ...group, hooks: [{ type: "command" as const, command: "check.sh", timeout: 9 }] };
    putEntry(source, hookEntry("PreToolUse", changed));
    await apply(source, itemOf(source, name));
    expect((await store.readHooks()).hooks.PreToolUse).toEqual([{ hooks: [{ type: "command", command: "mine.sh" }] }, { ...changed, name }]);
  });

  it("앱 hooks.json 그룹에 기록 이름을 name으로 남기고, 앱에서 고쳐도 그 name으로 찾아 바꾼다", async () => {
    await store.writeHooks({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "same.sh", timeout: 1 }] }] } });
    const source = fakeSource("fake", sourceDir, [hookEntry("PreToolUse", group)]);
    const entry = source.entries[0];
    if (!entry) throw new Error("항목 없음");
    entry.item = { ...entry.item, id: "hook:X#abcdef", name: "PreToolUse/Bash/check.sh#abcdef" };
    await apply(source, entry.item);
    expect((await store.readHooks()).hooks.PreToolUse?.[1]).toEqual({ ...group, name: "PreToolUse/Bash/check.sh#abcdef" });

    // 앱에서 그 그룹의 명령을 고쳐 기본 이름이 바뀌어도 name은 그대로다
    await store.updateHooks((file) => {
      const target = file.hooks.PreToolUse?.[1];
      if (target) target.hooks = [{ type: "command", command: "edited.sh" }];
      return file;
    });
    const changed = { matcher: "Bash", hooks: [{ type: "command" as const, command: "check.sh", timeout: 9 }] };
    entry.payload = { kind: "hook", event: "PreToolUse", group: changed };
    await apply(source, entry.item, "takeSource");
    const groups = (await store.readHooks()).hooks.PreToolUse ?? [];
    expect(groups).toHaveLength(2);
    expect(groups[1]).toEqual({ ...changed, name: "PreToolUse/Bash/check.sh#abcdef" });
  });

  it("앱 쪽 항목 지우기는 그 그룹만 지운다", async () => {
    const source = fakeSource("fake", sourceDir, [hookEntry("PreToolUse", group)]);
    const name = source.entries[0]?.item.name ?? "";
    await apply(source, itemOf(source, name));
    const record = await recordNamed(name);
    if (!record) throw new Error("기록 없음");
    await apply(source, record, "removeApp");
    expect((await store.readHooks()).hooks).toEqual({});
    expect(await recordNamed(name)).toBeUndefined();
  });
});

describe("권한", () => {
  it("allow·ask·deny에 중복 없이 합치고 defaultMode는 앱 설정으로 옮긴다", async () => {
    await store.writePermissions({ allow: ["Bash(ls:*)", "Mine"], ask: [], deny: [], newProjects: "apply" });
    const source = fakeSource("fake", sourceDir, [
      permissionEntry({ allow: ["Bash(ls:*)", "Bash(git status)", "Bash(git status)"], ask: ["Edit"], deny: ["Read(.env)"] }, "bypass"),
    ]);
    await apply(source, itemOf(source, "permissions"));
    expect(await store.readPermissions()).toEqual({
      allow: ["Bash(ls:*)", "Mine", "Bash(git status)"],
      ask: ["Edit"],
      deny: ["Read(.env)"],
      newProjects: "apply",
    });
    expect(settings.mode).toBe("bypass");
  });

  it("소스에서 빠진 규칙은 앱에서도 빼고 앱이 직접 넣은 규칙은 둔다", async () => {
    const source = fakeSource("fake", sourceDir, [permissionEntry({ allow: ["A", "B"], ask: [], deny: [] })]);
    await apply(source, itemOf(source, "permissions"));
    await store.updatePermissions((previous) => ({ ...previous, allow: [...previous.allow, "Mine"] }));
    putEntry(source, permissionEntry({ allow: ["A"], ask: [], deny: ["B"] }));
    await apply(source, itemOf(source, "permissions"));
    const file = await store.readPermissions();
    expect(file.allow).toEqual(["A", "Mine"]);
    expect(file.deny).toEqual(["B"]);
  });

  it("가져오기 전부터 있던 규칙은 소스에서 빠져도 지우지 않는다(소스별 파일에는 새로 더한 규칙만)", async () => {
    await store.writePermissions({ allow: ["A"], ask: [], deny: [], newProjects: "ask" });
    const source = fakeSource("fake", sourceDir, [permissionEntry({ allow: ["A", "B"], ask: [], deny: [] })]);
    await apply(source, itemOf(source, "permissions"));
    putEntry(source, permissionEntry({ allow: [], ask: [], deny: [] }));
    await apply(source, itemOf(source, "permissions"));
    expect((await store.readPermissions()).allow).toEqual(["A"]);
  });

  it("다른 소스의 권한 파일에 있는 규칙은 지우지 않는다", async () => {
    const first = fakeSource("first", sourceDir, [permissionEntry({ allow: ["C"], ask: [], deny: [] })]);
    const second = fakeSource("second", join(home, ".second"), [permissionEntry({ allow: ["C", "D"], ask: [], deny: [] })]);
    await apply(first, itemOf(first, "permissions"));
    await apply(second, itemOf(second, "permissions"));
    putEntry(first, permissionEntry({ allow: [], ask: [], deny: [] }));
    await apply(first, itemOf(first, "permissions"));
    expect((await store.readPermissions()).allow).toEqual(["C", "D"]);

    const record = (await records()).find((candidate) => candidate.source === "second");
    if (!record) throw new Error("기록 없음");
    await apply(second, record, "removeApp");
    expect((await store.readPermissions()).allow).toEqual([]);
  });

  it("removeApp에서도 다른 소스가 주는 규칙은 지우지 않고 그 소스로 넘겨, 그 소스가 빼면 지워진다", async () => {
    const first = fakeSource("first", sourceDir, [permissionEntry({ allow: ["C"], ask: [], deny: [] })]);
    const second = fakeSource("second", join(home, ".second"), [permissionEntry({ allow: ["C"], ask: [], deny: [] })]);
    await apply(first, itemOf(first, "permissions"));
    await apply(second, itemOf(second, "permissions"));
    const record = (await records()).find((candidate) => candidate.source === "first");
    if (!record) throw new Error("기록 없음");
    await apply(first, record, "removeApp");
    expect((await store.readPermissions()).allow).toEqual(["C"]);

    putEntry(second, permissionEntry({ allow: [], ask: [], deny: [] }));
    await apply(second, itemOf(second, "permissions"));
    expect((await store.readPermissions()).allow).toEqual([]);
  });

  it("defaultMode가 없으면 앱 설정을 바꾸지 않는다", async () => {
    settings.mode = "plan";
    const source = fakeSource("fake", sourceDir, [permissionEntry({ allow: ["A"], ask: [], deny: [] })]);
    await apply(source, itemOf(source, "permissions"));
    expect(settings.mode).toBe("plan");
  });
});

describe("플러그인", () => {
  async function pluginSource(version: string, extra?: { hooksCommand?: string }): Promise<FakeSource> {
    const dir = join(sourceDir, "plugins", "kit", version);
    await put(join(dir, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "kit", version }));
    await put(join(dir, "skills", "kit-skill", "SKILL.md"), "---\nname: kit-skill\ndescription: 키트\n---\n본문");
    await put(join(dir, "hooks", "run.sh"), "#!/bin/sh\necho 실행됨\n");
    await chmod(join(dir, "hooks", "run.sh"), 0o755);
    await put(join(dir, "commands", "do.md"), "명령");
    const command = extra?.hooksCommand ?? "${CLAUDE_PLUGIN_ROOT}/hooks/run.sh";
    const hooks = {
      hooks: {
        SessionStart: [{ hooks: [{ type: "command" as const, command }] }],
        PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command" as const, command: 'sh "${CLAUDE_PLUGIN_ROOT}/hooks/run.sh"' }] }],
      },
    };
    await put(join(dir, "hooks", "hooks.json"), JSON.stringify(hooks));
    const mcpServers = {
      db: { command: "${CLAUDE_PLUGIN_ROOT}/bin/db", args: ["--data", "${CLAUDE_PLUGIN_DATA}/db"] },
    };
    await put(join(dir, ".mcp.json"), JSON.stringify({ mcpServers }));
    return fakeSource("fake", sourceDir, [
      pluginEntry({ kind: "plugin", name: "kit", version, dir, hooks, mcpServers, skillDirs: [join(dir, "skills", "kit-skill")] }),
    ]);
  }

  const vendor = (version: string) => join(configDir, "harness", "vendor", `kit@${version}`);

  it("vendor/<이름>@<버전>/에 복사하고 기록 지문은 복사본 폴더 이름이다", async () => {
    const source = await pluginSource("1.0.0");
    await apply(source, itemOf(source, "kit"));
    expect(await readFile(join(vendor("1.0.0"), "commands", "do.md"), "utf8")).toBe("명령");
    expect(await recordNamed("kit")).toMatchObject({ kind: "plugin", importedFingerprint: "kit@1.0.0", appFingerprint: "kit@1.0.0" });
    expect(await exists(join(configDir, "harness", "plugin-data", "kit"))).toBe(true);
  });

  it("훅·MCP의 변수를 복사본 경로로 바꾸고, 따옴표 밖이면 작은따옴표로 감싸 공백 경로에서도 실행된다", async () => {
    const source = await pluginSource("1.0.0");
    await apply(source, itemOf(source, "kit"));
    const root = vendor("1.0.0");
    const hooks = JSON.parse(await readFile(join(root, "hooks", "hooks.json"), "utf8")) as {
      hooks: Record<string, { hooks: { command: string }[] }[]>;
    };
    const start = hooks.hooks.SessionStart?.[0]?.hooks[0]?.command ?? "";
    expect(start).toBe(`'${root}'/hooks/run.sh`);
    expect(hooks.hooks.PreToolUse?.[0]?.hooks[0]?.command).toBe(`sh "${root}/hooks/run.sh"`);
    const { stdout } = await exec("/bin/sh", ["-c", start]);
    expect(stdout.trim()).toBe("실행됨");

    const mcp = JSON.parse(await readFile(join(root, ".mcp.json"), "utf8")) as { mcpServers: Record<string, { command: string; args: string[] }> };
    expect(mcp.mcpServers.db).toEqual({
      command: `${root}/bin/db`,
      args: ["--data", `${join(configDir, "harness", "plugin-data", "kit")}/db`],
    });
  });

  it("하위 항목을 plugin:<플러그인>:<이름>으로 기록하고, 끈 항목은 구성 해석에서 빠진다", async () => {
    const source = await pluginSource("1.0.0");
    await apply(source, itemOf(source, "kit"));
    const names = (await records()).map((record) => record.name).sort();
    expect(names).toContain(pluginItemRecordName("kit", "kit-skill"));
    expect(names).toContain(pluginItemRecordName("kit", "db"));
    const hookName = names.find((name) => name.startsWith("plugin:kit:SessionStart/"));
    expect(hookName).toBeDefined();

    const resolveNow = () =>
      resolveHarnessConfig({ store, cwd: root, homeDir: home, userConfig: {}, onWarning: () => undefined });
    let resolved = await resolveNow();
    expect(resolved.skills.map((skill) => skill.name)).toContain("kit-skill");
    expect(Object.keys(resolved.mcpServers)).toContain(pluginMcpServerName("kit", "db"));
    expect(resolved.hooks.groups.SessionStart).toHaveLength(1);

    await store.updateSources((file) => {
      for (const record of Object.values(file.items)) {
        if (record.name.startsWith("plugin:kit:")) record.disabled = true;
      }
      return file;
    });
    resolved = await resolveNow();
    expect(resolved.skills.map((skill) => skill.name)).not.toContain("kit-skill");
    expect(Object.keys(resolved.mcpServers)).not.toContain(pluginMcpServerName("kit", "db"));
    expect(resolved.hooks.groups.SessionStart ?? []).toHaveLength(0);
  });

  it("플러그인 훅 하위 이름은 변수를 바꾸기 전 명령으로 짓고(겹치면 지문 꼬리), 복사본 그룹에 name으로 남긴다", async () => {
    const dir = join(sourceDir, "plugins", "dup", "1.0.0");
    await put(join(dir, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "dup", version: "1.0.0" }));
    const a = { hooks: [{ type: "command" as const, command: "${CLAUDE_PLUGIN_ROOT}/dup.sh" }] };
    const b = { hooks: [{ type: "command" as const, command: "${CLAUDE_PLUGIN_ROOT}/dup.sh", timeout: 3 }] };
    const hooks = { hooks: { Stop: [a, b] } };
    const source = fakeSource("fake", sourceDir, [pluginEntry({ kind: "plugin", name: "dup", version: "1.0.0", dir, hooks, skillDirs: [] })]);
    await apply(source, itemOf(source, "dup"));
    const names = hookItemNames("Stop", [a, b]);
    expect(names[0]).toContain("${CLAUDE_PLUGIN_ROOT}/dup.sh#");
    const hookNames = (await records()).filter((record) => record.kind === "hook").map((record) => record.name);
    expect(hookNames).toEqual(names.map((name) => pluginItemRecordName("dup", name)));
    const copy = JSON.parse(await readFile(join(configDir, "harness", "vendor", "dup@1.0.0", "hooks", "hooks.json"), "utf8")) as {
      hooks: { Stop: { name?: string }[] };
    };
    expect(copy.hooks.Stop.map((group) => group.name)).toEqual(names);
  });

  it("플러그인 하위 기록의 지문은 변수를 바꾸기 전 모양 기준이다", async () => {
    const source = await pluginSource("1.0.0");
    await apply(source, itemOf(source, "kit"));
    const payload = source.entries[0]?.payload;
    if (payload?.kind !== "plugin" || !payload.hooks || !payload.mcpServers) throw new Error("payload 없음");
    const original = payload.hooks.hooks.SessionStart?.[0];
    const hook = (await records()).find((record) => record.kind === "hook" && record.name.startsWith("plugin:kit:SessionStart/"));
    expect(hook?.importedFingerprint).toBe(fingerprintJson({ event: "SessionStart", group: original }));
    const mcp = await recordNamed(pluginItemRecordName("kit", "db"));
    expect(mcp?.importedFingerprint).toBe(fingerprintJson(payload.mcpServers.db));
  });

  it("새 버전에서도 끈 플러그인 훅은 꺼진 채다", async () => {
    let source = await pluginSource("1.0.0");
    await apply(source, itemOf(source, "kit"));
    await store.updateSources((file) => {
      for (const record of Object.values(file.items)) {
        if (record.kind === "hook" && record.name.startsWith("plugin:kit:SessionStart/")) record.disabled = true;
      }
      return file;
    });
    source = await pluginSource("2.0.0");
    await apply(source, itemOf(source, "kit"));
    const hook = (await records()).find((record) => record.kind === "hook" && record.name.startsWith("plugin:kit:SessionStart/"));
    expect(hook?.disabled).toBe(true);
    const resolved = await resolveHarnessConfig({ store, cwd: root, homeDir: home, userConfig: {}, onWarning: () => undefined });
    expect(resolved.hooks.groups.SessionStart ?? []).toHaveLength(0);
  });

  it("다른 소스에서 가져온 같은 이름의 플러그인이 있으면 실패한다", async () => {
    const source = await pluginSource("1.0.0");
    await apply(source, itemOf(source, "kit"));
    const other = fakeSource("other", join(home, ".other"), source.entries);
    const result = await run(other, itemOf(other, "kit"));
    expect(result.ok).toBe(false);
  });

  it.skipIf(runningAsRoot)("같은 버전을 다시 가져오다 복사에 실패하면 옛 복사본이 그대로 남는다", async () => {
    const source = await pluginSource("1.0.0");
    await apply(source, itemOf(source, "kit"));
    const secret = join(sourceDir, "plugins", "kit", "1.0.0", "secret.txt");
    await put(secret, "비밀");
    await chmod(secret, 0o000);
    expect((await run(source, itemOf(source, "kit"), "takeSource")).ok).toBe(false);
    expect(await readFile(join(vendor("1.0.0"), "commands", "do.md"), "utf8")).toBe("명령");
    expect(await readdir(join(configDir, "harness", "vendor"))).toEqual(["kit@1.0.0"]);
  });

  it("새 버전은 새 폴더에 복사하고 옛 복사본을 지우며, 끈 하위 항목은 그대로 끈다", async () => {
    let source = await pluginSource("1.0.0");
    await apply(source, itemOf(source, "kit"));
    await store.updateSources((file) => {
      for (const record of Object.values(file.items)) {
        if (record.name === pluginItemRecordName("kit", "kit-skill")) record.disabled = true;
      }
      return file;
    });

    source = await pluginSource("2.0.0");
    await apply(source, itemOf(source, "kit"));
    expect(await exists(vendor("2.0.0"))).toBe(true);
    expect(await exists(vendor("1.0.0"))).toBe(false);
    expect(await recordNamed("kit")).toMatchObject({ appFingerprint: "kit@2.0.0" });
    expect((await recordNamed(pluginItemRecordName("kit", "kit-skill")))?.disabled).toBe(true);
    const sub = (await records()).filter((record) => record.name.startsWith("plugin:kit:"));
    // 버전이 바뀌어도 하위 항목 기록이 겹치지 않는다
    expect(new Set(sub.map((record) => record.name)).size).toBe(sub.length);
  });

  it.skipIf(runningAsRoot)("복사에 실패하면 만들던 폴더를 지우고 기록을 남기지 않는다", async () => {
    const source = await pluginSource("1.0.0");
    const secret = join(sourceDir, "plugins", "kit", "1.0.0", "secret.txt");
    await put(secret, "비밀");
    await chmod(secret, 0o000);
    const result = await run(source, itemOf(source, "kit"));
    expect(result.ok).toBe(false);
    const vendorDir = join(configDir, "harness", "vendor");
    expect(await exists(vendorDir) ? await readdir(vendorDir) : []).toEqual([]);
    expect(await records()).toEqual([]);
  });

  it("앱 쪽 항목 지우기는 복사본과 하위 항목 기록을 지운다", async () => {
    const source = await pluginSource("1.0.0");
    await apply(source, itemOf(source, "kit"));
    const record = await recordNamed("kit");
    if (!record) throw new Error("기록 없음");
    await apply(source, record, "removeApp");
    expect(await exists(vendor("1.0.0"))).toBe(false);
    expect(await records()).toEqual([]);
  });
});

describe("플러그인 변수 따옴표", () => {
  const vars = { root: "/a b/kit@1", data: "/a b/data/kit" };

  it("따옴표 밖이면 작은따옴표로 감싸고, 큰따옴표·작은따옴표 안이면 그대로 넣는다", () => {
    expect(quotePluginVarsInCommand("${CLAUDE_PLUGIN_ROOT}/run.sh x", vars)).toBe("'/a b/kit@1'/run.sh x");
    expect(quotePluginVarsInCommand('sh "${CLAUDE_PLUGIN_ROOT}/run.sh"', vars)).toBe('sh "/a b/kit@1/run.sh"');
    expect(quotePluginVarsInCommand("cat '${CLAUDE_PLUGIN_DATA}/x'", vars)).toBe("cat '/a b/data/kit/x'");
  });

  it("경로의 작은따옴표·큰따옴표 안 특수 글자를 이스케이프한다", () => {
    const odd = { root: "/it's/$x", data: "/d" };
    expect(quotePluginVarsInCommand("${CLAUDE_PLUGIN_ROOT}/r", odd)).toBe("'/it'\\''s/$x'/r");
    expect(quotePluginVarsInCommand('"${CLAUDE_PLUGIN_ROOT}"', odd)).toBe('"/it\'s/\\$x"');
  });

  it("이스케이프한 따옴표는 따옴표 상태를 바꾸지 않는다", () => {
    expect(quotePluginVarsInCommand('echo \\" ${CLAUDE_PLUGIN_ROOT}', vars)).toBe("echo \\\" '/a b/kit@1'");
  });
});

describe("룰북", () => {
  it("앱 룰북이 비었으면 모델 없이 그대로 넣고, 참조 파일을 rules/<소스>/에 복사해 경로를 바꾼다", async () => {
    const source = fakeSource("fake", sourceDir, [
      rulebookEntry("# 규칙\n@RTK.md\n@~/notes/extra.md\n`@inline.md`", [
        { relPath: "RTK.md", text: "RTK 규칙\n@sub/deep.md" },
        { relPath: "sub/deep.md", text: "깊은 규칙" },
        { relPath: "~/notes/extra.md", text: "홈 규칙" },
      ]),
    ]);
    await apply(source, itemOf(source, "CLAUDE.md"));

    expect(mergeCalls).toEqual([]);
    const rulebook = await store.readRulebook();
    expect(rulebook).toBe("# 규칙\n@rules/fake/RTK.md\n@rules/fake/home/notes/extra.md\n`@inline.md`");
    const rulesDir = join(configDir, "harness", "rules", "fake");
    expect(await readFile(join(rulesDir, "RTK.md"), "utf8")).toBe("RTK 규칙\n@sub/deep.md");
    expect(await readFile(join(rulesDir, "sub", "deep.md"), "utf8")).toBe("깊은 규칙");
    expect(await readFile(join(rulesDir, "home", "notes", "extra.md"), "utf8")).toBe("홈 규칙");
    expect(await readFile(join(configDir, "harness", "imports", "fake.md"), "utf8")).toBe(
      "# 규칙\n@RTK.md\n@~/notes/extra.md\n`@inline.md`",
    );

    // 구성 해석이 바뀐 경로를 펼친다
    const resolved = await resolveHarnessConfig({ store, cwd: root, homeDir: home, userConfig: {}, onWarning: () => undefined });
    expect(resolved.rulebook.text).toContain("깊은 규칙");
    expect(resolved.rulebook.text).toContain("홈 규칙");
  });

  it("다시 가져올 때 새 목록에 없는 옛 참조 파일은 지운다", async () => {
    const source = fakeSource("fake", sourceDir, [
      rulebookEntry("@A.md\n@sub/B.md", [
        { relPath: "A.md", text: "a" },
        { relPath: "sub/B.md", text: "b" },
      ]),
    ]);
    await apply(source, itemOf(source, "CLAUDE.md"));
    putEntry(source, rulebookEntry("@A.md", [{ relPath: "A.md", text: "a2" }]));
    await apply(source, itemOf(source, "CLAUDE.md"));
    const rulesDir = join(configDir, "harness", "rules", "fake");
    expect(await readFile(join(rulesDir, "A.md"), "utf8")).toBe("a2");
    expect(await exists(join(rulesDir, "sub", "B.md"))).toBe(false);
  });

  it("앱 룰북이 있으면 merge에 지금 룰북·새 원문·지난 원문을 넘기고 그 결과를 쓴다", async () => {
    const source = fakeSource("fake", sourceDir, [rulebookEntry("첫 규칙")]);
    await apply(source, itemOf(source, "CLAUDE.md"));
    putEntry(source, rulebookEntry("첫 규칙\n둘째 규칙"));
    await apply(source, itemOf(source, "CLAUDE.md"));

    expect(mergeCalls).toEqual([{ current: "첫 규칙", incoming: "첫 규칙\n둘째 규칙", previous: "첫 규칙" }]);
    expect(await store.readRulebook()).toBe("합친 룰북");
    expect(await readFile(join(configDir, "harness", "imports", "fake.md"), "utf8")).toBe("첫 규칙\n둘째 규칙");
  });

  it("merge가 아무것도 돌려주지 않으면(취소) 아무것도 바꾸지 않는다", async () => {
    await store.writeRulebook("내 룰북");
    mergeResult = undefined;
    const source = fakeSource("fake", sourceDir, [rulebookEntry("새 규칙")]);
    const result = await run(source, itemOf(source, "CLAUDE.md"));
    expect(result).toEqual({ ok: true, skipped: true });
    expect(await store.readRulebook()).toBe("내 룰북");
    expect(await records()).toEqual([]);
    expect(await exists(join(configDir, "harness", "imports", "fake.md"))).toBe(false);
  });
});

describe("선택지", () => {
  it("건너뛰기는 아무것도 쓰지 않는다", async () => {
    const source = fakeSource("fake", sourceDir, [mcpEntry("srv", { command: "srv" })]);
    expect(await run(source, itemOf(source, "srv"), "skip")).toEqual({ ok: true });
    expect(await records()).toEqual([]);
  });

  it("내 것 유지는 앱을 두고 소스 지문만 받아 appChanged로 남는다", async () => {
    const source = fakeSource("fake", sourceDir, [mcpEntry("srv", { command: "a" })]);
    await apply(source, itemOf(source, "srv"));
    putEntry(source, mcpEntry("srv", { command: "b" }));
    await store.writeMcp({ mcpServers: { srv: { command: "mine" } } });
    await apply(source, itemOf(source, "srv"), "keepMine");
    expect((await store.readMcp()).mcpServers.srv).toEqual({ command: "mine" });
    const scans = await scanSources({ sources: [source], store, appSettings: settings });
    expect(scans[0]?.items[0]?.status).toBe("appChanged");
  });

  it("앱 쪽 항목 지우기: 스킬 폴더와 MCP 서버를 지운다", async () => {
    const dir = join(sourceDir, "skills", "writer");
    await put(join(dir, "SKILL.md"), "---\nname: writer\ndescription: 글\n---\n본문");
    const source = fakeSource("fake", sourceDir, [await skillEntry(dir, "writer"), mcpEntry("srv", { command: "srv" })]);
    for (const entry of source.entries) await apply(source, entry.item);
    for (const record of await records()) await apply(source, record, "removeApp");
    expect(await exists(join(store.paths.skillsDir, "writer"))).toBe(false);
    expect((await store.readMcp()).mcpServers).toEqual({});
    expect(await records()).toEqual([]);
  });

  it("가져올 수 없는 항목과 읽지 못한 항목은 이유와 함께 실패한다", async () => {
    const source = fakeSource("fake", sourceDir, [unsupportedEntry("PreToolUse//http")]);
    const result = await run(source, itemOf(source, "PreToolUse//http"));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain("지원하지 않는 훅 종류");

    const missing: SourceItem = { id: "mcp:none", kind: "mcp", name: "none", fingerprint: "x", importable: true };
    const unreadable = await run(source, missing);
    expect(unreadable.ok).toBe(false);
  });

  it("사라진 항목에 가져오기를 고르면 실패한다", async () => {
    const source = fakeSource("fake", sourceDir, [mcpEntry("srv", { command: "srv" })]);
    await apply(source, itemOf(source, "srv"));
    const record = await recordNamed("srv");
    if (!record) throw new Error("기록 없음");
    expect((await run(source, record, "import")).ok).toBe(false);
  });
});

describe("앱 설정 쓰기", () => {
  it("다른 키를 두고 permissionMode만 바꾼다", async () => {
    await put(join(configDir, "config.json"), JSON.stringify({ holidays: ["2026-12-25"], other: 1 }));
    await writeUserConfig({ permissionMode: "bypass" }, configDir);
    const raw = JSON.parse(await readFile(join(configDir, "config.json"), "utf8")) as Record<string, unknown>;
    expect(raw).toEqual({ holidays: ["2026-12-25"], other: 1, permissionMode: "bypass" });
    expect((await readUserConfig(configDir)).config.permissionMode).toBe("bypass");
  });

  it("파일이 없으면 만들고, 깨져 있으면 덮어쓰지 않고 던진다", async () => {
    await writeUserConfig({ permissionMode: "plan" }, configDir);
    expect((await readUserConfig(configDir)).config.permissionMode).toBe("plan");
    await put(join(configDir, "config.json"), "{ 깨짐");
    await expect(writeUserConfig({ permissionMode: "plan" }, configDir)).rejects.toThrow();
    expect(await readFile(join(configDir, "config.json"), "utf8")).toBe("{ 깨짐");
  });
});

describe("CLI 세션 들여오기", () => {
  const FIXTURES = join(import.meta.dirname, "fixtures", "sdk-sessions");
  const CWD = "/work/app";
  let recordStore: RecordStore;
  let projectsDir: string;
  let warnings: string[];

  beforeEach(() => {
    projectsDir = join(home, ".claude", "projects");
    recordStore = createRecordStore({ configDir, onWarning: () => undefined });
    warnings = [];
  });

  async function placeCli(sessionId: string): Promise<string> {
    const dir = join(projectsDir, "-work-app");
    await mkdir(dir, { recursive: true });
    const target = join(dir, `${sessionId}.jsonl`);
    await copyFile(join(FIXTURES, "cli.jsonl"), target);
    return target;
  }

  function importNow(items: { sessionId: string; file: string }[]) {
    return importCliSessions({ items, records: recordStore, configDir, onWarning: (m) => warnings.push(m) });
  }

  it("고른 CLI 세션을 하네스 기록으로 들여오고, 다시 고르면 새 줄만 이어 붙인다", async () => {
    const file = await placeCli("cli-1");
    expect(await importNow([{ sessionId: "cli-1", file }])).toEqual({ migrated: 1, skipped: 0, failed: 0 });
    const first = await recordStore.open("cli-1", CWD);
    expect(first?.header.runner).toEqual({ id: "claude-sdk", state: { sdkSessionId: "cli-1" } });
    const count = first?.entries.length ?? 0;

    expect(await importNow([{ sessionId: "cli-1", file }])).toEqual({ migrated: 0, skipped: 1, failed: 0 });

    await appendFile(
      file,
      `${JSON.stringify({
        type: "assistant",
        uuid: "c-new",
        parentUuid: null,
        cwd: CWD,
        entrypoint: "cli",
        isSidechain: false,
        sessionId: "fixture",
        timestamp: "2026-12-03T00:01:00.000Z",
        message: { role: "assistant", content: [{ type: "text", text: "새 줄" }] },
      })}\n`,
    );
    expect(await importNow([{ sessionId: "cli-1", file }])).toEqual({ migrated: 1, skipped: 0, failed: 0 });
    const second = await recordStore.open("cli-1", CWD);
    expect(second?.entries.length).toBe(count + 1);
    expect(warnings).toEqual([]);
  });

  it("시작 때 옮기기는 들여온 CLI 세션을 건드리지 않는다", async () => {
    const file = await placeCli("cli-1");
    await importNow([{ sessionId: "cli-1", file }]);
    const before = await recordStore.open("cli-1", CWD);
    await appendFile(file, `${JSON.stringify({ type: "assistant", uuid: "c-x", cwd: CWD, entrypoint: "cli", message: { role: "assistant", content: [{ type: "text", text: "x" }] } })}\n`);
    const result = await migrateSdkSessions({
      claudeProjectsDir: projectsDir,
      configDir,
      records: recordStore,
      findPersona: async () => undefined,
      onWarning: () => undefined,
      lockWaitMs: 50,
    });
    expect(result).toEqual({ migrated: 0, skipped: 0, failed: 0 });
    expect((await recordStore.open("cli-1", CWD))?.entries.length).toBe(before?.entries.length);
  });

  it("이미 sdk-ts로 옮긴 세션을 고르면 건너뜀으로 센다", async () => {
    const dir = join(projectsDir, "-work-app");
    await mkdir(dir, { recursive: true });
    const file = join(dir, "sdk-1.jsonl");
    await copyFile(join(FIXTURES, "basic.jsonl"), file);
    await migrateSdkSessions({
      claudeProjectsDir: projectsDir,
      configDir,
      records: recordStore,
      findPersona: async () => undefined,
      onWarning: () => undefined,
      lockWaitMs: 50,
    });
    expect(await importNow([{ sessionId: "sdk-1", file }])).toEqual({ migrated: 0, skipped: 1, failed: 0 });
  });

  it("잠금을 얻지 못하면 결과에 locked를 담는다", async () => {
    const file = await placeCli("cli-1");
    const result = await withFileLock(join(configDir, "sessions", ".migrate"), () =>
      importCliSessions({ items: [{ sessionId: "cli-1", file }], records: recordStore, configDir, onWarning: () => undefined, lockWaitMs: 50 }),
    "테스트");
    expect(result).toEqual({ migrated: 0, skipped: 0, failed: 0, locked: true });
  });

  it("CLI 세션이 아니면 실패로 센다", async () => {
    const dir = join(projectsDir, "-work-app");
    await mkdir(dir, { recursive: true });
    const file = join(dir, "sdk-1.jsonl");
    await copyFile(join(FIXTURES, "basic.jsonl"), file);
    const result = await importNow([{ sessionId: "sdk-1", file }]);
    expect(result).toEqual({ migrated: 0, skipped: 0, failed: 1 });
    expect(warnings.length).toBe(1);
  });
});
