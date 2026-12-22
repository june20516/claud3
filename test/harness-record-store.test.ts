import { appendFile, chmod, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createRecordStore } from "../src/harness/record/store.js";
import { projectKey } from "../src/harness/record/types.js";
import type { RecordEntry, RecordHeader } from "../src/harness/record/types.js";

const CWD = "/work/app";
let dir: string;
let warnings: string[];

function makeStore() {
  return createRecordStore({ configDir: dir, onWarning: (m) => warnings.push(m) });
}

function headerOf(sessionId: string, extra: Partial<RecordHeader> = {}): RecordHeader {
  return { type: "header", version: 1, sessionId, cwd: CWD, createdAt: "2026-12-15T00:00:00.000Z", runner: { id: "claude-sdk" }, ...extra };
}

function userEntry(id: string, text: string): RecordEntry {
  return { type: "user", id, at: "t", text, source: "human" };
}

function pathOf(sessionId: string): string {
  return join(dir, "sessions", projectKey(CWD), `${sessionId}.jsonl`);
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "record-"));
  warnings = [];
});

afterEach(async () => {
  await chmod(dir, 0o755);
  await rm(dir, { recursive: true, force: true });
});

describe("기록 쓰기와 열기", () => {
  it("pathOf는 그 세션의 기록 파일 경로를 돌려준다(파일이 없어도)", async () => {
    const store = makeStore();
    expect(store.pathOf("s9", CWD)).toBe(pathOf("s9"));
    const writer = store.create(headerOf("s9"));
    writer.append(userEntry("1", "안녕"));
    await writer.flush();
    expect(await readFile(store.pathOf("s9", CWD), "utf8")).toContain("안녕");
  });

  it("쓴 항목을 그대로 읽고 title은 마지막 값이다", async () => {
    const store = makeStore();
    const writer = store.create(headerOf("s1", { persona: "유리" }));
    const assistant: RecordEntry = { type: "assistant", id: "2", at: "t", text: "네" };
    writer.append(userEntry("1", "안녕"));
    writer.append(assistant);
    writer.append({ type: "title", title: "첫 제목" });
    writer.append({ type: "title", title: "나중 제목" });
    writer.append({ type: "runner_state", state: { sdkSessionId: "a" } });
    writer.append({ type: "runner_state", state: { sdkSessionId: "b" } });
    await writer.flush();

    const record = await store.open("s1", CWD);
    expect(record?.header.persona).toBe("유리");
    expect(record?.entries[0]).toEqual(userEntry("1", "안녕"));
    expect(record?.entries[1]).toEqual(assistant);
    expect(record?.title).toBe("나중 제목");
    expect(record?.runnerState).toEqual({ sdkSessionId: "b" });
    expect(warnings).toEqual([]);
  });

  it("reopen은 머리를 다시 쓰지 않고 있는 기록 뒤에 이어 쓴다", async () => {
    const store = makeStore();
    const writer = store.create(headerOf("s1"));
    writer.append(userEntry("1", "처음"));
    await writer.flush();

    const again = store.reopen(headerOf("s1"));
    again.append(userEntry("2", "이어서"));
    await again.flush();

    const raw = await readFile(pathOf("s1"), "utf8");
    expect(raw.split("\n").filter((line) => line.includes('"type":"header"'))).toHaveLength(1);
    const record = await store.open("s1", CWD);
    expect(record?.entries).toEqual([userEntry("1", "처음"), userEntry("2", "이어서")]);
  });

  it("없는 세션은 undefined", async () => {
    expect(await makeStore().open("none", CWD)).toBeUndefined();
  });

  it("깨진 줄과 잘린 마지막 줄을 건너뛰고 경고는 파일당 한 번", async () => {
    const store = makeStore();
    const writer = store.create(headerOf("s1"));
    writer.append(userEntry("1", "하나"));
    await writer.flush();
    await appendFile(pathOf("s1"), "{깨진 줄\n");
    await appendFile(pathOf("s1"), `${JSON.stringify(userEntry("2", "둘"))}\n{"type":"user","id":"3`);

    const first = await store.open("s1", CWD);
    await store.open("s1", CWD);
    expect(first?.entries.map((e) => (e.type === "user" ? e.text : ""))).toEqual(["하나", "둘"]);
    expect(warnings).toEqual([`세션 기록의 일부 줄을 읽지 못했어요: ${pathOf("s1")}`]);
  });

  it("머리 앞의 항목은 건너뛰고 경고를 한 번 낸다", async () => {
    const store = makeStore();
    await mkdir(join(dir, "sessions", projectKey(CWD)), { recursive: true });
    const lines = [userEntry("0", "머리 앞"), headerOf("s1"), userEntry("1", "머리 뒤")].map((e) => JSON.stringify(e));
    await writeFile(pathOf("s1"), `${lines.join("\n")}\n`);

    const record = await store.open("s1", CWD);
    expect(record?.entries).toEqual([userEntry("1", "머리 뒤")]);
    expect(warnings).toEqual([`세션 기록의 일부 줄을 읽지 못했어요: ${pathOf("s1")}`]);
  });

  it("폴더 만들기에 성공한 뒤에는 다시 만들지 않는다", async () => {
    const writer = makeStore().create(headerOf("s1"));
    await writer.flush();
    await rm(join(dir, "sessions"), { recursive: true });
    writer.append(userEntry("1", "x"));
    await writer.flush();
    expect(warnings).toHaveLength(1);
  });

  it("쓰기 실패는 던지지 않고 경고를 한 번만 낸다", async () => {
    await chmod(dir, 0o555);
    const writer = makeStore().create(headerOf("s1"));
    writer.append(userEntry("1", "x"));
    writer.append(userEntry("2", "y"));
    await writer.flush();
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("세션 기록을 쓰지 못했어요");
  });
});

describe("한 번에 쓰기 (옮기기용)", () => {
  it("writeWhole은 임시 파일에 다 쓴 뒤 rename해 기록이 한 번에 나타나고 임시 파일은 남지 않는다", async () => {
    const store = makeStore();
    await store.writeWhole(headerOf("s1"), [userEntry("1", "a"), userEntry("2", "b")]);
    const record = await store.open("s1", CWD);
    expect(record?.entries.map((entry) => ("id" in entry ? entry.id : undefined))).toEqual(["1", "2"]);
    await expect(readFile(`${pathOf("s1")}.tmp`, "utf8")).rejects.toThrow();
  });

  it("writeWhole이 쓰지 못하면 던지고 기록 파일을 만들지 않는다", async () => {
    await mkdir(join(dir, "sessions"), { recursive: true });
    await writeFile(join(dir, "sessions", projectKey(CWD)), "");
    await expect(makeStore().writeWhole(headerOf("s1"), [userEntry("1", "a")])).rejects.toThrow();
  });

  it("appendWhole은 항목들을 한 번에 이어 붙이고, 실패하면 던진다", async () => {
    const store = makeStore();
    await store.writeWhole(headerOf("s1"), [userEntry("1", "a")]);
    await store.appendWhole(headerOf("s1"), [userEntry("2", "b"), userEntry("3", "c")]);
    const record = await store.open("s1", CWD);
    expect(record?.entries).toHaveLength(3);
    expect((await readFile(pathOf("s1"), "utf8")).split("\n").filter((line) => line !== "")).toHaveLength(4);

    await chmod(join(dir, "sessions", projectKey(CWD)), 0o555);
    await chmod(pathOf("s1"), 0o444);
    await expect(store.appendWhole(headerOf("s1"), [userEntry("4", "d")])).rejects.toThrow();
    await chmod(join(dir, "sessions", projectKey(CWD)), 0o755);
  });
});

describe("list", () => {
  it("최신순이고 limit을 적용하며 머리가 깨진 파일은 뺀다", async () => {
    const store = makeStore();
    for (const [id, text, time] of [["old", "오래된", 1000], ["mid", "중간", 2000], ["new", "최신", 3000]] as const) {
      const writer = store.create(headerOf(id, id === "mid" ? { persona: "유리" } : {}));
      writer.append(userEntry("1", text));
      await writer.flush();
      await utimes(pathOf(id), time, time);
    }
    await writeFile(pathOf("broken"), "깨진 머리\n");

    const all = await store.list(CWD, 10);
    expect(all.map((s) => s.sessionId)).toEqual(["new", "mid", "old"]);
    expect(all[0]).toMatchObject({ title: "최신", lastModified: 3000000, runnerId: "claude-sdk" });
    expect(all[1]?.persona).toBe("유리");
    expect(await store.list(CWD, 2)).toHaveLength(2);
    expect(await store.list("/other", 10)).toEqual([]);
  });

  it("최근 파일의 머리가 깨졌으면 그다음 파일로 limit을 채운다", async () => {
    const store = makeStore();
    for (const [id, time] of [["a", 1000], ["b", 2000], ["c", 3000]] as const) {
      const writer = store.create(headerOf(id));
      await writer.flush();
      await utimes(pathOf(id), time, time);
    }
    await writeFile(pathOf("broken"), "깨진 머리\n");
    await utimes(pathOf("broken"), 4000, 4000);

    expect((await store.list(CWD, 2)).map((s) => s.sessionId)).toEqual(["c", "b"]);
  });

  it("제목은 title 항목, 없으면 첫 user 앞 50자, 그것도 없으면 빈 문자열", async () => {
    const store = makeStore();
    const a = store.create(headerOf("a"));
    a.append(userEntry("1", "가".repeat(60)));
    await a.flush();
    const b = store.create(headerOf("b"));
    b.append(userEntry("1", "본문"));
    b.append({ type: "title", title: "지정 제목" });
    await b.flush();
    await store.create(headerOf("c")).flush();

    const byId = Object.fromEntries((await store.list(CWD, 10)).map((s) => [s.sessionId, s.title]));
    expect(byId).toEqual({ a: "가".repeat(50), b: "지정 제목", c: "" });
  });

  it("제목 대체값은 사람 입력만 보고, 글 없이 그림만 보냈으면 \"그림 N장\"", async () => {
    const store = makeStore();
    const a = store.create(headerOf("a"));
    a.append({ type: "user", id: "1", at: "t", text: "요약해 주세요", source: "injected", tag: "carrySummary" });
    a.append(userEntry("2", "사람 말"));
    await a.flush();
    const b = store.create(headerOf("b"));
    b.append({ type: "user", id: "1", at: "t", text: "", source: "human", images: ["/x/1.png", "/x/2.png"] });
    await b.flush();
    const c = store.create(headerOf("c"));
    c.append({ type: "user", id: "1", at: "t", text: "인수인계", source: "injected", tag: "handoff" });
    await c.flush();

    const byId = Object.fromEntries((await store.list(CWD, 10)).map((s) => [s.sessionId, s.title]));
    expect(byId).toEqual({ a: "사람 말", b: "그림 2장", c: "" });
  });
});

describe("findBySdkSessionId", () => {
  it("모든 프로젝트의 머리와 모든 runner_state의 sdkSessionId를 모은다", async () => {
    const store = makeStore();
    const a = store.create(headerOf("a", { runner: { id: "claude-sdk", state: { sdkSessionId: "sdk-1" } } }));
    await a.flush();
    const b = createRecordStore({ configDir: dir, onWarning: () => {} }).create({
      ...headerOf("b"),
      cwd: "/other/proj",
    });
    b.append({ type: "runner_state", state: { sdkSessionId: "sdk-2" } });
    b.append({ type: "runner_state", state: "문자열 상태" });
    await b.flush();
    await mkdir(join(dir, "sessions", "empty"), { recursive: true });

    expect((await store.findBySdkSessionId()).ids).toEqual(new Set(["sdk-1", "sdk-2"]));
    const c = store.create({ ...headerOf("c"), cwd: "/third" });
    c.append({ type: "runner_state", state: { sdkSessionId: "sdk-3" } });
    await c.flush();
    expect((await store.findBySdkSessionId()).ids).toEqual(new Set(["sdk-1", "sdk-2", "sdk-3"]));
  });

  it("기록 폴더가 없으면 빈 집합", async () => {
    expect((await makeStore().findBySdkSessionId()).ids).toEqual(new Set());
  });

  it("넘긴 캐시와 크기·수정 시각이 같은 파일은 읽지 않고 캐시의 id를 쓰고, 바뀐 파일은 다시 읽는다", async () => {
    const store = makeStore();
    const a = store.create(headerOf("a", { runner: { id: "claude-sdk", state: { sdkSessionId: "sdk-1" } } }));
    await a.flush();
    const first = await store.findBySdkSessionId();
    const key = Object.keys(first.cache)[0] ?? "";
    expect(first.cache[key]).toMatchObject({ sdkSessionIds: ["sdk-1"] });

    const faked = { [key]: { ...first.cache[key]!, sdkSessionIds: ["캐시에서"] } };
    expect((await store.findBySdkSessionId(faked)).ids).toEqual(new Set(["캐시에서"]));

    const reopened = store.reopen(headerOf("a"));
    reopened.append({ type: "runner_state", state: { sdkSessionId: "sdk-9" } });
    await reopened.flush();
    expect((await store.findBySdkSessionId(faked)).ids).toEqual(new Set(["sdk-1", "sdk-9"]));
  });

  it("없어진 파일의 캐시는 버린다", async () => {
    const stale = { "gone/x.jsonl": { size: 1, mtimeMs: 1, sdkSessionIds: ["옛것"] } };
    const scan = await makeStore().findBySdkSessionId(stale);
    expect(scan.ids).toEqual(new Set());
    expect(scan.cache).toEqual({});
  });
});

describe("has", () => {
  it("기록 파일이 있는지만 본다", async () => {
    const store = makeStore();
    expect(await store.has("s1", CWD)).toBe(false);
    await store.writeWhole(headerOf("s1"), []);
    expect(await store.has("s1", CWD)).toBe(true);
  });
});
