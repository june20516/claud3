import { appendFile, copyFile, mkdir, mkdtemp, readFile, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyItem } from "../src/harness/import/apply.js";
import { pendingCount, scanSources } from "../src/harness/import/status.js";
import type { ImportSource, SourceItem } from "../src/harness/import/types.js";
import { withFileLock } from "../src/harness/fileLock.js";
import type { UserQuestion, UserQuestionPrompter } from "../src/harness/prompts.js";
import { createRecordStore, type RecordStore } from "../src/harness/record/store.js";
import { createHarnessStore, type HarnessStore } from "../src/harness/store/store.js";
import {
  checkImportChanges,
  IMPORT_APPLY_NOTICE,
  runImportFlow,
  runImportSessionsFlow,
  type ImportFlowDeps,
} from "../src/importFlow.js";
import { bothChangedDiff } from "../src/importDiff.js";
import { fakeModelClient } from "./fakeModelClient.js";
import {
  fakeSource,
  hookEntry,
  mcpEntry,
  memorySettings,
  permissionEntry,
  put,
  rulebookEntry,
  skillEntry,
  unsupportedEntry,
  type FakeEntry,
  type FakeSource,
} from "./importFakes.js";

let root: string;
let home: string;
let sourceDir: string;
let configDir: string;
let store: HarnessStore;
let records: RecordStore;
let settings: ReturnType<typeof memorySettings>;
let printed: string[];
let warnings: string[];

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "import-flow-")));
  home = join(root, "home");
  sourceDir = join(home, ".fake");
  configDir = join(root, "app");
  store = createHarnessStore({ configDir, onWarning: () => undefined });
  records = createRecordStore({ configDir, onWarning: () => undefined });
  settings = memorySettings();
  printed = [];
  warnings = [];
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** 대본대로 답하는 가짜 질문 창. undefined는 취소, 대본이 다 떨어지면 던진다 */
function scriptedAsk(answers: (string | undefined)[]): { ask: UserQuestionPrompter; asked: UserQuestion[] } {
  const queue = [...answers];
  const asked: UserQuestion[] = [];
  const ask: UserQuestionPrompter = async (request) => {
    const question = request.questions[0];
    if (question === undefined) throw new Error("질문이 없습니다");
    asked.push(question);
    if (queue.length === 0) throw new Error(`대본에 없는 질문: ${question.question}`);
    const answer = queue.shift();
    return answer === undefined ? undefined : { [question.question]: answer };
  };
  return { ask, asked };
}

function io(answers: (string | undefined)[]) {
  const scripted = scriptedAsk(answers);
  return { ...scripted, io: { ask: scripted.ask, print: (text: string) => printed.push(text), signal: new AbortController().signal } };
}

function deps(sources: ImportSource[], overrides: Partial<ImportFlowDeps> = {}): ImportFlowDeps {
  return {
    store,
    sources,
    appSettings: settings,
    homeDir: home,
    model: undefined,
    records,
    configDir,
    cwd: "/work/app",
    onWarning: (message) => warnings.push(message),
    ...overrides,
  };
}

async function skill(name: string, body = name): Promise<FakeEntry> {
  const dir = join(sourceDir, "skills", name);
  await put(join(dir, "SKILL.md"), `---\nname: ${name}\n---\n${body}\n`);
  return skillEntry(dir, name);
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

function output(): string {
  return printed.join("\n");
}

async function importDirectly(source: FakeSource, entry: FakeEntry): Promise<void> {
  const result = await applyItem({
    store,
    source,
    item: entry.item,
    choice: "import",
    homeDir: home,
    appSettings: settings,
    items: source.entries.map((candidate) => candidate.item),
  });
  expect(result).toEqual({ ok: true });
}

describe("runImportFlow", () => {
  it("소스별 요약을 보이고 모두 가져오기로 가져온 뒤 결과 줄과 끝 안내를 낸다", async () => {
    const source = fakeSource("a", sourceDir, [await skill("alpha"), unsupportedEntry("PreToolUse/x/prompt")]);
    const { io: flowIo, asked } = io(["모두 가져오기"]);

    const summary = await runImportFlow(flowIo, deps([source]));

    expect(printed).toContain("가짜 a: 새로 생김 1 · 바뀜 0 · 사라짐 0 · 가져올 수 없음 1");
    expect(asked[0]?.options.map((option) => option.label)).toEqual(["모두 가져오기", "항목별로 고르기", "건너뛰기"]);
    expect(await exists(join(store.paths.skillsDir, "alpha", "SKILL.md"))).toBe(true);
    expect(printed).toContain("가져옴 1 · 건너뜀 0 · 실패 0");
    expect(printed).toContain(IMPORT_APPLY_NOTICE);
    expect(IMPORT_APPLY_NOTICE).toBe("다음 연결부터 적용됩니다. 지금 대화에 적용하려면 /clear");
    expect(summary).toEqual({ outcome: "done", imported: 1, skipped: 0, removed: 0, failed: [] });
  });

  it("항목별로 고르기: 가져오기·건너뛰기·다시 묻지 않기를 묻고, 다시 묻지 않은 항목은 다음에 묻지 않는다", async () => {
    const source = fakeSource("a", sourceDir, [await skill("alpha"), await skill("beta"), await skill("gamma")]);
    const { io: flowIo, asked } = io(["항목별로 고르기", "가져오기", "건너뛰기", "다시 묻지 않기"]);

    const summary = await runImportFlow(flowIo, deps([source]));

    expect(asked[1]?.options.map((option) => option.label)).toEqual(["가져오기", "건너뛰기", "다시 묻지 않기"]);
    expect(asked[1]?.question).toContain("alpha");
    expect(await exists(join(store.paths.skillsDir, "alpha"))).toBe(true);
    expect(await exists(join(store.paths.skillsDir, "beta"))).toBe(false);
    expect(summary).toEqual({ outcome: "done", imported: 1, skipped: 2, removed: 0, failed: [] });
    expect(printed).toContain("가져옴 1 · 건너뜀 2 · 실패 0");

    // 건너뛴 beta만 다시 묻는다
    const scans = await scanSources({ sources: [source], store, appSettings: settings });
    expect(pendingCount(scans)).toBe(1);
  });

  it("둘 다 바뀐 항목은 모두 가져오기에서도 내 것 유지 / 소스 것으로를 묻는다", async () => {
    const source = fakeSource("a", sourceDir, [mcpEntry("db", { command: "db-old" })]);
    await importDirectly(source, source.entries[0] as FakeEntry);
    await store.updateMcp((file) => {
      file.mcpServers.db = { command: "db-mine" };
      return file;
    });
    source.entries = [mcpEntry("db", { command: "db-new" })];

    const keep = io(["모두 가져오기", "내 것 유지"]);
    await runImportFlow(keep.io, deps([source]));
    // diff 요약: 앱과 소스의 명령을 나란히 보인다(R81)
    expect(output()).toContain("  앱: db-mine");
    expect(output()).toContain("  소스: db-new");
    expect(keep.asked[1]?.options.map((option) => option.label)).toEqual(["내 것 유지", "소스 것으로"]);
    expect((await store.readMcp()).mcpServers.db).toEqual({ command: "db-mine" });
    expect(printed).toContain("가져옴 0 · 건너뜀 1 · 실패 0");
  });

  it("둘 다 바뀐 항목에서 소스 것으로를 고르면 소스 값으로 바꾼다", async () => {
    const source = fakeSource("a", sourceDir, [mcpEntry("db", { command: "db-old" })]);
    await importDirectly(source, source.entries[0] as FakeEntry);
    await store.updateMcp((file) => {
      file.mcpServers.db = { command: "db-mine" };
      return file;
    });
    source.entries = [mcpEntry("db", { command: "db-new" })];

    const take = io(["항목별로 고르기", "소스 것으로"]);
    await runImportFlow(take.io, deps([source]));
    expect((await store.readMcp()).mcpServers.db).toEqual({ command: "db-new" });
    // 실행되는 항목이라 명령을 보인다
    expect(output()).toContain("db-new");
  });

  it("사라진 항목은 앱 쪽 항목 지우기 / 그대로 두기를 묻는다", async () => {
    const alpha = await skill("alpha");
    const source = fakeSource("a", sourceDir, [alpha]);
    await importDirectly(source, alpha);
    source.entries = [];
    const { io: flowIo, asked } = io(["항목별로 고르기", "앱 쪽 항목 지우기"]);

    const summary = await runImportFlow(flowIo, deps([source]));

    expect(printed).toContain("가짜 a: 새로 생김 0 · 바뀜 0 · 사라짐 1 · 가져올 수 없음 0");
    expect(asked[1]?.options.map((option) => option.label)).toEqual(["앱 쪽 항목 지우기", "그대로 두기"]);
    expect(await exists(join(store.paths.skillsDir, "alpha"))).toBe(false);
    // 지운 것은 가져옴으로 세지 않고, 있을 때만 결과 줄 끝에 붙인다(R80)
    expect(summary).toEqual({ outcome: "done", imported: 0, skipped: 0, removed: 1, failed: [] });
    expect(printed).toContain("가져옴 0 · 건너뜀 0 · 실패 0 · 지움 1");
    expect(printed).toContain(IMPORT_APPLY_NOTICE);
  });

  it("사라진 룰북을 지우면 합친 AGENTS.md는 그대로 둔다고 알린다", async () => {
    const rulebook = rulebookEntry("규칙 하나\n");
    const source = fakeSource("a", sourceDir, [rulebook]);
    await importDirectly(source, rulebook);
    source.entries = [];
    const { io: flowIo, asked } = io(["모두 가져오기", "앱 쪽 항목 지우기"]);

    await runImportFlow(flowIo, deps([source]));

    const removeOption = asked[1]?.options.find((option) => option.label === "앱 쪽 항목 지우기");
    expect(removeOption?.description).toContain("합친 AGENTS.md의 내용은 그대로 둡니다. 필요하면 직접 고쳐 주세요");
    expect(output()).toContain("합친 AGENTS.md의 내용은 그대로 둡니다. 필요하면 직접 고쳐 주세요");
    expect(await store.readRulebook()).toBe("규칙 하나\n");
  });

  it("모두 가져오기에서도 훅·MCP 명령을 보이고 한 번 더 묻는다. 거절하면 그 항목만 건너뛴다", async () => {
    const source = fakeSource("a", sourceDir, [
      await skill("alpha"),
      hookEntry("PreToolUse", { matcher: "Bash", hooks: [{ type: "command", command: "echo guard" }] }),
      mcpEntry("db", { command: "db-server", args: ["--port", "1"] }),
    ]);
    const { io: flowIo, asked } = io(["모두 가져오기", "건너뛰기"]);

    const summary = await runImportFlow(flowIo, deps([source]));

    expect(asked[1]?.question).toBe("이 명령들을 실행하게 됩니다. 가져올까요?");
    expect(output()).toContain("echo guard");
    expect(output()).toContain("db-server --port 1");
    expect(await exists(join(store.paths.skillsDir, "alpha"))).toBe(true);
    expect((await store.readHooks()).hooks).toEqual({});
    expect((await store.readMcp()).mcpServers).toEqual({});
    expect(summary).toEqual({ outcome: "done", imported: 1, skipped: 2, removed: 0, failed: [] });
  });

  it("룰북 합치기: 더할 줄 더하기 / 건너뛰기, 충돌마다 기존 유지 / 새것으로를 묻는다", async () => {
    await store.writeRulebook("기존 줄\n");
    const source = fakeSource("a", sourceDir, [rulebookEntry("바뀐 줄\n새 줄\n")]);
    const { client } = fakeModelClient({
      value: { duplicates: [], additions: ["새 줄"], conflicts: [{ existing: "기존 줄", incoming: "바뀐 줄" }], toolSpecific: [] },
    });
    const { io: flowIo, asked } = io(["모두 가져오기", "더하기", "새것으로"]);

    const summary = await runImportFlow(flowIo, deps([source], { model: client }));

    expect(asked[1]?.options.map((option) => option.label)).toEqual(["더하기", "건너뛰기"]);
    expect(asked[2]?.options.map((option) => option.label)).toEqual(["기존 유지", "새것으로"]);
    expect(output()).toContain("새 줄");
    expect(await store.readRulebook()).toBe("바뀐 줄\n\n새 줄\n");
    expect(summary.imported).toBe(1);
  });

  it("룰북 합치기 모델이 실패하면 그대로 덧붙이기 / 건너뛰기를 묻는다", async () => {
    await store.writeRulebook("기존 줄\n");
    const source = fakeSource("a", sourceDir, [rulebookEntry("새 줄\n")]);
    const { client } = fakeModelClient({ failure: "refusal" });
    const { io: flowIo, asked } = io(["모두 가져오기", "그대로 덧붙이기"]);

    await runImportFlow(flowIo, deps([source], { model: client }));

    expect(asked[1]?.options.map((option) => option.label)).toEqual(["그대로 덧붙이기", "건너뛰기"]);
    expect(await store.readRulebook()).toBe("기존 줄\n\n새 줄\n");
  });

  it("룰북 합치기에서 건너뛰기를 고르면 그 룰북은 건너뜀으로 센다", async () => {
    await store.writeRulebook("기존 줄\n");
    const source = fakeSource("a", sourceDir, [rulebookEntry("새 줄\n")]);
    const { io: flowIo } = io(["모두 가져오기", "건너뛰기"]);

    const summary = await runImportFlow(flowIo, deps([source]));

    expect(await store.readRulebook()).toBe("기존 줄\n");
    expect(summary).toEqual({ outcome: "done", imported: 0, skipped: 1, removed: 0, failed: [] });
  });

  it("질문 창이 취소되면 거기서 멈추고 지금까지 결과만 낸다", async () => {
    const source = fakeSource("a", sourceDir, [await skill("alpha"), await skill("beta")]);
    const { io: flowIo } = io(["항목별로 고르기", "가져오기", undefined]);

    const summary = await runImportFlow(flowIo, deps([source]));

    expect(await exists(join(store.paths.skillsDir, "alpha"))).toBe(true);
    expect(await exists(join(store.paths.skillsDir, "beta"))).toBe(false);
    expect(summary).toEqual({ outcome: "cancelled", imported: 1, skipped: 0, removed: 0, failed: [] });
    expect(printed).toContain("가져옴 1 · 건너뜀 0 · 실패 0");
  });

  it("둘 다 바뀐 훅은 앱과 소스의 명령을 나란히 보인다", async () => {
    const group = { matcher: "Bash", hooks: [{ type: "command" as const, command: "echo old" }] };
    const source = fakeSource("a", sourceDir, [hookEntry("PreToolUse", group)]);
    const first = source.entries[0] as FakeEntry;
    await importDirectly(source, first);
    await store.updateHooks((file) => {
      const groups = file.hooks.PreToolUse ?? [];
      file.hooks.PreToolUse = groups.map((candidate) => ({ ...candidate, hooks: [{ type: "command", command: "echo mine" }] }));
      return file;
    });
    const changed = hookEntry("PreToolUse", { matcher: "Bash", hooks: [{ type: "command", command: "echo new" }] });
    source.entries = [{ ...changed, item: { ...changed.item, id: first.item.id, name: first.item.name } }];

    const { io: flowIo } = io(["항목별로 고르기", "내 것 유지"]);
    await runImportFlow(flowIo, deps([source]));

    expect(output()).toContain("  앱: PreToolUse (Bash) → echo mine");
    expect(output()).toContain("  소스: PreToolUse (Bash) → echo new");
  });

  it("둘 다 바뀐 권한은 앱에만 있는 규칙과 소스에만 있는 규칙을 보인다", async () => {
    const source = fakeSource("a", sourceDir, [permissionEntry({ allow: ["A", "B"], ask: [], deny: [] })]);
    await importDirectly(source, source.entries[0] as FakeEntry);
    await store.updatePermissions((file) => ({ ...file, allow: file.allow.filter((rule) => rule !== "B") }));
    source.entries = [permissionEntry({ allow: ["A", "C"], ask: [], deny: ["D"] })];

    const { io: flowIo } = io(["항목별로 고르기", "내 것 유지"]);
    await runImportFlow(flowIo, deps([source]));

    expect(output()).toContain("  소스에만: allow C, deny D");
    expect(output()).toContain("  앱에서 빠짐: allow B");
  });

  it("둘 다 바뀐 권한은 앱에만 있는 규칙과 기본 모드 차이도 보인다", async () => {
    const source = fakeSource("a", sourceDir, [permissionEntry({ allow: ["A", "B"], ask: [], deny: [] }, "plan")]);
    await importDirectly(source, source.entries[0] as FakeEntry);
    settings.mode = "auto";
    source.entries = [permissionEntry({ allow: ["A"], ask: [], deny: [] }, "plan")];

    const { io: flowIo } = io(["항목별로 고르기", "내 것 유지"]);
    await runImportFlow(flowIo, deps([source]));

    expect(output()).toContain("  앱에만: allow B");
    expect(output()).toContain("  기본 모드 — 앱: auto · 소스: plan");
  });

  it("둘 다 바뀐 스킬의 앱 폴더가 없으면 앱 쪽을 (없음)으로 보인다", async () => {
    const alpha = await skill("alpha", "처음");
    const source = fakeSource("a", sourceDir, [alpha]);
    await importDirectly(source, alpha);
    await rm(join(store.paths.skillsDir, "alpha"), { recursive: true, force: true });
    source.entries = [await skill("alpha", "바뀜")];

    const { io: flowIo } = io(["항목별로 고르기", "내 것 유지"]);
    await runImportFlow(flowIo, deps([source]));

    expect(output()).toContain("  앱: (없음)");
    expect(output()).toContain("  소스: 파일 1개");
    expect(output()).not.toContain("앱 쪽 폴더를 읽지 못했습니다");
  });

  it("둘 다 바뀐 스킬은 바뀐 파일 목록을 보인다", async () => {
    const alpha = await skill("alpha", "처음");
    const source = fakeSource("a", sourceDir, [alpha]);
    await importDirectly(source, alpha);
    await put(join(store.paths.skillsDir, "alpha", "mine.md"), "내 파일\n");
    await put(join(sourceDir, "skills", "alpha", "extra.md"), "추가\n");
    source.entries = [await skill("alpha", "바뀜")];

    const { io: flowIo } = io(["항목별로 고르기", "내 것 유지"]);
    await runImportFlow(flowIo, deps([source]));

    expect(output()).toContain("  내용이 다른 파일: SKILL.md");
    expect(output()).toContain("  앱에만: mine.md");
    expect(output()).toContain("  소스에만: extra.md");
  });

  it("항목별에서 소스에서 바뀐 훅은 상태 문구와 명령을 보인다", async () => {
    const group = { hooks: [{ type: "command" as const, command: "echo old" }] };
    const source = fakeSource("a", sourceDir, [hookEntry("Stop", group)]);
    const first = source.entries[0] as FakeEntry;
    await importDirectly(source, first);
    const changed = hookEntry("Stop", { hooks: [{ type: "command", command: "echo new" }] });
    source.entries = [{ ...changed, item: { ...changed.item, id: first.item.id, name: first.item.name } }];

    const { io: flowIo, asked } = io(["항목별로 고르기", "건너뛰기"]);
    await runImportFlow(flowIo, deps([source]));

    expect(asked[1]?.question).toContain("소스에서 바뀜");
    expect(output()).toContain("Stop → echo new");
  });

  it("선택지에 없는 답이면 안내 뒤 다시 묻는다", async () => {
    const source = fakeSource("a", sourceDir, [await skill("alpha")]);
    const { io: flowIo, asked } = io(["아무거나", "모두 가져오기"]);

    const summary = await runImportFlow(flowIo, deps([source]));

    expect(printed).toContain("선택지 중에서 골라 주세요");
    expect(asked).toHaveLength(2);
    expect(summary.imported).toBe(1);
  });

  it("명령이 중단되면 다음 항목 전에 멈춘다", async () => {
    const source = fakeSource("a", sourceDir, [await skill("alpha"), await skill("beta")]);
    const controller = new AbortController();
    const answers = ["항목별로 고르기", "가져오기", "가져오기"];
    let count = 0;
    const ask: UserQuestionPrompter = async (request) => {
      count += 1;
      const question = request.questions[0];
      // 두 번째 질문(첫 항목)에 답한 직후 Esc
      if (count === 2) controller.abort();
      return question === undefined ? undefined : { [question.question]: answers[count - 1] ?? "" };
    };

    const summary = await runImportFlow({ ask, print: (text) => printed.push(text), signal: controller.signal }, deps([source]));

    expect(summary.outcome).toBe("cancelled");
    expect(count).toBe(2);
    expect(await exists(join(store.paths.skillsDir, "alpha"))).toBe(false);
    expect(await exists(join(store.paths.skillsDir, "beta"))).toBe(false);
  });

  it("룰북 합치기 질문을 닫으면 건너뜀으로 세지 않고 지금까지 결과만 낸다", async () => {
    await store.writeRulebook("기존 줄\n");
    const source = fakeSource("a", sourceDir, [await skill("alpha"), rulebookEntry("새 줄\n")]);
    const { io: flowIo } = io(["모두 가져오기", undefined]);

    const summary = await runImportFlow(flowIo, deps([source]));

    expect(summary).toEqual({ outcome: "cancelled", imported: 1, skipped: 0, removed: 0, failed: [] });
    expect(printed).toContain("가져옴 1 · 건너뜀 0 · 실패 0");
  });

  it("룰북 합치기 질문이 취소되면 그 룰북을 쓰지 않고 멈춘다", async () => {
    await store.writeRulebook("기존 줄\n");
    const source = fakeSource("a", sourceDir, [rulebookEntry("새 줄\n"), await skill("alpha")]);
    const { io: flowIo } = io(["모두 가져오기", undefined]);

    const summary = await runImportFlow(flowIo, deps([source]));

    expect(await store.readRulebook()).toBe("기존 줄\n");
    expect(summary.outcome).toBe("cancelled");
    expect(await exists(join(store.paths.skillsDir, "alpha"))).toBe(false);
  });

  it("첫 질문에서 건너뛰기를 고르면 아무것도 가져오지 않는다", async () => {
    const source = fakeSource("a", sourceDir, [await skill("alpha")]);
    const { io: flowIo } = io(["건너뛰기"]);

    const summary = await runImportFlow(flowIo, deps([source]));

    expect(summary).toEqual({ outcome: "skipped", imported: 0, skipped: 0, removed: 0, failed: [] });
    expect(await exists(join(store.paths.skillsDir, "alpha"))).toBe(false);
  });

  it("실패한 항목은 결과 줄 아래에 이유를 한 줄씩 낸다", async () => {
    const broken: FakeEntry = {
      item: { id: "skill:broken", kind: "skill", name: "broken", fingerprint: "f", importable: true },
    };
    const source = fakeSource("a", sourceDir, [await skill("alpha"), broken]);
    const { io: flowIo } = io(["모두 가져오기"]);

    const summary = await runImportFlow(flowIo, deps([source]));

    expect(printed).toContain("가져옴 1 · 건너뜀 0 · 실패 1");
    expect(summary.failed).toEqual([{ label: "가짜 a 스킬 broken", reason: "가져올 수 없는 항목: skill:broken" }]);
    expect(printed).toContain("  가짜 a 스킬 broken: 가져올 수 없는 항목: skill:broken");
  });

  it("읽지 못한 소스는 요약 대신 이유 줄을 내고 다른 소스로 넘어간다", async () => {
    const bad = fakeSource("b", sourceDir);
    bad.failWith = "망가짐";
    const good = fakeSource("a", sourceDir, [await skill("alpha")]);
    const { io: flowIo } = io(["모두 가져오기"]);

    await runImportFlow(flowIo, deps([bad, good]));

    expect(printed).toContain("가짜 b: 읽지 못함 — 망가짐");
    expect(await exists(join(store.paths.skillsDir, "alpha"))).toBe(true);
  });

  it("물어볼 것이 없으면 묻지 않고 알린다", async () => {
    const { io: flowIo, asked } = io([]);

    const summary = await runImportFlow(flowIo, deps([fakeSource("a", sourceDir)]));

    expect(asked).toEqual([]);
    expect(printed).toContain("가져올 새 설정이 없습니다");
    expect(summary.outcome).toBe("nothing");
  });
});

describe("checkImportChanges", () => {
  it("물어볼 것이 있으면 개수 안내를, 없으면 undefined를 돌려준다", async () => {
    const source = fakeSource("a", sourceDir, [await skill("alpha"), await skill("beta")]);
    expect(await checkImportChanges(deps([source]))).toBe("가져올 설정 2개가 바뀌었습니다 — /import");
    expect(await checkImportChanges(deps([fakeSource("b", sourceDir)]))).toBeUndefined();
  });
});

describe("runImportSessionsFlow", () => {
  const FIXTURES = join(import.meta.dirname, "fixtures", "sdk-sessions");

  async function placeCli(sessionId: string, title?: string): Promise<string> {
    const file = join(home, ".claude", "projects", "-work-app", `${sessionId}.jsonl`);
    await mkdir(join(file, ".."), { recursive: true });
    await copyFile(join(FIXTURES, "cli.jsonl"), file);
    if (title !== undefined) await appendFile(file, `${JSON.stringify({ type: "custom-title", customTitle: title })}\n`);
    return file;
  }

  function sessionSource(sessions: { sessionId: string; file: string }[]): ImportSource {
    const items: SourceItem[] = sessions.map((session) => ({
      id: `session:${session.sessionId}`,
      kind: "session",
      name: session.sessionId,
      fingerprint: session.sessionId,
      importable: true,
    }));
    const source = fakeSource("claude-code", sourceDir);
    return {
      ...source,
      label: "Claude Code",
      async listSessions(cwd) {
        expect(cwd).toBe("/work/app");
        return items;
      },
      async readItem(itemId) {
        const session = sessions.find((candidate) => `session:${candidate.sessionId}` === itemId);
        if (!session) throw new Error(`없는 세션: ${itemId}`);
        return { kind: "session", sessionId: session.sessionId, file: session.file };
      },
    };
  }

  it("최신순 목록에서 여러 개를 골라 들여오고 결과를 낸다", async () => {
    const first = await placeCli("11111111-aaaa", "첫 세션");
    const second = await placeCli("22222222-bbbb");
    const source = sessionSource([
      { sessionId: "11111111-aaaa", file: first },
      { sessionId: "22222222-bbbb", file: second },
    ]);
    const { io: flowIo, asked } = io(["1. 11111111, 2. 22222222"]);

    const result = await runImportSessionsFlow(flowIo, deps([source]));

    expect(asked[0]?.multiSelect).toBe(true);
    expect(asked[0]?.options.map((option) => option.label)).toEqual(["1. 11111111", "2. 22222222"]);
    expect(asked[0]?.options[0]?.description).toContain("첫 세션");
    expect(result).toEqual({ migrated: 2, skipped: 0, failed: 0 });
    expect(printed).toContain("들여옴 2 · 건너뜀 0 · 실패 0");
    expect(await records.open("11111111-aaaa", "/work/app")).toBeDefined();

    // 다시 열면 이미 들여옴을 표시한다
    const again = io([undefined]);
    await runImportSessionsFlow(again.io, deps([source]));
    expect(again.asked[0]?.options[0]?.description).toContain("이미 들여옴");
  });

  it("다른 곳에서 옮기는 중이면 들여오지 못했다고 알린다", async () => {
    const file = await placeCli("11111111-aaaa");
    const source = sessionSource([{ sessionId: "11111111-aaaa", file }]);
    const { io: flowIo } = io(["1. 11111111"]);

    const result = await withFileLock(
      join(configDir, "sessions", ".migrate"),
      () => runImportSessionsFlow(flowIo, deps([source], { lockWaitMs: 50 })),
      "테스트",
    );

    expect(result?.locked).toBe(true);
    expect(printed).toContain("다른 곳에서 대화를 옮기는 중이라 이번에는 들여오지 못했습니다. 잠시 뒤 다시 해 주세요");
  });

  it("들여올 세션이 없으면 묻지 않는다", async () => {
    const { io: flowIo, asked } = io([]);
    const result = await runImportSessionsFlow(flowIo, deps([sessionSource([])]));
    expect(asked).toEqual([]);
    expect(result).toBeUndefined();
    expect(printed).toContain("들여올 CLI 세션이 없습니다");
  });

  it("고르기를 취소하면 들여오지 않는다", async () => {
    const file = await placeCli("11111111-aaaa");
    const { io: flowIo } = io([undefined]);
    const result = await runImportSessionsFlow(flowIo, deps([sessionSource([{ sessionId: "11111111-aaaa", file }])]));
    expect(result).toBeUndefined();
    expect(await readFile(file, "utf8")).not.toBe("");
    expect(await records.open("11111111-aaaa", "/work/app")).toBeUndefined();
  });
});

describe("bothChangedDiff", () => {
  it("플러그인 기록의 복사본 이름이 폴더 이름으로 쓸 수 없는 값이면 앱 쪽을 (없음)으로 본다", async () => {
    // 이름 검사가 없으면 읽게 될 자리에 파일을 둔다
    await put(join(store.paths.vendorDir, "..", "escaped", "secret.md"), "밖\n");
    const pluginDir = join(sourceDir, "plugins", "p");
    await put(join(pluginDir, "README.md"), "플러그인\n");
    for (const appFingerprint of ["../escaped", "", ".."]) {
      const lines = await bothChangedDiff({
        store,
        appSettings: settings,
        record: { kind: "plugin", name: "p", source: "a", sourcePath: pluginDir, importedFingerprint: "p@1", appFingerprint },
        payload: { kind: "plugin", name: "p", version: "2", dir: pluginDir, skillDirs: [] },
      });
      expect(lines).toEqual(["  앱: (없음)", "  소스: 파일 1개"]);
    }
  });
});

