import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hookItemNames, resolveHarnessConfig } from "../src/harness/config/resolve.js";
import { applyItem, type ApplyChoice, type RulebookMerger } from "../src/harness/import/apply.js";
import { createClaudeCodeSource } from "../src/harness/import/sources/claudeCode.js";
import { pendingCount, scanSources, type SourceScan } from "../src/harness/import/status.js";
import type { ImportSource, SourceItem } from "../src/harness/import/types.js";
import { createHarnessStore, type HarnessStore } from "../src/harness/store/store.js";
import type { SourceRecord } from "../src/harness/store/types.js";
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

let root: string;
let home: string;
let sourceDir: string;
let store: HarnessStore;
let settings: ReturnType<typeof memorySettings>;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "import status ")));
  home = join(root, "home");
  sourceDir = join(home, ".fake");
  store = createHarnessStore({ configDir: join(root, "config"), onWarning: () => undefined });
  settings = memorySettings();
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const mergeAppend: RulebookMerger = async ({ current, incoming }) => `${current}\n\n${incoming}`;

async function apply(source: ImportSource, item: SourceItem | SourceRecord, choice: ApplyChoice = "import"): Promise<void> {
  const result = await applyItem({ store, source, item, choice, merge: mergeAppend, homeDir: home, appSettings: settings });
  if (!result.ok) throw new Error(`적용 실패: ${result.reason}`);
}

async function scan(...sources: ImportSource[]): Promise<SourceScan[]> {
  return scanSources({ sources, store, appSettings: settings });
}

function statusOf(scans: SourceScan[], name: string): { status: string; ignored: boolean } {
  for (const sourceScan of scans) {
    const found = sourceScan.items.find((entry) => entry.item.name === name);
    if (found) return { status: found.status, ignored: found.ignored };
  }
  throw new Error(`항목 없음: ${name}`);
}

function itemOf(source: FakeSource, name: string): SourceItem {
  const entry = source.entries.find((candidate) => candidate.item.name === name);
  if (!entry) throw new Error(`항목 없음: ${name}`);
  return entry.item;
}

async function pluginFixture(version: string): Promise<ReturnType<typeof pluginEntry>> {
  const dir = join(sourceDir, "plugins", "kit", version);
  await put(join(dir, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "kit", version }));
  await put(join(dir, "skills", "kit-skill", "SKILL.md"), "---\nname: kit-skill\ndescription: 키트\n---\n본문");
  return pluginEntry({ kind: "plugin", name: "kit", version, dir, skillDirs: [join(dir, "skills", "kit-skill")] });
}

describe("상태 표", () => {
  it("기록이 없으면 new이고 할 일로 센다", async () => {
    const source = fakeSource("fake", sourceDir, [mcpEntry("srv", { command: "srv" })]);
    const scans = await scan(source);
    expect(statusOf(scans, "srv")).toEqual({ status: "new", ignored: false });
    expect(pendingCount(scans)).toBe(1);
  });

  it("가져온 직후에는 모든 종류가 same이다", async () => {
    const skillDir = join(sourceDir, "skills", "writer");
    await put(join(skillDir, "SKILL.md"), "---\nname: writer\ndescription: 글\n---\n본문");
    await put(join(skillDir, "ref", "a.md"), "참고");
    const source = fakeSource("fake", sourceDir, [
      rulebookEntry("규칙 하나"),
      await skillEntry(skillDir, "writer"),
      mcpEntry("srv", { command: "srv", args: ["-v"] }),
      hookEntry("PreToolUse", { matcher: "Bash", hooks: [{ type: "command", command: "check.sh", timeout: 5 }] }),
      permissionEntry({ allow: ["Bash(ls:*)"], ask: [], deny: ["Read(.env)"] }, "acceptEdits"),
      await pluginFixture("1.0.0"),
    ]);
    for (const entry of source.entries) await apply(source, entry.item);

    const scans = await scan(source);
    for (const entry of source.entries) {
      expect(statusOf(scans, entry.item.name), entry.item.name).toEqual({ status: "same", ignored: false });
    }
    expect(scans[0]?.gone).toEqual([]);
    expect(pendingCount(scans)).toBe(0);
  });

  it("소스만 바뀌면 sourceChanged, 앱만 바뀌면 appChanged, 둘 다면 bothChanged", async () => {
    const source = fakeSource("fake", sourceDir, [
      mcpEntry("a", { command: "a" }),
      mcpEntry("b", { command: "b" }),
      mcpEntry("c", { command: "c" }),
    ]);
    for (const entry of source.entries) await apply(source, entry.item);

    putEntry(source, mcpEntry("a", { command: "a2" }));
    putEntry(source, mcpEntry("c", { command: "c2" }));
    const mcp = await store.readMcp();
    await store.writeMcp({ mcpServers: { ...mcp.mcpServers, b: { command: "b-app" }, c: { command: "c-app" } } });

    const scans = await scan(source);
    expect(statusOf(scans, "a").status).toBe("sourceChanged");
    expect(statusOf(scans, "b").status).toBe("appChanged");
    expect(statusOf(scans, "c").status).toBe("bothChanged");
    // appChanged는 가져오기 대상이 아니다
    expect(pendingCount(scans)).toBe(2);
  });

  it("앱에서 항목을 지웠으면 appChanged다", async () => {
    const source = fakeSource("fake", sourceDir, [mcpEntry("a", { command: "a" })]);
    await apply(source, itemOf(source, "a"));
    await store.writeMcp({ mcpServers: {} });
    expect(statusOf(await scan(source), "a").status).toBe("appChanged");
  });

  it("스킬 폴더를 앱에서 고치면 appChanged다", async () => {
    const skillDir = join(sourceDir, "skills", "writer");
    await put(join(skillDir, "SKILL.md"), "---\nname: writer\ndescription: 글\n---\n본문");
    const source = fakeSource("fake", sourceDir, [await skillEntry(skillDir, "writer")]);
    await apply(source, itemOf(source, "writer"));
    await writeFile(join(store.paths.skillsDir, "writer", "SKILL.md"), "---\nname: writer\ndescription: 고침\n---\n본문");
    expect(statusOf(await scan(source), "writer").status).toBe("appChanged");
  });

  it("훅: 소스의 timeout이 바뀌면 sourceChanged이고 앱 hooks.json에서 고치면 appChanged다", async () => {
    const group = { matcher: "Bash", hooks: [{ type: "command" as const, command: "check.sh", timeout: 5 }] };
    const source = fakeSource("fake", sourceDir, [hookEntry("PreToolUse", group)]);
    const name = source.entries[0]?.item.name ?? "";
    await apply(source, itemOf(source, name));

    putEntry(source, hookEntry("PreToolUse", { ...group, hooks: [{ type: "command", command: "check.sh", timeout: 9 }] }));
    expect(statusOf(await scan(source), name).status).toBe("sourceChanged");

    putEntry(source, hookEntry("PreToolUse", group));
    await store.writeHooks({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "check.sh", timeout: 30 }] }] } });
    expect(statusOf(await scan(source), name).status).toBe("appChanged");
  });

  it("권한: 앱에서 가져온 규칙을 지우거나 모드를 바꾸면 appChanged, 소스에서 규칙이 빠지면 sourceChanged다", async () => {
    const lists = { allow: ["Bash(ls:*)", "Bash(git status)"], ask: [], deny: ["Read(.env)"] };
    const source = fakeSource("fake", sourceDir, [permissionEntry(lists, "acceptEdits")]);
    await apply(source, itemOf(source, "permissions"));

    putEntry(source, permissionEntry({ ...lists, allow: ["Bash(ls:*)"] }, "acceptEdits"));
    expect(statusOf(await scan(source), "permissions").status).toBe("sourceChanged");

    putEntry(source, permissionEntry(lists, "acceptEdits"));
    await store.updatePermissions((previous) => ({ ...previous, deny: [] }));
    expect(statusOf(await scan(source), "permissions").status).toBe("appChanged");

    await store.updatePermissions((previous) => ({ ...previous, deny: ["Read(.env)"] }));
    expect(statusOf(await scan(source), "permissions").status).toBe("same");
    settings.mode = "plan";
    expect(statusOf(await scan(source), "permissions").status).toBe("appChanged");
  });

  it("플러그인은 새 버전이면 sourceChanged다", async () => {
    const source = fakeSource("fake", sourceDir, [await pluginFixture("1.0.0")]);
    await apply(source, itemOf(source, "kit"));
    putEntry(source, await pluginFixture("1.1.0"));
    expect(statusOf(await scan(source), "kit").status).toBe("sourceChanged");
  });

  it("가져올 수 없는 항목은 할 일로 세지 않는다", async () => {
    const source = fakeSource("fake", sourceDir, [unsupportedEntry("PreToolUse//http")]);
    const scans = await scan(source);
    expect(statusOf(scans, "PreToolUse//http").status).toBe("new");
    expect(pendingCount(scans)).toBe(0);
  });
});

describe("룰북", () => {
  it("앱 AGENTS.md를 고쳐도 same이고, 소스 원문이 바뀌면 sourceChanged다", async () => {
    const source = fakeSource("fake", sourceDir, [rulebookEntry("첫 규칙")]);
    await apply(source, itemOf(source, "CLAUDE.md"));
    await store.writeRulebook("사용자가 고친 룰북");
    expect(statusOf(await scan(source), "CLAUDE.md").status).toBe("same");

    putEntry(source, rulebookEntry("첫 규칙\n둘째 규칙"));
    expect(statusOf(await scan(source), "CLAUDE.md").status).toBe("sourceChanged");
  });

  it("참조 파일만 바뀌어도 sourceChanged다", async () => {
    const source = fakeSource("fake", sourceDir, [rulebookEntry("@RTK.md", [{ relPath: "RTK.md", text: "하나" }])]);
    await apply(source, itemOf(source, "CLAUDE.md"));
    putEntry(source, rulebookEntry("@RTK.md", [{ relPath: "RTK.md", text: "둘" }]));
    expect(statusOf(await scan(source), "CLAUDE.md").status).toBe("sourceChanged");
  });
});

describe("다시 묻지 않기", () => {
  it("소스 지문이 같은 동안 ignored이고 할 일로 세지 않으며, 소스가 다시 바뀌면 풀려 sourceChanged다", async () => {
    const source = fakeSource("fake", sourceDir, [mcpEntry("a", { command: "a" })]);
    await apply(source, itemOf(source, "a"));
    putEntry(source, mcpEntry("a", { command: "a2" }));
    await apply(source, itemOf(source, "a"), "ignore");

    let scans = await scan(source);
    expect(statusOf(scans, "a")).toEqual({ status: "sourceChanged", ignored: true });
    expect(pendingCount(scans)).toBe(0);

    putEntry(source, mcpEntry("a", { command: "a3" }));
    scans = await scan(source);
    expect(statusOf(scans, "a")).toEqual({ status: "sourceChanged", ignored: false });
    expect(pendingCount(scans)).toBe(1);
  });

  it("가져온 적 없는 항목도 다시 묻지 않을 수 있고, 상태는 new로 남는다", async () => {
    const source = fakeSource("fake", sourceDir, [mcpEntry("a", { command: "a" })]);
    await apply(source, itemOf(source, "a"), "ignore");
    const scans = await scan(source);
    expect(statusOf(scans, "a")).toEqual({ status: "new", ignored: true });
    expect(pendingCount(scans)).toBe(0);
    expect((await store.readMcp()).mcpServers).toEqual({});

    // 소스에서 사라져도 가져온 적이 없으니 사라짐으로 보이지 않는다
    source.entries = [];
    expect((await scan(source))[0]?.gone).toEqual([]);
  });
});

describe("사라짐", () => {
  it("기록은 있는데 소스 목록에 없으면 gone이고 할 일로 센다", async () => {
    const source = fakeSource("fake", sourceDir, [mcpEntry("a", { command: "a" }), mcpEntry("b", { command: "b" })]);
    for (const entry of source.entries) await apply(source, entry.item);
    source.entries = source.entries.filter((entry) => entry.item.name !== "b");

    const scans = await scan(source);
    expect(scans[0]?.gone.map((record) => record.name)).toEqual(["b"]);
    expect(pendingCount(scans)).toBe(1);
  });

  it("그대로 두기를 고르면 더 묻지 않는다", async () => {
    const source = fakeSource("fake", sourceDir, [mcpEntry("b", { command: "b" })]);
    await apply(source, itemOf(source, "b"));
    source.entries = [];
    const gone = (await scan(source))[0]?.gone[0];
    if (!gone) throw new Error("사라짐 없음");
    await apply(source, gone, "keepApp");

    const scans = await scan(source);
    expect(pendingCount(scans)).toBe(0);
    expect((await store.readMcp()).mcpServers.b).toEqual({ command: "b" });
  });

  it("플러그인 하위 항목 기록은 사라짐으로 보이지 않는다", async () => {
    const source = fakeSource("fake", sourceDir, [await pluginFixture("1.0.0")]);
    await apply(source, itemOf(source, "kit"));
    const scans = await scan(source);
    expect(scans[0]?.gone).toEqual([]);
    expect(pendingCount(scans)).toBe(0);
  });

  it("다른 소스의 기록은 사라짐으로 보지 않는다", async () => {
    const first = fakeSource("first", sourceDir, [mcpEntry("a", { command: "a" })]);
    const second = fakeSource("second", join(home, ".second"));
    await apply(first, itemOf(first, "a"));
    const scans = await scan(first, second);
    expect(scans[1]?.gone).toEqual([]);
  });
});

describe("어댑터 예외", () => {
  it("읽지 못한 소스만 error이고, 그 소스 항목을 사라짐으로 보지 않으며, 다른 소스는 계속 본다", async () => {
    const broken = fakeSource("broken", sourceDir, [mcpEntry("a", { command: "a" })]);
    const healthy = fakeSource("healthy", join(home, ".healthy"), [mcpEntry("z", { command: "z" })]);
    await apply(broken, itemOf(broken, "a"));
    broken.failWith = "settings.json이 올바른 JSON이 아닙니다";

    const scans = await scan(broken, healthy);
    expect(scans[0]?.error).toContain("settings.json이 올바른 JSON이 아닙니다");
    expect(scans[0]?.items).toEqual([]);
    expect(scans[0]?.gone).toEqual([]);
    expect(statusOf(scans, "z").status).toBe("new");
    expect(pendingCount(scans)).toBe(1);
  });

  it("detect가 던져도 그 소스만 error다", async () => {
    const broken = fakeSource("broken", sourceDir);
    broken.detect = async () => {
      throw new Error("감지 실패");
    };
    const scans = await scan(broken);
    expect(scans[0]?.error).toContain("감지 실패");
    expect(scans[0]?.detect.installed).toBe(false);
  });
});

describe("실제 Claude Code 어댑터", () => {
  it("가져온 직후 모든 항목이 same이다(어댑터와 엔진의 지문 기준이 같다)", async () => {
    const claudeDir = join(home, ".claude");
    await put(join(claudeDir, "CLAUDE.md"), "# 규칙\n@RTK.md\n@~/notes/extra.md\n");
    await put(join(claudeDir, "RTK.md"), "RTK 규칙");
    await put(join(home, "notes", "extra.md"), "홈 규칙");
    await put(join(claudeDir, "skills", "writer", "SKILL.md"), "---\nname: writer\ndescription: 글\n---\n본문");
    await put(
      join(home, ".claude.json"),
      JSON.stringify({ mcpServers: { srv: { command: "srv", args: ["--x"], env: { A: "1" } } } }),
    );
    await put(
      join(claudeDir, "settings.json"),
      JSON.stringify({
        hooks: { PostToolUse: [{ matcher: "Edit", hooks: [{ type: "command", command: "fmt.sh", timeout: 10 }] }] },
        permissions: { allow: ["Bash(ls:*)", "Read(/notes/**)"], deny: ["Read(.env)"], defaultMode: "bypassPermissions" },
      }),
    );
    const source = createClaudeCodeSource({ homeDir: home });
    const items = await source.listItems();
    expect(items.map((item) => item.kind).sort()).toEqual(["hook", "mcp", "permission", "rulebook", "skill"]);

    for (const item of items) await apply(source, item);
    const scans = await scan(source);
    for (const entry of scans[0]?.items ?? []) {
      expect(entry.status, entry.item.name).toBe("same");
    }
    expect(settings.mode).toBe("bypass");
    expect(pendingCount(scans)).toBe(0);
  });
});

describe("겹치는 훅 이름 재현 (R68)", () => {
  const g1 = { matcher: "Bash", hooks: [{ type: "command", command: "guard.sh" }] };
  const g2 = { matcher: "Bash", hooks: [{ type: "command", command: "guard.sh", timeout: 5 }] };

  async function writeSettings(groups: unknown[]): Promise<void> {
    await put(join(home, ".claude", "settings.json"), JSON.stringify({ hooks: { PreToolUse: groups } }));
  }

  function hookItems(scans: SourceScan[]) {
    return (scans[0]?.items ?? []).filter((entry) => entry.item.kind === "hook");
  }

  const resolveNow = () =>
    resolveHarnessConfig({ store, cwd: root, homeDir: home, userConfig: {}, onWarning: () => undefined });

  async function disable(name: string): Promise<void> {
    await store.updateSources((file) => {
      for (const record of Object.values(file.items)) if (record.name === name) record.disabled = true;
      return file;
    });
  }

  it("같은 이름 그룹 중 둘째만 가져와도 가져온 직후 same이고 끄기가 적용된다", async () => {
    await writeSettings([g1, g2]);
    const source = createClaudeCodeSource({ homeDir: home });
    const second = hookItems(await scan(source))[1]?.item;
    if (!second) throw new Error("항목 없음");
    await apply(source, second);

    const after = hookItems(await scan(source));
    expect(after.map((entry) => entry.status)).toEqual(["new", "same"]);
    await disable(second.name);
    expect((await resolveNow()).hooks.groups.PreToolUse ?? []).toHaveLength(0);
  });

  it("소스에서 앞 그룹이 빠지면 남은 그룹의 기록·상태는 그대로이고 빠진 그룹만 사라짐이며, 끈 훅은 다시 켜지지 않는다", async () => {
    await writeSettings([g1, g2]);
    const source = createClaudeCodeSource({ homeDir: home });
    const items = hookItems(await scan(source)).map((entry) => entry.item);
    for (const item of items) await apply(source, item);
    const [first, second] = items;
    if (!first || !second) throw new Error("항목 없음");
    await disable(second.name);

    await writeSettings([g2]);
    const scans = await scan(source);
    const remaining = hookItems(scans);
    // 겹침이 풀려 소스 쪽 이름은 꼬리가 떨어지지만, 같은 기록(이름 그대로)에 맞춰진다
    expect(remaining.map((entry) => [entry.record?.name, entry.status])).toEqual([[second.name, "same"]]);
    expect(remaining[0]?.record?.disabled).toBe(true);
    expect(scans[0]?.gone.map((record) => record.name)).toEqual([first.name]);

    const groups = (await resolveNow()).hooks.groups.PreToolUse ?? [];
    expect(groups.map((group) => group.hooks[0]?.timeout)).toEqual([undefined]);
  });

  it("나중에 같은 이름 그룹이 생겨 소스 쪽 이름에 꼬리가 붙어도 같은 기록·same이고, 다시 가져와도 그룹이 늘지 않는다", async () => {
    await writeSettings([g2]);
    const source = createClaudeCodeSource({ homeDir: home });
    const only = hookItems(await scan(source))[0]?.item;
    if (!only) throw new Error("항목 없음");
    await apply(source, only);

    await writeSettings([g1, g2]);
    const scans = await scan(source);
    const matched = hookItems(scans).find((entry) => entry.record !== undefined);
    expect([matched?.record?.name, matched?.status]).toEqual([only.name, "same"]);
    if (!matched) throw new Error("맞춘 항목 없음");
    await apply(source, matched.item, "takeSource");
    expect((await store.readHooks()).hooks.PreToolUse).toHaveLength(1);
    expect((await scan(source))[0]?.gone).toEqual([]);
  });

  it("A만 가져온 뒤 B를 가져오고 A가 빠지면, B는 자기 기록에 맞춰 same이고 A 기록만 사라짐이며 removeApp은 A만 지운다 (check)", async () => {
    await writeSettings([g1]);
    const source = createClaudeCodeSource({ homeDir: home });
    const a = hookItems(await scan(source))[0]?.item;
    if (!a) throw new Error("A 없음");
    await apply(source, a);

    await writeSettings([g1, g2]);
    const b = hookItems(await scan(source)).find((entry) => entry.record === undefined)?.item;
    if (!b) throw new Error("B 없음");
    await apply(source, b);
    let both = hookItems(await scan(source));
    expect(both.map((entry) => entry.status)).toEqual(["same", "same"]);
    await disable(b.name);

    await writeSettings([g2]);
    const scans = await scan(source);
    const remaining = hookItems(scans);
    expect(remaining.map((entry) => [entry.record?.name, entry.status])).toEqual([[b.name, "same"]]);
    expect(scans[0]?.gone.map((record) => record.name)).toEqual([a.name]);

    const gone = scans[0]?.gone[0];
    if (!gone) throw new Error("사라짐 없음");
    await apply(source, gone, "removeApp");
    const groups = (await store.readHooks()).hooks.PreToolUse ?? [];
    expect(groups.map((group) => [group.name, group.hooks[0]?.timeout])).toEqual([[b.name, 5]]);
    expect((await resolveNow()).hooks.groups.PreToolUse ?? []).toHaveLength(0);
    both = hookItems(await scan(source));
    expect(both[0]?.record?.disabled).toBe(true);
  });

  it("내용까지 같은 그룹 둘도 둘 다 가져오고, 가져온 뒤 둘 다 same이다 (dup)", async () => {
    await writeSettings([g1, g1]);
    const source = createClaudeCodeSource({ homeDir: home });
    for (const entry of hookItems(await scan(source))) await apply(source, entry.item);
    const scans = await scan(source);
    expect(hookItems(scans).map((entry) => entry.status)).toEqual(["same", "same"]);
    expect(new Set(hookItems(scans).map((entry) => entry.record?.name)).size).toBe(2);
    expect((await store.readHooks()).hooks.PreToolUse).toHaveLength(2);
    expect(pendingCount(scans)).toBe(0);
  });

  it("처음 가져오는 훅은 기본 이름이 같은 사용자 그룹을 덮어쓰지 않는다 (own)", async () => {
    const mine = { matcher: "Bash", hooks: [{ type: "command" as const, command: "guard.sh", timeout: 99 }] };
    await store.writeHooks({ hooks: { PreToolUse: [mine] } });
    await writeSettings([g1]);
    const source = createClaudeCodeSource({ homeDir: home });
    const item = hookItems(await scan(source))[0]?.item;
    if (!item) throw new Error("항목 없음");
    await apply(source, item);
    const groups = (await store.readHooks()).hooks.PreToolUse ?? [];
    expect(groups).toHaveLength(2);
    expect(groups[0]).toEqual(mine);
  });

  it("이름 꼬리 지문은 어댑터가 변환한 그룹(소스 모양) 기준이다", async () => {
    const raw1 = { matcher: "Bash", hooks: [{ type: "command", command: "guard.sh", statusMessage: "확인 중" }] };
    const raw2 = { matcher: "Bash", hooks: [{ type: "command" as const, command: "guard.sh", timeout: 5 }] };
    await writeSettings([raw1, raw2]);
    const source = createClaudeCodeSource({ homeDir: home });
    const names = hookItems(await scan(source)).map((entry) => entry.item.name);
    const converted1 = { matcher: "Bash", hooks: [{ type: "command" as const, command: "guard.sh" }] };
    expect(names).toEqual(hookItemNames("PreToolUse", [converted1, raw2]));
  });

  it("사용자 그룹과 기본 이름이 같은 훅을 가져와도 same이고, 끄기·removeApp은 가져온 그룹만 가리킨다 (own2)", async () => {
    const mine = { matcher: "Bash", hooks: [{ type: "command" as const, command: "guard.sh", timeout: 99 }] };
    await store.writeHooks({ hooks: { PreToolUse: [mine] } });
    await writeSettings([g1]);
    const source = createClaudeCodeSource({ homeDir: home });
    const item = hookItems(await scan(source))[0]?.item;
    if (!item) throw new Error("항목 없음");
    await apply(source, item);
    expect(hookItems(await scan(source)).map((entry) => entry.status)).toEqual(["same"]);

    await disable(item.name);
    const resolved = (await resolveNow()).hooks.groups.PreToolUse ?? [];
    expect(resolved.map((group) => group.hooks[0]?.timeout)).toEqual([99]);

    await writeSettings([]);
    const gone = (await scan(source))[0]?.gone.find((record) => record.kind === "hook");
    if (!gone) throw new Error("사라짐 없음");
    await apply(source, gone, "removeApp");
    expect((await store.readHooks()).hooks.PreToolUse).toEqual([mine]);
  });

  /** 출처가 `source`인 훅 기록만 끈다 */
  async function disableFrom(source: string): Promise<void> {
    await store.updateSources((file) => {
      for (const record of Object.values(file.items)) if (record.kind === "hook" && record.source === source) record.disabled = true;
      return file;
    });
  }

  const resolvedTimeouts = async () =>
    ((await resolveNow()).hooks.groups.PreToolUse ?? []).map((group) => group.hooks[0]?.timeout ?? "imported");

  it("사용자가 끈 그룹과 기본 이름이 같은 훅을 가져와도 사용자 끄기는 사용자 그룹에만 남는다 (own3, R75)", async () => {
    const mine = { matcher: "Bash", hooks: [{ type: "command" as const, command: "guard.sh", timeout: 99 }] };
    await store.writeHooks({ hooks: { PreToolUse: [mine] } });
    await store.updateSources((file) => {
      file.items["app:hook:x"] = {
        kind: "hook", name: "PreToolUse/Bash/guard.sh", source: "app", sourcePath: "",
        importedFingerprint: "", appFingerprint: "", disabled: true,
      };
      return file;
    });
    expect(await resolvedTimeouts()).toEqual([]);

    await writeSettings([g1]);
    const source = createClaudeCodeSource({ homeDir: home });
    const item = hookItems(await scan(source))[0]?.item;
    if (!item) throw new Error("항목 없음");
    await apply(source, item);
    // 사용자 훅은 꺼진 채, 가져온 훅은 켜짐
    expect(await resolvedTimeouts()).toEqual(["imported"]);
    expect(hookItems(await scan(source)).map((entry) => entry.status)).toEqual(["same"]);

    // 가져온 훅을 끄면 가져온 훅만 꺼진다
    await disableFrom(source.id);
    expect(await resolvedTimeouts()).toEqual([]);
    expect((await store.readSources()).items["app:hook:x"]?.disabled).toBe(true);
  });

  it("가져온 훅을 끈 뒤 사용자가 같은 기본 이름의 그룹을 직접 써도 사용자 그룹은 켜져 있다 (R75)", async () => {
    await writeSettings([g1]);
    const source = createClaudeCodeSource({ homeDir: home });
    const item = hookItems(await scan(source))[0]?.item;
    if (!item) throw new Error("항목 없음");
    await apply(source, item);
    await disableFrom(source.id);
    expect(await resolvedTimeouts()).toEqual([]);

    const mine = { matcher: "Bash", hooks: [{ type: "command" as const, command: "guard.sh", timeout: 99 }] };
    await store.updateHooks((file) => {
      (file.hooks.PreToolUse ??= []).push(mine);
      return file;
    });
    expect(await resolvedTimeouts()).toEqual([99]);
  });

  it("기록을 잃었는데 같은 name의 앱 그룹이 있으면 더하지 않고 그 그룹을 바꾼 뒤 기록을 다시 만든다 (R73)", async () => {
    await writeSettings([g1]);
    const source = createClaudeCodeSource({ homeDir: home });
    const item = hookItems(await scan(source))[0]?.item;
    if (!item) throw new Error("항목 없음");
    await store.writeHooks({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "old.sh" }], name: item.name }] } });
    await apply(source, item);
    const groups = (await store.readHooks()).hooks.PreToolUse ?? [];
    expect(groups).toEqual([{ ...g1, name: item.name }]);
    expect(hookItems(await scan(source)).map((entry) => [entry.record?.name, entry.status])).toEqual([[item.name, "same"]]);
  });
});

