import { appendFile, chmod, copyFile, mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { migrateSdkSessions } from "../src/harness/record/migrate.js";
import { createRecordStore } from "../src/harness/record/store.js";
import type { RecordStore } from "../src/harness/record/store.js";
import type { RecordEntry } from "../src/harness/record/types.js";
import { buildSegment } from "../src/persona/memory/segment.js";
import { historyLines } from "../src/sessionHistory.js";

const FIXTURES = join(import.meta.dirname, "fixtures", "sdk-sessions");
const CWD = "/work/app";
/** SDK 프로젝트 폴더 이름. 기록 위치는 이 이름이 아니라 메시지의 cwd로 정해짐을 보이려고 다르게 둔다. */
const PROJECT = "-somewhere-else";
/** basic.jsonl을 옮긴 항목 수(제목 포함) */
const BASIC_ENTRY_COUNT = 17;

let root: string;
/** SDK 설정 폴더 자리(`~/.claude`). 옛 경로 비교 때 CLAUDE_CONFIG_DIR로 가리킨다. */
let claudeDir: string;
let projectsDir: string;
let configDir: string;
let warnings: string[];
let records: RecordStore;

function makeStore(): RecordStore {
  return createRecordStore({ configDir, onWarning: (m) => warnings.push(m) });
}

async function placeFixture(fixture: string, sessionId: string, project = PROJECT): Promise<string> {
  const dir = join(projectsDir, project);
  await mkdir(dir, { recursive: true });
  const target = join(dir, `${sessionId}.jsonl`);
  await copyFile(join(FIXTURES, fixture), target);
  return target;
}

function migrate(findPersona: (sessionId: string) => Promise<string | undefined> = async () => undefined) {
  return migrateSdkSessions({
    claudeProjectsDir: projectsDir,
    configDir,
    records,
    findPersona,
    onWarning: (m) => warnings.push(m),
    lockWaitMs: 50,
  });
}

async function entriesOf(sessionId: string): Promise<RecordEntry[]> {
  const record = await records.open(sessionId, CWD);
  if (record === undefined) {
    throw new Error(`기록 없음: ${sessionId}`);
  }
  return record.entries;
}

function idsOf(entries: RecordEntry[]): (string | undefined)[] {
  return entries.map((entry) => ("id" in entry ? entry.id : undefined));
}

const marksPath = () => join(configDir, "sessions", ".migrated.json");

async function readRawMarks(): Promise<{ files: Record<string, Record<string, unknown>>; owners?: unknown }> {
  return JSON.parse(await readFile(marksPath(), "utf8")) as { files: Record<string, Record<string, unknown>>; owners?: unknown };
}

/** 표시 파일의 옮긴 위치(마지막 uuid·항목 id)만. 캐시 값(SDK 파일 크기·시각 등)은 뺀다 */
async function readMarks(): Promise<unknown> {
  const raw = await readRawMarks();
  const files = Object.fromEntries(
    Object.entries(raw.files).map(([sessionId, mark]) => [
      sessionId,
      mark.lastEntryId === undefined ? { lastUuid: mark.lastUuid } : { lastUuid: mark.lastUuid, lastEntryId: mark.lastEntryId },
    ]),
  );
  return { files };
}

function sdkLine(uuid: string, extra: Record<string, unknown>): string {
  return JSON.stringify({
    uuid,
    cwd: CWD,
    entrypoint: "sdk-ts",
    isSidechain: false,
    sessionId: "fixture",
    timestamp: "2026-12-06T00:00:00.000Z",
    ...extra,
  });
}

const NEW_LINE = sdkLine("a9", {
  type: "assistant",
  parentUuid: "a6",
  message: { role: "assistant", content: [{ type: "text", text: "이어서" }] },
});

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "migrate-"));
  claudeDir = join(root, "claude");
  projectsDir = join(claudeDir, "projects");
  configDir = join(root, "config");
  warnings = [];
  records = makeStore();
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("옮길 파일 고르기", () => {
  it("entrypoint가 sdk-ts인 파일만 옮기고 cli는 건너뛴다", async () => {
    await placeFixture("basic.jsonl", "sdk-1");
    await placeFixture("cli.jsonl", "cli-1");

    const result = await migrate();

    expect(result).toEqual({ migrated: 1, skipped: 0, failed: 0 });
    expect(await records.open("sdk-1", CWD)).toBeDefined();
    expect(await records.open("cli-1", CWD)).toBeUndefined();
  });

  it("프로젝트 폴더 바로 아래 파일만 본다 (서브에이전트 폴더는 보지 않음)", async () => {
    await placeFixture("basic.jsonl", "agent-x", join(PROJECT, "sdk-1", "subagents"));

    expect(await migrate()).toEqual({ migrated: 0, skipped: 0, failed: 0 });
  });

  it("하네스 기록이 이미 있는 SDK 세션(findBySdkSessionId)은 건너뛴다", async () => {
    await placeFixture("basic.jsonl", "sdk-1");
    const writer = records.create({
      type: "header",
      version: 1,
      sessionId: "harness-1",
      cwd: CWD,
      createdAt: "2026-12-15T00:00:00.000Z",
      runner: { id: "claude-sdk", state: { sdkSessionId: "sdk-1" } },
    });
    await writer.flush();

    expect(await migrate()).toEqual({ migrated: 0, skipped: 1, failed: 0 });
    expect(await records.open("sdk-1", CWD)).toBeUndefined();
  });

  it("두 번 돌리면 두 번째는 0개", async () => {
    await placeFixture("basic.jsonl", "sdk-1");
    await migrate();

    const second = await migrate();

    expect(second.migrated).toBe(0);
    expect(second.failed).toBe(0);
    expect(await entriesOf("sdk-1")).toHaveLength(BASIC_ENTRY_COUNT);
  });

  it("SDK 파일은 고치지 않는다", async () => {
    const path = await placeFixture("basic.jsonl", "sdk-1");
    const before = await readFile(path, "utf8");

    await migrate();

    expect(await readFile(path, "utf8")).toBe(before);
  });
});

describe("옮긴 기록의 모양", () => {
  it("머리: 세션 id = SDK 세션 id, runner·migratedFrom, cwd는 메시지의 cwd, 첫 시각, 인격", async () => {
    await placeFixture("basic.jsonl", "sdk-1");

    await migrate(async (sessionId) => (sessionId === "sdk-1" ? "유리" : undefined));

    const record = await records.open("sdk-1", CWD);
    expect(record?.header).toEqual({
      type: "header",
      version: 1,
      sessionId: "sdk-1",
      cwd: CWD,
      createdAt: "2026-12-01T00:00:00.000Z",
      persona: "유리",
      runner: { id: "claude-sdk", state: { sdkSessionId: "sdk-1" } },
      migratedFrom: "claude-sdk",
    });
    expect(record?.title).toBe("테스트 돌리기");
  });

  it("인격을 찾지 못하면 머리에 persona를 넣지 않는다", async () => {
    await placeFixture("basic.jsonl", "sdk-1");

    await migrate();

    const record = await records.open("sdk-1", CWD);
    expect(record?.header.persona).toBeUndefined();
  });

  it("항목: id = SDK uuid, 사람·주입 입력, 도구, compact, 첨부는 빼고 생각만 있는 줄의 uuid는 직전 항목의 aliases", async () => {
    await placeFixture("basic.jsonl", "sdk-1");

    await migrate();

    const entries = await entriesOf("sdk-1");
    expect(entries.slice(0, 9)).toEqual([
      {
        type: "user",
        id: "u1",
        at: "2026-12-01T00:00:01.000Z",
        text: "안녕, 테스트를 돌려 줘",
        source: "human",
        aliases: ["a1"],
      },
      { type: "assistant", id: "a2", at: "2026-12-01T00:00:03.000Z", text: "네, 돌릴게요." },
      {
        type: "tool_call",
        id: "a3",
        at: "2026-12-01T00:00:04.000Z",
        toolUseId: "toolu_1",
        name: "Bash",
        input: { command: "npm test" },
      },
      { type: "tool_result", id: "u2", at: "2026-12-01T00:00:05.000Z", toolUseId: "toolu_1", isError: false, text: "통과 3개" },
      {
        type: "user",
        id: "u3",
        at: "2026-12-01T00:00:07.000Z",
        text: "<system-reminder>메타</system-reminder>",
        source: "injected",
      },
      {
        type: "user",
        id: "u4",
        at: "2026-12-01T00:00:08.000Z",
        text: "<task-notification>끝</task-notification>",
        source: "injected",
      },
      { type: "compact", id: "c1", at: "2026-12-01T00:00:09.000Z", trigger: "auto", preTokens: 1000, postTokens: 200 },
      { type: "user", id: "u5", at: "2026-12-01T00:00:10.000Z", text: "요약입니다", source: "injected" },
      { type: "user", id: "u6", at: "2026-12-01T00:00:11.000Z", text: "고마워", source: "human" },
    ]);
    expect(entries.at(-1)).toEqual({ type: "title", title: "테스트 돌리기" });
  });

  it("isVisibleInTranscriptOnly 입력은 injected, 한 줄의 text 블록 여럿은 빈 줄로 잇는다", async () => {
    await placeFixture("basic.jsonl", "sdk-1");

    await migrate();

    const entries = await entriesOf("sdk-1");
    expect(entries.slice(14, 16)).toEqual([
      { type: "user", id: "u8", at: "2026-12-01T00:00:14.000Z", text: "화면에만 보이는 글", source: "injected" },
      { type: "assistant", id: "a5", at: "2026-12-01T00:00:17.000Z", text: "하나\n\n둘", aliases: ["a6"] },
    ]);
  });

  it("SDK 줄 하나가 여러 항목이 되면 uuid는 마지막 항목에, 앞 항목은 <uuid>:<순번>", async () => {
    await placeFixture("basic.jsonl", "sdk-1");

    await migrate();

    const entries = await entriesOf("sdk-1");
    expect(idsOf(entries.slice(9, 14))).toEqual(["a4:0", "a4:1", "a4", "u7:0", "u7"]);
    expect(entries.slice(9, 14)).toMatchObject([
      { type: "assistant", text: "첫째" },
      { type: "tool_call", toolUseId: "toolu_2", name: "Read" },
      { type: "tool_call", toolUseId: "toolu_3", name: "Read" },
      { type: "tool_result", toolUseId: "toolu_2", isError: false, text: "a 내용" },
      { type: "tool_result", toolUseId: "toolu_3", isError: true, text: "없음" },
    ]);
  });

  it("queued_command 첨부는 전달된 것만 user 항목(id = source_uuid, 줄 uuid는 aliases), 메타·origin이면 injected", async () => {
    await placeFixture("queued.jsonl", "sdk-q");

    await migrate();

    const at = (n: number) => `2026-12-08T00:00:${String(n).padStart(2, "0")}.000Z`;
    expect(await entriesOf("sdk-q")).toEqual([
      { type: "user", id: "k1", at: at(1), text: "시작", source: "human" },
      // 뒤따르는 첫 메시지가 응답(k4) → 전달됨
      { type: "user", id: "k2-src", at: at(2), text: "이것도 해 줘", source: "human", aliases: ["k2"] },
      { type: "user", id: "k3", at: at(3), text: "작업 알림", source: "injected" },
      // k5(같은 source_uuid 중복)와 k6(뒤따르는 첫 메시지가 사람 입력 → 전달 안 됨)은 aliases로
      { type: "assistant", id: "k4", at: at(4), text: "네", aliases: ["k5", "k6"] },
      { type: "user", id: "k7", at: at(7), text: "다음 질문", source: "human" },
      // absorbed_mid_turn(commandUuid) → 전달됨
      { type: "user", id: "k9-src", at: at(9), text: "흡수됨", source: "human", aliases: ["k9"] },
      { type: "user", id: "k10", at: at(10), text: "또 질문", source: "human" },
      // absorbed_mid_turn(deliveryId) → 전달됨
      { type: "user", id: "k11", at: at(11), text: "배달됨", source: "human" },
      { type: "user", id: "k12", at: at(12), text: "마지막 질문", source: "human" },
      { type: "assistant", id: "k13", at: at(13), text: "끝" },
      // 뒤에 메시지가 없는 끝의 첨부 → 전달된 것으로 본다
      { type: "user", id: "k14", at: at(14), text: "끝에 남음", source: "human" },
    ]);
  });

  it("서브에이전트 메시지는 agentId를 붙여 옮기고(없으면 sidechain), Agent 도구 호출·결과는 옮기지 않는다", async () => {
    await placeFixture("sidechain.jsonl", "sdk-2");

    await migrate();

    const entries = await entriesOf("sdk-2");
    const shapes = entries.map((entry) => ({
      type: entry.type,
      id: "id" in entry ? entry.id : undefined,
      agentId: "agentId" in entry ? entry.agentId : undefined,
      aliases: "aliases" in entry ? entry.aliases : undefined,
    }));
    expect(shapes).toEqual([
      { type: "user", id: "m1", agentId: undefined, aliases: ["m2"] },
      { type: "assistant", id: "s2:0", agentId: "agent-a1", aliases: undefined },
      { type: "tool_call", id: "s2", agentId: "agent-a1", aliases: undefined },
      { type: "tool_result", id: "s3", agentId: "agent-a1", aliases: undefined },
      { type: "assistant", id: "s4", agentId: "sidechain", aliases: ["m3"] },
      { type: "assistant", id: "m4", agentId: undefined, aliases: undefined },
    ]);
  });

  it("도구 결과 글은 앞 4,000자만", async () => {
    const path = await placeFixture("cli.jsonl", "sdk-3");
    const long = "가".repeat(4100);
    const content = [{ type: "tool_result", tool_use_id: "t", content: long }];
    await writeFile(path, `${sdkLine("x1", { type: "user", message: { role: "user", content } })}\n`);

    await migrate();

    const [entry] = await entriesOf("sdk-3");
    expect(entry?.type === "tool_result" ? Array.from(entry.text).length : 0).toBe(4000);
  });
});

describe("깨진 줄", () => {
  it("마지막 줄이 깨졌으면 쓰는 중으로 보고 그 앞까지만 옮긴다 (경고 없음)", async () => {
    await placeFixture("broken-tail.jsonl", "sdk-tail");

    const result = await migrate();

    expect(result).toEqual({ migrated: 1, skipped: 0, failed: 0 });
    expect(warnings).toEqual([]);
    expect(idsOf(await entriesOf("sdk-tail"))).toEqual(["b1"]);
    expect(await readMarks()).toEqual({ files: { "sdk-tail": { lastUuid: "b1", lastEntryId: "b1" } } });
  });

  it("중간 줄이 깨졌으면 건너뛰고 파일당 경고 한 번", async () => {
    await placeFixture("broken-middle.jsonl", "sdk-mid");

    const result = await migrate();

    expect(result).toEqual({ migrated: 1, skipped: 0, failed: 0 });
    expect(warnings.filter((m) => m.includes("sdk-mid"))).toHaveLength(1);
    expect(idsOf(await entriesOf("sdk-mid"))).toEqual(["b1", "b3"]);
  });

  it("이어 붙일 때도 끝의 깨진 줄은 다음에 다시 본다", async () => {
    const path = await placeFixture("basic.jsonl", "sdk-1");
    await migrate();
    await appendFile(path, `${NEW_LINE}\n{"type":"assistant","uuid":"a10", 반쯤`);

    expect(await migrate()).toEqual({ migrated: 1, skipped: 0, failed: 0 });
    expect(warnings).toEqual([]);
    expect(await readMarks()).toEqual({ files: { "sdk-1": { lastUuid: "a9", lastEntryId: "a9" } } });
  });
});

describe("이어 붙이기와 표시 파일", () => {
  it("표시 파일에 옮긴 세션의 마지막 uuid와 옮기기가 마지막으로 쓴 항목 id를 적는다", async () => {
    await placeFixture("basic.jsonl", "sdk-1");
    await placeFixture("sidechain.jsonl", "sdk-2");

    await migrate();

    expect(await readMarks()).toEqual({
      files: { "sdk-1": { lastUuid: "a6", lastEntryId: "a5" }, "sdk-2": { lastUuid: "m4", lastEntryId: "m4" } },
    });
  });

  it("세션 하나를 옮길 때마다 표시를 바로 써서, 다음 파일 도중에 멈춰도 앞 세션 표시가 남는다", async () => {
    await placeFixture("basic.jsonl", "sdk-1");
    await placeFixture("sidechain.jsonl", "sdk-2");
    const asked: string[] = [];
    let release: () => void = () => undefined;
    const stuck = new Promise<undefined>((resolve) => {
      release = () => resolve(undefined);
    });
    // 두 번째로 옮기는 세션에서 멈춘다(앱이 그 사이에 끝나는 경우)
    const running = migrate(async (sessionId) => {
      asked.push(sessionId);
      return asked.length === 1 ? undefined : stuck;
    });

    await vi.waitFor(async () => {
      expect(asked).toHaveLength(2);
      const marks = await readMarks();
      expect(Object.keys((marks as { files: Record<string, unknown> }).files)).toEqual([asked[0]]);
    });
    release();
    await running;
  });

  it("옮긴 뒤 SDK 파일에 줄이 늘면 새 줄만 이어 붙인다", async () => {
    const path = await placeFixture("basic.jsonl", "sdk-1");
    await migrate();
    await appendFile(path, `${NEW_LINE}\n`);

    const result = await migrate();

    expect(result).toEqual({ migrated: 1, skipped: 0, failed: 0 });
    const entries = await entriesOf("sdk-1");
    const contentIds = idsOf(entries).filter((id) => id !== undefined);
    expect(contentIds.filter((id) => id === "u1")).toHaveLength(1);
    expect(contentIds.at(-1)).toBe("a9");
    expect(await readMarks()).toEqual({ files: { "sdk-1": { lastUuid: "a9", lastEntryId: "a9" } } });
    const record = await records.open("sdk-1", CWD);
    expect(record?.header.sessionId).toBe("sdk-1");
    expect(record?.title).toBe("테스트 돌리기");
  });

  it("기록은 한 번에 쓴다: 새로 옮기면 writeWhole, 이어 붙이면 appendWhole을 한 번씩 부르고 줄 단위 writer는 쓰지 않는다", async () => {
    const path = await placeFixture("basic.jsonl", "sdk-1");
    const writeWhole = vi.spyOn(records, "writeWhole");
    const appendWhole = vi.spyOn(records, "appendWhole");
    const create = vi.spyOn(records, "create");
    const reopen = vi.spyOn(records, "reopen");
    await migrate();
    expect(writeWhole).toHaveBeenCalledTimes(1);
    expect(writeWhole.mock.calls[0]?.[1]).toHaveLength(BASIC_ENTRY_COUNT);

    await appendFile(path, `${NEW_LINE}\n`);
    await migrate();
    expect(appendWhole).toHaveBeenCalledTimes(1);
    expect(create).not.toHaveBeenCalled();
    expect(reopen).not.toHaveBeenCalled();
  });

  it("새 줄이 없으면 이어 붙이지 않고 건너뛴 것으로 센다", async () => {
    await placeFixture("basic.jsonl", "sdk-1");
    await migrate();

    expect(await migrate()).toEqual({ migrated: 0, skipped: 1, failed: 0 });
  });

  it("하네스가 옮긴 기록을 이어 쓰기 시작했으면(주인이 바뀜) SDK 줄을 이어 붙이지 않는다", async () => {
    const path = await placeFixture("basic.jsonl", "sdk-1");
    await migrate();
    const record = await records.open("sdk-1", CWD);
    if (record === undefined) throw new Error("기록 없음");
    const writer = records.reopen(record.header);
    writer.append({ type: "user", id: "harness-1", at: "2026-12-15T00:00:00.000Z", text: "하네스 입력", source: "human" });
    await writer.flush();
    await appendFile(path, `${NEW_LINE}\n`);

    const result = await migrate();

    expect(result).toEqual({ migrated: 0, skipped: 1, failed: 0 });
    expect(idsOf(await entriesOf("sdk-1"))).not.toContain("a9");
    expect(await readMarks()).toEqual({ files: { "sdk-1": { lastUuid: "a6", lastEntryId: "a5" } } });
  });

  it("하네스가 runner_state를 쓴 기록도 하네스가 주인이다", async () => {
    const path = await placeFixture("basic.jsonl", "sdk-1");
    await migrate();
    const record = await records.open("sdk-1", CWD);
    if (record === undefined) throw new Error("기록 없음");
    const writer = records.reopen(record.header);
    writer.append({ type: "runner_state", state: { sdkSessionId: "sdk-1" } });
    await writer.flush();
    await appendFile(path, `${NEW_LINE}\n`);

    expect(await migrate()).toEqual({ migrated: 0, skipped: 1, failed: 0 });
    expect(idsOf(await entriesOf("sdk-1"))).not.toContain("a9");
  });

  it("표시된 세션의 기록 파일이 없어졌으면 표시를 지우고 새로 옮긴다", async () => {
    await placeFixture("basic.jsonl", "sdk-1");
    await migrate();
    await rm(join(configDir, "sessions", "-work-app", "sdk-1.jsonl"));

    expect(await migrate()).toEqual({ migrated: 1, skipped: 0, failed: 0 });
    expect(await entriesOf("sdk-1")).toHaveLength(BASIC_ENTRY_COUNT);
    expect(await readMarks()).toEqual({ files: { "sdk-1": { lastUuid: "a6", lastEntryId: "a5" } } });
  });

  it("표시 파일의 마지막 uuid가 SDK 파일에 없으면 실패로 세고 기록은 그대로 둔다", async () => {
    const path = await placeFixture("basic.jsonl", "sdk-1");
    await migrate();
    const recordPath = join(configDir, "sessions", "-work-app", "sdk-1.jsonl");
    const recordBefore = await readFile(recordPath, "utf8");
    await writeFile(path, `${NEW_LINE.replace('"uuid":"a9"', '"uuid":"other"')}\n`);

    const result = await migrate();

    expect(result).toEqual({ migrated: 0, skipped: 0, failed: 1 });
    expect(warnings.some((m) => m.includes("sdk-1"))).toBe(true);
    expect(await readFile(recordPath, "utf8")).toBe(recordBefore);
    expect(await readMarks()).toEqual({ files: { "sdk-1": { lastUuid: "a6", lastEntryId: "a5" } } });
  });

  it("표시 파일이 깨졌으면 경고하고 빈 것으로 시작하되, 이미 옮긴 세션은 중복되지 않는다", async () => {
    await placeFixture("basic.jsonl", "sdk-1");
    await migrate();
    await writeFile(marksPath(), "{ 깨짐");

    const result = await migrate();

    expect(result).toEqual({ migrated: 0, skipped: 1, failed: 0 });
    expect(warnings.some((m) => m.includes(".migrated.json"))).toBe(true);
    expect(await entriesOf("sdk-1")).toHaveLength(BASIC_ENTRY_COUNT);
    expect(await readMarks()).toEqual({ files: {} });
  });

  it("하네스 기록을 쓰지 못하면 실패로 세고 표시하지 않는다", async () => {
    await placeFixture("basic.jsonl", "sdk-1");
    await mkdir(join(configDir, "sessions"), { recursive: true });
    // 프로젝트 폴더 자리에 파일을 두어 기록 쓰기를 막는다
    await writeFile(join(configDir, "sessions", "-work-app"), "");

    const result = await migrate();

    expect(result).toEqual({ migrated: 0, skipped: 0, failed: 1 });
    expect(warnings.some((m) => m.includes("sdk-1"))).toBe(true);
    await expect(readFile(marksPath(), "utf8")).rejects.toThrow();
  });

  it("SDK 프로젝트 폴더가 없으면 아무것도 하지 않는다", async () => {
    expect(await migrate()).toEqual({ migrated: 0, skipped: 0, failed: 0 });
  });
});

describe("시작 때 다시 읽기 줄이기 (표시 파일의 캐시)", () => {
  it("옮긴 SDK 파일의 크기·수정 시각이 그대로면 다시 읽지 않는다", async () => {
    const path = await placeFixture("basic.jsonl", "sdk-1");
    await migrate();
    expect((await readRawMarks()).files["sdk-1"]).toMatchObject({ cwd: CWD, sdkSize: expect.any(Number), sdkMtimeMs: expect.any(Number) });
    // 읽으면 실패하도록 막는다(권한 변경은 크기·수정 시각을 바꾸지 않는다)
    await chmod(path, 0o000);

    expect(await migrate()).toEqual({ migrated: 0, skipped: 1, failed: 0 });
    expect(warnings).toEqual([]);
    await chmod(path, 0o644);
  });

  it("하네스가 주인이 된 세션은 표시해 두고, 다음엔 SDK 파일이 늘어도 읽지 않는다", async () => {
    const path = await placeFixture("basic.jsonl", "sdk-1");
    await migrate();
    const record = await records.open("sdk-1", CWD);
    if (record === undefined) throw new Error("기록 없음");
    const writer = records.reopen(record.header);
    writer.append({ type: "runner_state", state: { sdkSessionId: "sdk-1" } });
    await writer.flush();
    await appendFile(path, `${NEW_LINE}\n`);
    expect(await migrate()).toEqual({ migrated: 0, skipped: 1, failed: 0 });
    expect((await readRawMarks()).files["sdk-1"]).toMatchObject({ harnessOwned: true });

    await appendFile(path, `${NEW_LINE.replace('"uuid":"a9"', '"uuid":"a10"')}\n`);
    await chmod(path, 0o000);
    expect(await migrate()).toEqual({ migrated: 0, skipped: 1, failed: 0 });
    expect(warnings).toEqual([]);
    await chmod(path, 0o644);
  });

  it("하네스 기록의 SDK 세션 id 목록을 표시 파일에 두고 다음 시작에 넘긴다", async () => {
    await placeFixture("basic.jsonl", "sdk-1");
    await migrate();
    const owners = (await readRawMarks()).owners;
    expect(owners).toBeDefined();
    const scan = vi.spyOn(records, "findBySdkSessionId");
    await migrate();
    expect(scan).toHaveBeenCalledWith(owners);
  });
});

describe("옮기기 잠금", () => {
  const lockPath = () => join(configDir, "sessions", ".migrate.lock");

  it("다른 옮기기가 잠금을 쥐고 있으면 이번엔 옮기지 않고 경고한다", async () => {
    await placeFixture("basic.jsonl", "sdk-1");
    await mkdir(lockPath(), { recursive: true });

    expect(await migrate()).toEqual({ migrated: 0, skipped: 0, failed: 0, locked: true });
    expect(warnings.some((m) => m.includes("옮기지 않았어요"))).toBe(true);
    expect(await records.open("sdk-1", CWD)).toBeUndefined();
  });

  it("세션 하나를 처리할 때마다 잠금을 갱신해 오래 걸려도 다른 쪽이 낡은 잠금으로 보지 않는다", async () => {
    await placeFixture("basic.jsonl", "sdk-1");
    await placeFixture("sidechain.jsonl", "sdk-2");
    const lockAges: number[] = [];
    let calls = 0;

    await migrate(async () => {
      calls++;
      if (calls === 1) {
        // 첫 세션이 오래 걸린 것처럼 잠금을 낡게 만든다
        const old = new Date(Date.now() - 60_000);
        await utimes(lockPath(), old, old);
      } else {
        lockAges.push(Date.now() - (await stat(lockPath())).mtimeMs);
      }
      return undefined;
    });

    expect(calls).toBe(2);
    expect(lockAges[0]).toBeLessThan(10_000);
  });

  it("10초 넘은 잠금은 치우고 옮긴 뒤 잠금을 푼다", async () => {
    await placeFixture("basic.jsonl", "sdk-1");
    await mkdir(lockPath(), { recursive: true });
    const old = new Date(Date.now() - 60_000);
    await utimes(lockPath(), old, old);

    expect(await migrate()).toEqual({ migrated: 1, skipped: 0, failed: 0 });
    // 잠금을 풀었으면 다시 만들 수 있다
    await expect(mkdir(lockPath())).resolves.toBeUndefined();
  });
});

/**
 * 옛 경로(SDK getSessionMessages → 화면 줄)와 같은 결과. 옛 경로를 지우기 전에 그 출력을 고정해 두었다.
 */
describe("옛 경로(SDK getSessionMessages)와 같은 결과", () => {
  const SESSION_ID = "22222222-2222-4222-8222-222222222222";
  const SPEAKER = "유리";

  async function migratedAndOld(fixture: string) {
    await placeFixture(fixture, SESSION_ID, "-work-app");
    await migrate();
    return { entries: await entriesOf(SESSION_ID) };
  }

  const plainLines = (entries: RecordEntry[]): string[] => historyLines(entries).map((line) => stripVTControlCharacters(line));

  it("압축 없는 대화: 이전 대화 줄이 같다", async () => {
    const { entries } = await migratedAndOld("plain.jsonl");

    expect(plainLines(entries)).toEqual([
      "> 첫 질문", "", "답을 찾을게요.", "", "⏺ Bash(ls)", "", "파일을 읽어요", "", "⏺ Read(a.ts)", "", "끝났어요", "",
      "> 고마워", "", "천만에요",
    ]);
  });

  it("queued_command: 전달된 것만 보이는 이전 대화 줄이 옛 경로와 같다", async () => {
    const { entries } = await migratedAndOld("queued.jsonl");

    expect(plainLines(entries)).toEqual([
      "> 시작", "", "> 이것도 해 줘", "", "네", "", "> 다음 질문", "", "> 흡수됨", "", "> 또 질문", "", "> 배달됨", "",
      "> 마지막 질문", "", "끝", "", "> 끝에 남음",
    ]);
  });

  it("압축 없는 대화: 옛 커서(SDK uuid)로 나눈 기억 구간이 옛 규칙과 같다", async () => {
    const { entries } = await migratedAndOld("plain.jsonl");
    const all = [
      "사용자: 첫 질문",
      "유리: 답을 찾을게요.",
      "⏺ Bash (성공)",
      "유리: 파일을 읽어요",
      "⏺ Read (실패)",
      "유리: 끝났어요",
      "사용자: 고마워",
      "유리: 천만에요",
    ];
    // 옛 규칙: 커서 메시지 다음부터, 맥락은 그 앞의 마지막 사용자 입력 2개부터(도구 제외)
    const firstTwo = ["사용자: 첫 질문", "유리: 답을 찾을게요."];
    const expected: { cursor: string | null; lines: string[]; context: string[] }[] = [
      { cursor: null, lines: all, context: [] },
      { cursor: "p2", lines: all.slice(1), context: ["사용자: 첫 질문"] },
      { cursor: "p4", lines: all.slice(3), context: firstTwo },
      { cursor: "p5", lines: all.slice(3), context: firstTwo },
      { cursor: "p6", lines: all.slice(5), context: [...firstTwo, "유리: 파일을 읽어요"] },
      { cursor: "p12", lines: all.slice(7), context: [...firstTwo, "유리: 파일을 읽어요", "유리: 끝났어요", "사용자: 고마워"] },
    ];
    for (const { cursor, lines, context } of expected) {
      const segment = buildSegment(entries, cursor, SPEAKER);
      expect({ cursor, lines: segment?.lines, context: segment?.context, lastId: segment?.lastId }).toEqual({
        cursor,
        lines,
        context,
        lastId: "p13",
      });
    }
    expect(buildSegment(entries, "p13", SPEAKER)).toBeUndefined();
  });

  it("압축 있는 대화: 옛 경로는 압축 뒤만, 옮긴 기록은 파일 순서로 전부 보인다", async () => {
    const { entries } = await migratedAndOld("basic.jsonl");

    // 옛 경로가 보이던 압축 뒤 부분
    const oldLines = ["> 고마워", "", "첫째", "", "⏺ Read(a.ts)", "", "⏺ Read(b.ts)", "", "하나", "", "둘"];
    const newLines = plainLines(entries);
    // 압축 뒤 부분은 같다
    expect(newLines.slice(-oldLines.length)).toEqual(oldLines);
    // 앞에 압축 전 내용이 더 있다 (빈 줄로 이어짐)
    const before = newLines.slice(0, -oldLines.length);
    expect(before[0]).toBe("> 안녕, 테스트를 돌려 줘");
    expect(before.at(-1)).toBe("");
  });

  it("압축 있는 대화: 한 줄의 text 블록 여럿은 기억 구간에서 한 줄로 합쳐진다 (옛 규칙은 블록마다 한 줄)", async () => {
    const { entries } = await migratedAndOld("basic.jsonl");

    // 옛 규칙이면 ["유리: 하나", "유리: 둘"]
    expect(buildSegment(entries, "u7", SPEAKER)?.lines).toEqual(["유리: 하나 둘"]);
  });
});
