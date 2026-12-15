import { appendFile, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrateSdkSessions } from "../src/harness/record/migrate.js";
import { createRecordStore } from "../src/harness/record/store.js";
import type { RecordStore } from "../src/harness/record/store.js";
import type { RecordEntry } from "../src/harness/record/types.js";

const FIXTURES = join(import.meta.dirname, "fixtures", "sdk-sessions");
const CWD = "/work/app";
/** SDK 프로젝트 폴더 이름. 기록 위치는 이 이름이 아니라 메시지의 cwd로 정해짐을 보이려고 다르게 둔다. */
const PROJECT = "-somewhere-else";

let root: string;
let projectsDir: string;
let configDir: string;
let warnings: string[];
let records: RecordStore;

function makeStore(): RecordStore {
  return createRecordStore({ configDir, onWarning: (m) => warnings.push(m), clock: () => new Date(0) });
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

async function readMarks(): Promise<unknown> {
  return JSON.parse(await readFile(join(configDir, "sessions", ".migrated.json"), "utf8"));
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "migrate-"));
  projectsDir = join(root, "projects");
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
    expect(await entriesOf("sdk-1")).toHaveLength(15);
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

  it("항목: id = SDK uuid, 사람·주입 입력, 도구, compact, 생각·첨부는 뺀다", async () => {
    await placeFixture("basic.jsonl", "sdk-1");

    await migrate();

    const entries = await entriesOf("sdk-1");
    expect(entries.slice(0, 9)).toEqual([
      { type: "user", id: "u1", at: "2026-12-01T00:00:01.000Z", text: "안녕, 테스트를 돌려 줘", source: "human" },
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

  it("서브에이전트 메시지는 agentId를 붙여 옮긴다 (agentId 필드, 없으면 parent_tool_use_id)", async () => {
    await placeFixture("sidechain.jsonl", "sdk-2");

    await migrate();

    const entries = await entriesOf("sdk-2");
    const shapes = entries.map((entry) => ({
      type: entry.type,
      id: "id" in entry ? entry.id : undefined,
      agentId: "agentId" in entry ? entry.agentId : undefined,
    }));
    expect(shapes).toEqual([
      { type: "user", id: "m1", agentId: undefined },
      { type: "tool_call", id: "m2", agentId: undefined },
      { type: "assistant", id: "s2:0", agentId: "agent-a1" },
      { type: "tool_call", id: "s2", agentId: "agent-a1" },
      { type: "tool_result", id: "s3", agentId: "agent-a1" },
      { type: "assistant", id: "s4", agentId: "toolu_task" },
      { type: "tool_result", id: "m3", agentId: undefined },
      { type: "assistant", id: "m4", agentId: undefined },
    ]);
  });

  it("도구 결과 글은 앞 4,000자만", async () => {
    const path = await placeFixture("cli.jsonl", "sdk-3");
    const long = "가".repeat(4100);
    await writeFile(
      path,
      `${JSON.stringify({
        type: "user",
        uuid: "x1",
        parentUuid: null,
        cwd: CWD,
        entrypoint: "sdk-ts",
        isSidechain: false,
        sessionId: "fixture",
        timestamp: "2026-12-05T00:00:00.000Z",
        message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: long }] },
      })}\n`,
    );

    await migrate();

    const [entry] = await entriesOf("sdk-3");
    expect(entry?.type === "tool_result" ? Array.from(entry.text).length : 0).toBe(4000);
  });
});

describe("이어 붙이기와 표시 파일", () => {
  const NEW_LINE = JSON.stringify({
    type: "assistant",
    uuid: "a9",
    parentUuid: "u7",
    cwd: CWD,
    entrypoint: "sdk-ts",
    isSidechain: false,
    sessionId: "fixture",
    timestamp: "2026-12-06T00:00:00.000Z",
    message: { role: "assistant", content: [{ type: "text", text: "이어서" }] },
  });

  it("표시 파일에 옮긴 세션의 마지막 uuid를 적는다", async () => {
    await placeFixture("basic.jsonl", "sdk-1");
    await placeFixture("sidechain.jsonl", "sdk-2");

    await migrate();

    expect(await readMarks()).toEqual({ files: { "sdk-1": { lastUuid: "u7" }, "sdk-2": { lastUuid: "m4" } } });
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
    expect(await readMarks()).toEqual({ files: { "sdk-1": { lastUuid: "a9" } } });
    const record = await records.open("sdk-1", CWD);
    expect(record?.header.sessionId).toBe("sdk-1");
    expect(record?.title).toBe("테스트 돌리기");
  });

  it("새 줄이 없으면 이어 붙이지 않고 건너뛴 것으로 센다", async () => {
    await placeFixture("basic.jsonl", "sdk-1");
    await migrate();

    expect(await migrate()).toEqual({ migrated: 0, skipped: 1, failed: 0 });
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
    expect(await readMarks()).toEqual({ files: { "sdk-1": { lastUuid: "u7" } } });
  });

  it("깨진 파일 하나는 failed로 세고 나머지는 옮기며, 표시 파일에 적지 않는다", async () => {
    await placeFixture("broken.jsonl", "sdk-bad");
    await placeFixture("basic.jsonl", "sdk-1");

    const result = await migrate();

    expect(result).toEqual({ migrated: 1, skipped: 0, failed: 1 });
    expect(warnings.some((m) => m.includes("sdk-bad"))).toBe(true);
    expect(await records.open("sdk-bad", CWD)).toBeUndefined();
    expect(await readMarks()).toEqual({ files: { "sdk-1": { lastUuid: "u7" } } });
  });

  it("표시 파일이 깨졌으면 경고하고 빈 것으로 시작하되, 이미 옮긴 세션은 중복되지 않는다", async () => {
    await placeFixture("basic.jsonl", "sdk-1");
    await migrate();
    await writeFile(join(configDir, "sessions", ".migrated.json"), "{ 깨짐");

    const result = await migrate();

    expect(result).toEqual({ migrated: 0, skipped: 1, failed: 0 });
    expect(warnings.some((m) => m.includes(".migrated.json"))).toBe(true);
    expect(await entriesOf("sdk-1")).toHaveLength(15);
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
    await expect(readFile(join(configDir, "sessions", ".migrated.json"), "utf8")).rejects.toThrow();
  });

  it("SDK 프로젝트 폴더가 없으면 아무것도 하지 않는다", async () => {
    expect(await migrate()).toEqual({ migrated: 0, skipped: 0, failed: 0 });
  });
});
