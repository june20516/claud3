import { readFileSync } from "node:fs";
import type { RecordEntry } from "../src/harness/record/types.js";
import { describe, expect, it, vi } from "vitest";
import type { MoodReason } from "../src/persona/mood.js";
import { emptyMemoryFile, mergeMemoryFiles } from "../src/persona/memory/experience.js";
import type { MemoryFile, MoodMarker, TrackedSession } from "../src/persona/memory/experience.js";
import { createMemoryRecorder, createRecordModel } from "../src/persona/memory/recorder.js";
import type { MemoryRecorderDeps, RecordModel } from "../src/persona/memory/recorder.js";
import { ModelCallError } from "../src/harness/model/client.js";
import type { ModelClient, StructuredResult } from "../src/harness/model/client.js";
import { fakeModelClient } from "./fakeModelClient.js";
import { RECORD_TIMEOUT_MS } from "../src/persona/tuning.js";
import type { PersonaProfile } from "../src/persona/profile.js";

const PROFILE = JSON.parse(
  readFileSync(new URL("./fixtures/persona-rapi.json", import.meta.url), "utf8"),
) as PersonaProfile;
const NOW = new Date("2026-11-19T08:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1000;

let counter = 0;
function message(type: "user" | "assistant", text: string): RecordEntry {
  counter++;
  const base = { id: `m${counter}`, at: NOW.toISOString(), text };
  return type === "user" ? { type, ...base, source: "human" } : { type, ...base };
}

function idOf(entry: RecordEntry | undefined): string | null {
  return entry !== undefined && "id" in entry ? entry.id : null;
}

function exchange(text: string): RecordEntry[] {
  return [message("user", text), message("assistant", `${text} 답`)];
}

function modelReturning(...outputs: unknown[]): RecordModel & ReturnType<typeof vi.fn> {
  const queue = [...outputs];
  return vi.fn(async (_prompt: string) => ({ output: queue.shift() ?? { experiences: [] }, costUsd: 0.002 }));
}

const remembered = { experiences: [{ summary: "칭찬을 들었다", feeling: "…별거 아니에요.", importance: 2 }] };

function setup(overrides: Partial<MemoryRecorderDeps> = {}, initialFile: MemoryFile = emptyMemoryFile()) {
  const sessionsMessages = new Map<string, RecordEntry[]>([["s1", exchange("첫 대화")]]);
  const saved: MemoryFile[] = [];
  const warnings: string[] = [];
  const costs: number[] = [];
  const reasons: MoodReason[] = [];
  const markers: MoodMarker[] = [];
  const deps: MemoryRecorderDeps = {
    profile: PROFILE,
    initialFile,
    readEntries: vi.fn(async (sessionId: string) => sessionsMessages.get(sessionId) ?? []),
    model: modelReturning(remembered),
    save: vi.fn(async (file: MemoryFile) => {
      saved.push(file);
      return file;
    }),
    reload: async () => undefined,
    moodContext: () => ({ reasons, markers }),
    clock: () => NOW,
    onCost: (usd) => costs.push(usd),
    onWarning: (text) => warnings.push(text),
    onChange: vi.fn(),
    ...overrides,
  };
  const recorder = createMemoryRecorder(deps);
  return { recorder, deps, sessionsMessages, saved, warnings, costs, reasons, markers };
}

const sessionOf = (file: MemoryFile, id = "s1"): TrackedSession | undefined => file.sessions.find((item) => item.sessionId === id);

const withRelationship = (summary: string, intimacy: number, trust: number) => ({
  experiences: [{ summary, feeling: "음.", importance: 2, intimacy, trust }],
});

describe("onRecorded", () => {
  it("저장되면 이번에 만든 경험만 관계 변화와 함께 한 번씩 넘긴다", async () => {
    const onRecorded = vi.fn();
    const { recorder, sessionsMessages } = setup({ onRecorded, model: modelReturning(withRelationship("첫 일", 2, -1), withRelationship("둘째 일", 0, 3)) });
    recorder.register("s1", "/work");
    await recorder.request("s1");
    const firstEnd = idOf(sessionsMessages.get("s1")?.at(-1));
    expect(onRecorded).toHaveBeenCalledTimes(1);
    expect(onRecorded.mock.calls[0]?.[0]).toMatchObject([{ id: `s1:${firstEnd}:0`, summary: "첫 일", relationship: { intimacy: 2, trust: -1 } }]);

    sessionsMessages.set("s1", [...(sessionsMessages.get("s1") ?? []), ...exchange("둘째 대화")]);
    await recorder.request("s1");
    const secondEnd = idOf(sessionsMessages.get("s1")?.at(-1));
    expect(onRecorded).toHaveBeenCalledTimes(2);
    expect(onRecorded.mock.calls[1]?.[0]).toMatchObject([{ id: `s1:${secondEnd}:0`, summary: "둘째 일", relationship: { intimacy: 0, trust: 3 } }]);
    expect(onRecorded.mock.calls[1]?.[0]).toHaveLength(1);
  });

  it("저장이 실패하면 부르지 않는다", async () => {
    const onRecorded = vi.fn();
    const save = vi.fn(async () => {
      throw new Error("권한 없음");
    });
    const { recorder } = setup({ onRecorded, save });
    recorder.register("s1", "/work");
    await recorder.request("s1");
    expect(onRecorded).not.toHaveBeenCalled();
  });

  it("기록된 경험이 0개면 부르지 않는다", async () => {
    const onRecorded = vi.fn();
    const { recorder, deps } = setup({ onRecorded, model: modelReturning({ experiences: [] }) });
    recorder.register("s1", "/work");
    await recorder.request("s1");
    expect(deps.model).toHaveBeenCalledTimes(1);
    expect(onRecorded).not.toHaveBeenCalled();
  });

  it("던져도 기록은 저장돼 있고 경고는 한 번만 낸다", async () => {
    const onRecorded = vi.fn(() => {
      throw new Error("원장 실패");
    });
    const { recorder, sessionsMessages, warnings } = setup({ onRecorded, model: modelReturning(withRelationship("첫 일", 1, 1), withRelationship("둘째 일", 1, 1)) });
    recorder.register("s1", "/work");
    await recorder.request("s1");
    expect(sessionOf(recorder.current())?.cursor).toBe(idOf(sessionsMessages.get("s1")?.at(-1)));
    expect(recorder.current().experiences).toHaveLength(1);
    sessionsMessages.set("s1", [...(sessionsMessages.get("s1") ?? []), ...exchange("둘째 대화")]);
    await recorder.request("s1");
    expect(onRecorded).toHaveBeenCalledTimes(2);
    expect(warnings).toEqual(["인격 기억을 기록하지 못했습니다: 원장 실패"]);
  });
});

describe("createMemoryRecorder", () => {
  it("등록은 바로 저장한다(커서 null)", async () => {
    const { recorder, saved } = setup();
    recorder.register("s1", "/work");
    await recorder.request("none");
    expect(sessionOf(saved.at(-1) ?? emptyMemoryFile())).toMatchObject({ cwd: "/work", cursor: null, failures: 0 });
  });

  it("기록하면 경험을 더하고 커서를 옮겨 저장한다", async () => {
    const { recorder, deps, sessionsMessages, saved } = setup();
    recorder.register("s1", "/work");
    await recorder.request("s1");
    const file = saved.at(-1) ?? emptyMemoryFile();
    expect(deps.model).toHaveBeenCalledTimes(1);
    expect(file.experiences).toMatchObject([{ summary: "칭찬을 들었다", importance: 2, sessionId: "s1", at: NOW.toISOString() }]);
    expect(sessionOf(file)).toMatchObject({ cursor: idOf(sessionsMessages.get("s1")?.at(-1)), failures: 0, recordedUntil: NOW.toISOString() });
    expect(deps.onChange).toHaveBeenCalledWith(file);
    expect(recorder.current()).toEqual(file);
  });

  it("0개를 골라도 커서는 옮긴다", async () => {
    const { recorder, saved, sessionsMessages } = setup({ model: modelReturning({ experiences: [] }) });
    recorder.register("s1", "/work");
    await recorder.request("s1");
    expect(saved.at(-1)?.experiences).toEqual([]);
    expect(sessionOf(saved.at(-1) ?? emptyMemoryFile())?.cursor).toBe(idOf(sessionsMessages.get("s1")?.at(-1)));
  });

  it("사용자 입력이 없는 구간은 모델을 부르지 않는다", async () => {
    const { recorder, deps, sessionsMessages } = setup();
    sessionsMessages.set("s1", [message("assistant", "혼잣말")]);
    recorder.register("s1", "/work");
    await recorder.request("s1");
    expect(deps.model).not.toHaveBeenCalled();
    expect(sessionOf(recorder.current())?.cursor).toBeNull();
  });

  it("모델이 실패하면 커서를 두고 실패를 센다, 세 번이면 넘긴다, 경고는 한 번", async () => {
    const model = vi.fn(async () => {
      throw new Error("시간 초과");
    });
    const { recorder, sessionsMessages, warnings } = setup({ model });
    recorder.register("s1", "/work");
    await recorder.request("s1");
    expect(sessionOf(recorder.current())).toMatchObject({ cursor: null, failures: 1 });
    await recorder.request("s1");
    await recorder.request("s1");
    expect(sessionOf(recorder.current())).toMatchObject({ cursor: idOf(sessionsMessages.get("s1")?.at(-1)), failures: 0 });
    expect(warnings).toEqual(["인격 기억을 기록하지 못했습니다: 시간 초과"]);
  });

  it("출력 형식이 틀리면 실패로 센다", async () => {
    const { recorder } = setup({ model: modelReturning({ wrong: true }) });
    recorder.register("s1", "/work");
    await recorder.request("s1");
    expect(sessionOf(recorder.current())?.failures).toBe(1);
  });

  it("실패한 호출의 비용도 기록한다", async () => {
    const model = vi.fn(async () => {
      throw new ModelCallError("max_tokens", 0.01);
    });
    const { recorder, costs } = setup({ model });
    recorder.register("s1", "/work");
    await recorder.request("s1");
    expect(costs).toEqual([0.01]);
  });

  it("성공한 호출의 비용을 기록한다", async () => {
    const { recorder, costs } = setup();
    recorder.register("s1", "/work");
    await recorder.request("s1");
    expect(costs).toEqual([0.002]);
  });

  it("저장이 실패하면 저장 전 상태로 두고 다음에 같은 구간을 다시 기록한다", async () => {
    let failSave = true;
    const saved: MemoryFile[] = [];
    const save = vi.fn(async (file: MemoryFile) => {
      if (failSave) {
        throw new Error("권한 없음");
      }
      saved.push(file);
      return file;
    });
    const { recorder, deps, warnings } = setup({ save, model: modelReturning(remembered, remembered) });
    recorder.register("s1", "/work");
    await recorder.request("s1");
    expect(recorder.current().experiences).toEqual([]);
    expect(sessionOf(recorder.current())).toMatchObject({ cursor: null, failures: 0 });
    expect(warnings).toEqual(["인격 기억을 기록하지 못했습니다: 권한 없음"]);
    failSave = false;
    await recorder.request("s1");
    expect(deps.model).toHaveBeenCalledTimes(2);
    expect(saved.at(-1)?.experiences).toHaveLength(1);
  });

  it("기록 중에 온 같은 세션 요청은 끝난 뒤 새 커서부터 한 번 더, 대기 중 요청은 합친다", async () => {
    let release: () => void = () => undefined;
    const prompts: string[] = [];
    const model = vi.fn(async (prompt: string) => {
      prompts.push(prompt);
      if (prompts.length === 1) {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      }
      return { output: { experiences: [] }, costUsd: 0 };
    });
    const { recorder, sessionsMessages } = setup({ model });
    recorder.register("s1", "/work");
    const first = recorder.request("s1");
    await vi.waitFor(() => expect(model).toHaveBeenCalledTimes(1));
    sessionsMessages.set("s1", [...(sessionsMessages.get("s1") ?? []), ...exchange("새 대화")]);
    const second = recorder.request("s1");
    const third = recorder.request("s1");
    expect(third).toBe(second);
    release();
    await Promise.all([first, second, third]);
    expect(model).toHaveBeenCalledTimes(2);
    const segmentPart = prompts[1]?.split("## 대화 구간")[1] ?? "";
    expect(segmentPart).toContain("사용자: 새 대화");
    expect(segmentPart).not.toContain("사용자: 첫 대화");
  });

  it("급한 요청(압축 직전)은 기다리던 따라잡기보다 먼저 돈다", async () => {
    let release: () => void = () => undefined;
    const order: string[] = [];
    const model = vi.fn(async (prompt: string) => {
      const session = /사용자: (\S+) 대화/.exec(prompt)?.[1] ?? "?";
      order.push(session);
      if (order.length === 1) {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      }
      return { output: { experiences: [] }, costUsd: 0 };
    });
    const { recorder, sessionsMessages } = setup({ model });
    for (const id of ["a", "b", "c", "s1"]) {
      sessionsMessages.set(id, exchange(`${id} 대화`));
      recorder.register(id, "/work");
    }
    const runs = [recorder.request("a"), recorder.request("b"), recorder.request("c")];
    await vi.waitFor(() => expect(model).toHaveBeenCalledTimes(1));
    runs.push(recorder.request("s1", { urgent: true }));
    release();
    await Promise.all(runs);
    expect(order).toEqual(["a", "s1", "b", "c"]);
  });

  it("이미 기다리던 요청이 급해지면 앞으로 옮긴다", async () => {
    let release: () => void = () => undefined;
    const order: string[] = [];
    const model = vi.fn(async (prompt: string) => {
      order.push(/사용자: (\S+) 대화/.exec(prompt)?.[1] ?? "?");
      if (order.length === 1) {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      }
      return { output: { experiences: [] }, costUsd: 0 };
    });
    const { recorder, sessionsMessages } = setup({ model });
    for (const id of ["a", "b", "s1"]) {
      sessionsMessages.set(id, exchange(`${id} 대화`));
      recorder.register(id, "/work");
    }
    const first = recorder.request("a");
    await vi.waitFor(() => expect(model).toHaveBeenCalledTimes(1));
    const waitingB = recorder.request("b");
    const waitingS1 = recorder.request("s1");
    const urgentS1 = recorder.request("s1", { urgent: true });
    expect(urgentS1).toBe(waitingS1);
    release();
    await Promise.all([first, waitingB, urgentS1]);
    expect(order).toEqual(["a", "s1", "b"]);
  });

  it("등록 안 된 세션은 아무것도 하지 않는다", async () => {
    const { recorder, deps } = setup();
    await recorder.request("unknown");
    expect(deps.readEntries).not.toHaveBeenCalled();
  });

  it("세션 기록을 읽지 못하면 이번만 건너뛴다", async () => {
    const { recorder, deps, warnings } = setup({
      readEntries: vi.fn(async () => {
        throw new Error("세션 파일 없음");
      }),
    });
    recorder.register("s1", "/work");
    await recorder.request("s1");
    expect(deps.model).not.toHaveBeenCalled();
    expect(sessionOf(recorder.current())?.cursor).toBeNull();
    expect(warnings).toEqual(["인격 기억을 기록하지 못했습니다: 세션 파일 없음"]);
  });

  it("따라잡기는 저장된 cwd로 읽고, 오래 못 읽은 세션은 정리한다", async () => {
    const session = (sessionId: string, cwd: string, readDaysAgo: number): TrackedSession => ({
      sessionId,
      cwd,
      cursor: null,
      failures: 0,
      lastSeenAt: new Date(NOW.getTime() - readDaysAgo * DAY_MS).toISOString(),
      lastReadAt: new Date(NOW.getTime() - readDaysAgo * DAY_MS).toISOString(),
      recordedUntil: new Date(NOW.getTime() - readDaysAgo * DAY_MS).toISOString(),
    });
    const initial: MemoryFile = { ...emptyMemoryFile(), sessions: [session("s1", "/other/project", 1), session("stale", "/old", 31)] };
    const { recorder, deps } = setup({}, initial);
    await recorder.catchUp();
    expect(deps.readEntries).toHaveBeenCalledWith("s1", "/other/project");
    expect(deps.readEntries).not.toHaveBeenCalledWith("stale", "/old");
    expect(recorder.current().sessions.map((item) => item.sessionId)).toEqual(["s1"]);
  });

  it("따라잡기는 정리할 세션이 없으면 파일을 쓰지 않는다", async () => {
    const { recorder, deps } = setup();
    await recorder.catchUp();
    expect(deps.save).not.toHaveBeenCalled();
  });

  it("프롬프트에 구간 시간대(등록 이후)의 기분 이유와 표시점을 넣는다", async () => {
    let prompt = "";
    let now = NOW;
    const model = vi.fn(async (text: string) => {
      prompt = text;
      return { output: { experiences: [] }, costUsd: 0 };
    });
    const { recorder, reasons, markers } = setup({ model, clock: () => now });
    recorder.register("s1", "/work");
    reasons.push({ at: new Date(NOW.getTime() - 60_000).toISOString(), text: "등록 전 이유", stress: 1, dopamine: 0 });
    reasons.push({ at: new Date(NOW.getTime() + 60_000).toISOString(), text: "칭찬", stress: -4, dopamine: 8 });
    markers.push({ at: new Date(NOW.getTime() + 60_000).toISOString(), text: "극단 진입: 들뜸" });
    now = new Date(NOW.getTime() + 120_000);
    await recorder.request("s1");
    expect(prompt).toContain("칭찬");
    expect(prompt).toContain("극단 진입: 들뜸");
    expect(prompt).not.toContain("등록 전 이유");
  });
});

describe("createRecordModel", () => {
  it("Haiku·기록 토큰 한도·기록 schema로 묻고 값과 비용을 돌려준다", async () => {
    const { client, requests } = fakeModelClient({ value: { experiences: [] }, costUsd: 0.001 });
    const result = await createRecordModel(client)("프롬프트");
    expect(result).toEqual({ output: { experiences: [] }, costUsd: 0.001 });
    expect(requests[0]).toMatchObject({ model: "claude-haiku-5-5", prompt: "프롬프트", maxTokens: 2048, purpose: "memoryRecord" });
    expect(requests[0]!.schema).toMatchObject({ required: ["experiences"] });
  });

  it("RECORD_TIMEOUT_MS가 지나면 요청의 signal을 중단한다", async () => {
    vi.useFakeTimers();
    try {
      let signal: AbortSignal | undefined;
      const client: ModelClient = {
        structured: (request) => {
          signal = request.signal;
          return new Promise<StructuredResult>(() => {});
        },
      };
      void createRecordModel(client)("프롬프트");
      expect(signal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(RECORD_TIMEOUT_MS);
      expect(signal?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("같은 인격으로 두 프로세스", () => {
  const tracked: TrackedSession = {
    sessionId: "s1",
    cwd: "/work",
    cursor: null,
    failures: 0,
    lastSeenAt: NOW.toISOString(),
    lastReadAt: null,
    recordedUntil: NOW.toISOString(),
  };

  function sharedDisk() {
    let disk: MemoryFile = { ...emptyMemoryFile(), sessions: [tracked] };
    return {
      save: async (file: MemoryFile) => {
        disk = mergeMemoryFiles(disk, file);
        return disk;
      },
      reload: async () => disk,
      read: () => disk,
    };
  }

  it("다른 프로세스가 이미 기록한 구간은 다시 기록하지 않는다", async () => {
    const shared = sharedDisk();
    const messages = exchange("처음 만났다");
    const modelA = modelReturning(remembered);
    const modelB = modelReturning(remembered);
    const base = { initialFile: shared.read(), save: shared.save, reload: shared.reload, readEntries: async () => messages };
    const processA = setup({ ...base, model: modelA, clock: () => NOW });
    const processB = setup({ ...base, model: modelB, clock: () => new Date(NOW.getTime() + 60_000) });
    await processB.recorder.request("s1");
    await processA.recorder.request("s1");
    expect(modelA).not.toHaveBeenCalled();
    expect(shared.read().experiences).toHaveLength(1);
  });

  it("같은 구간을 동시에 기록해도 경험은 하나로 합쳐진다", async () => {
    const shared = sharedDisk();
    const messages = exchange("처음 만났다");
    const base = { initialFile: shared.read(), save: shared.save, reload: shared.reload, readEntries: async () => messages };
    const processA = setup({ ...base, model: modelReturning(remembered), clock: () => NOW });
    const processB = setup({ ...base, model: modelReturning(remembered), clock: () => new Date(NOW.getTime() + 60_000) });
    await Promise.all([processA.recorder.request("s1"), processB.recorder.request("s1")]);
    expect(shared.read().experiences).toHaveLength(1);
  });
});

