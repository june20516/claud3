import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SDKMessage, SessionMessage } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openPersona } from "../src/persona/bootstrap.js";
import type { OneShotQueryFn } from "../src/persona/oneShot.js";
import type { PersonaProfile } from "../src/persona/profile.js";
import type { PersonaRuntime } from "../src/persona/runtime.js";
import { loadMemories, memoriesPath, saveMemories } from "../src/persona/memory/memoryStore.js";
import { emptyMemoryFile } from "../src/persona/memory/experience.js";
import { saveProfile } from "../src/persona/store.js";
import { conditionSheetPath, conditionStatePath, saveConditionSheet } from "../src/persona/condition/store.js";
import type { ConditionSheet } from "../src/persona/condition/sheet.js";
import { localDateKey } from "../src/persona/condition/dates.js";
import { emptyRelationshipFile } from "../src/persona/relationship/ledger.js";
import type { RelationshipFile } from "../src/persona/relationship/ledger.js";
import { DEFAULT_RELATIONSHIP_RULES } from "../src/persona/relationship/rules.js";
import { relationshipPath, relationshipRulesPath } from "../src/persona/relationship/store.js";
import { emptyGrowthFile } from "../src/persona/growth/ledger.js";
import type { GrowthFile } from "../src/persona/growth/ledger.js";
import { currentProfilePath, growthPath, growthRulesPath } from "../src/persona/growth/store.js";
import { GROWTH_ALLOWED_TOOLS } from "../src/persona/growth/tools.js";
import { buildSystemAppend } from "../src/persona/prompt.js";

const unusedQuery: OneShotQueryFn = () => {
  throw new Error("query should not be called");
};

function deps(dir: string) {
  return {
    queryFn: unusedQuery,
    env: {},
    onCost: () => {},
    onWarning: () => {},
    dir,
    readMessages: async () => [],
    // 테스트가 실제 ~/.config/claud3의 전역 규칙을 읽지 않게 한다.
    globalRulesPath: join(dir, "relationship-rules.json"),
    globalGrowthRulesPath: join(dir, "growth-rules.json"),
  };
}

async function readRelationshipFile(dir: string, name: string): Promise<RelationshipFile> {
  return JSON.parse(await readFile(relationshipPath(name, dir), "utf8")) as RelationshipFile;
}

/**
 * 관계 파일 잠금 디렉터리가 사라질 때까지 기다린다. 디스크에 쓴 뒤에도 잠금을 치우는 일이 남아 있어,
 * 기다리지 않으면 afterEach의 임시 디렉터리 삭제와 겹쳐 ENOTEMPTY가 날 수 있다.
 * 백그라운드 저장이 디스크에 보인 뒤에 불러야 한다(그 전에는 잠금을 아직 잡지 않았을 수 있다).
 */
async function waitForRelationshipUnlocked(dir: string, name: string): Promise<void> {
  const lockPath = `${relationshipPath(name, dir)}.lock`;
  await vi.waitFor(async () => {
    await expect(readdir(lockPath)).rejects.toThrow();
  });
}

/** 프롬프트 훅이 백그라운드로 시작한 함께한 날 저장이 끝날 때까지 기다린다. */
async function waitForRelationshipIdle(dir: string, name: string, date: string): Promise<void> {
  await vi.waitFor(async () => {
    expect((await readRelationshipFile(dir, name)).togetherDays).toContain(date);
  });
  await waitForRelationshipUnlocked(dir, name);
}

describe("openPersona", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "claud3-bootstrap-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("이름 형식이 틀리면 파일을 찾지 않고 거부한다", async () => {
    expect(await openPersona("../foo", deps(dir))).toEqual({
      ok: false,
      message: "인격 이름은 소문자·숫자·_·- 1~32자여야 합니다: ../foo",
    });
  });

  it("인격이 하나도 없으면 만드는 방법을 안내한다", async () => {
    expect(await openPersona("rapi", deps(dir))).toEqual({
      ok: false,
      message: "인격 'rapi'을(를) 찾지 못했습니다. 사용 가능한 인격: (없음) — 세션에서 /persona-create <이름>으로 만드세요",
    });
  });

  it("없는 이름이면 사용 가능한 인격 목록을 보여 준다", async () => {
    const profile = JSON.parse(await readFile(new URL("./fixtures/persona-rapi.json", import.meta.url), "utf8")) as PersonaProfile;
    await saveProfile(profile, dir);
    await saveProfile({ ...profile, name: "naruto" }, dir);
    const result = await openPersona("ghost", deps(dir));
    expect(result).toEqual({ ok: false, message: "인격 'ghost'을(를) 찾지 못했습니다. 사용 가능한 인격: naruto, rapi" });
  });

  it("형식이 틀린 인격은 파일 경로와 문제 필드를 보여 준다", async () => {
    await writeFile(join(dir, "bad.json"), JSON.stringify({ version: 1, name: "bad" }), "utf8");
    const result = await openPersona("bad", deps(dir));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      const [first, ...rest] = result.message.split("\n");
      expect(first).toBe(`인격 파일 형식 오류 (${join(dir, "bad.json")}):`);
      expect(rest.some((line) => line.startsWith("- displayName: "))).toBe(true);
    }
  });

  it("정상 인격이면 런타임을 만든다", async () => {
    const profile = JSON.parse(await readFile(new URL("./fixtures/persona-rapi.json", import.meta.url), "utf8")) as PersonaProfile;
    await saveProfile(profile, dir);
    const result = await openPersona("rapi", deps(dir));
    expect(result.ok && result.runtime.systemAppend).toContain("# 인격: 라피");
  });

  it("기분 파일이 깨졌으면 경고한다", async () => {
    const profile = JSON.parse(await readFile(new URL("./fixtures/persona-rapi.json", import.meta.url), "utf8")) as PersonaProfile;
    await saveProfile(profile, dir);
    await writeFile(join(dir, "rapi.mood.json"), "{", "utf8");
    const warnings: string[] = [];
    await openPersona("rapi", { ...deps(dir), onWarning: (message) => warnings.push(message) });
    expect(warnings).toEqual(["기분 파일이 깨져 새로 시작합니다"]);
  });

  describe("컨디션", () => {
    const now = new Date(2026, 11, 14, 10, 0);
    const sheet: ConditionSheet = {
      version: 1,
      persona: "rapi",
      createdAt: "2026-12-14T09:00:00.000Z",
      daily: [],
      weekdays: {},
      seasons: [],
      holidays: {},
      cycles: [],
      rareEvents: [
        { id: "cold", label: "감기 기운", dailyChance: 0.05, overworkFactor: 2, durationDays: [1, 3], effect: { stressGain: 1.3 } },
      ],
    };
    const activeState = {
      version: 1,
      rolledOn: "2026-12-14",
      activeEvent: { id: "cold", startOn: "2026-12-13", endOn: "2026-12-15" },
      lastEventEndOn: null,
      days: [],
    };

    async function saveFixture(): Promise<void> {
      const profile = JSON.parse(await readFile(new URL("./fixtures/persona-rapi.json", import.meta.url), "utf8")) as PersonaProfile;
      await saveProfile(profile, dir);
    }

    it("시트와 상태가 있으면 conditionReport에 사건 줄이 나온다", async () => {
      await saveFixture();
      await saveConditionSheet(sheet, dir);
      await writeFile(conditionStatePath("rapi", dir), JSON.stringify(activeState), "utf8");
      const result = await openPersona("rapi", { ...deps(dir), clock: () => now });
      expect(result.ok && (await result.runtime.conditionReport())).toContain("감기 기운 3일 중 2일째");
    });

    it("깨진 시트는 경고 한 번 후 컨디션 없이 연다", async () => {
      await saveFixture();
      await writeFile(conditionSheetPath("rapi", dir), "{", "utf8");
      // 상태 파일도 깨뜨려 두면, 시트 실패 때 상태를 읽으려 들 경우 .broken이 생겨 잡아낸다.
      await writeFile(conditionStatePath("rapi", dir), "{", "utf8");
      const before = await readFile(conditionStatePath("rapi", dir), "utf8");
      const warnings: string[] = [];
      const result = await openPersona("rapi", { ...deps(dir), onWarning: (text) => warnings.push(text) });
      expect(result.ok).toBe(true);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toMatch(/^컨디션 시트를 읽지 못해/);
      expect(await readFile(conditionStatePath("rapi", dir), "utf8")).toBe(before);
      await expect(readFile(`${conditionStatePath("rapi", dir)}.broken`, "utf8")).rejects.toThrow();
    });

    it("시트 없이 열어도 setConditionSheet 뒤 프롬프트를 처리하면 상태가 저장된다", async () => {
      await saveFixture();
      const result = await openPersona("rapi", { ...deps(dir), clock: () => now, random: () => 0.99 });
      if (!result.ok) throw new Error("열려야 합니다");
      await expect(readFile(conditionStatePath("rapi", dir), "utf8")).rejects.toThrow();
      await result.runtime.setConditionSheet(sheet);
      const hook = result.runtime.hooks.UserPromptSubmit?.[0]?.hooks[0];
      if (hook === undefined) throw new Error("UserPromptSubmit 훅 없음");
      await hook.call(
        undefined,
        { hook_event_name: "UserPromptSubmit", prompt: "안녕", session_id: "s", transcript_path: "/tmp/t", cwd: "/tmp" },
        undefined,
        { signal: new AbortController().signal },
      );
      const saved = JSON.parse(await readFile(conditionStatePath("rapi", dir), "utf8")) as { rolledOn: string };
      expect(saved.rolledOn).toBe("2026-12-14");
      await waitForRelationshipIdle(dir, "rapi", localDateKey(now));
    });

    it("깨진 상태 파일은 .broken으로 옮기고 경고 후 연다", async () => {
      await saveFixture();
      await saveConditionSheet(sheet, dir);
      await writeFile(conditionStatePath("rapi", dir), "{", "utf8");
      const warnings: string[] = [];
      const result = await openPersona("rapi", { ...deps(dir), onWarning: (text) => warnings.push(text) });
      expect(result.ok).toBe(true);
      expect(warnings).toHaveLength(1);
      expect(await readFile(`${conditionStatePath("rapi", dir)}.broken`, "utf8")).toBe("{");
      expect(result.ok && (await result.runtime.conditionReport())).toMatch(/^오늘 컨디션\n/);
    });

    it("시트를 읽지 못하면 경고하고 컨디션 없이 연다", async () => {
      await saveFixture();
      await mkdir(conditionSheetPath("rapi", dir));
      const warnings: string[] = [];
      const result = await openPersona("rapi", { ...deps(dir), onWarning: (text) => warnings.push(text) });
      expect(result.ok).toBe(true);
      expect(result.ok && (await result.runtime.conditionReport())).toMatch(/^컨디션 파일을 읽지 못해 이번 실행은 컨디션 없이 시작했어요: .+/);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toMatch(/^컨디션 파일을 읽지 못해 이번 실행은 컨디션 없이 시작합니다: /);
    });

    it("읽기 실패로 연 뒤 setConditionSheet를 부르면 저장을 켜고 평소 보고를 낸다", async () => {
      await saveFixture();
      await mkdir(conditionSheetPath("rapi", dir));
      const result = await openPersona("rapi", { ...deps(dir), clock: () => now, random: () => 0.99 });
      if (!result.ok) throw new Error("열려야 합니다");
      const hook = result.runtime.hooks.UserPromptSubmit?.[0]?.hooks[0];
      if (hook === undefined) throw new Error("UserPromptSubmit 훅 없음");
      const send = (prompt: string) =>
        hook.call(
          undefined,
          { hook_event_name: "UserPromptSubmit", prompt, session_id: "s", transcript_path: "/tmp/t", cwd: "/tmp" },
          undefined,
          { signal: new AbortController().signal },
        );
      await send("안녕");
      await expect(readFile(conditionStatePath("rapi", dir), "utf8")).rejects.toThrow();
      await result.runtime.setConditionSheet(sheet);
      await send("다음");
      const saved = JSON.parse(await readFile(conditionStatePath("rapi", dir), "utf8")) as { rolledOn: string };
      expect(saved.rolledOn).toBe("2026-12-14");
      expect(await result.runtime.conditionReport()).toMatch(/^오늘 컨디션\n/);
      await waitForRelationshipIdle(dir, "rapi", localDateKey(now));
    });

    it("시트는 정상이고 상태만 읽지 못하면 경고 한 번 후 컨디션 없이 열고 상태를 저장하지 않는다", async () => {
      await saveFixture();
      await saveConditionSheet(sheet, dir);
      // 상태 경로가 디렉터리라 읽기에서 예외가 난다.
      await mkdir(conditionStatePath("rapi", dir));
      const warnings: string[] = [];
      const result = await openPersona("rapi", { ...deps(dir), clock: () => now, onWarning: (text) => warnings.push(text) });
      if (!result.ok) throw new Error("열려야 합니다");
      expect(await result.runtime.conditionReport()).toMatch(/^컨디션 파일을 읽지 못해 이번 실행은 컨디션 없이 시작했어요: .*EISDIR/);
      const hook = result.runtime.hooks.UserPromptSubmit?.[0]?.hooks[0];
      if (hook === undefined) throw new Error("UserPromptSubmit 훅 없음");
      await hook.call(
        undefined,
        { hook_event_name: "UserPromptSubmit", prompt: "안녕", session_id: "s", transcript_path: "/tmp/t", cwd: "/tmp" },
        undefined,
        { signal: new AbortController().signal },
      );
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toMatch(/^컨디션 파일을 읽지 못해 이번 실행은 컨디션 없이 시작합니다: /);
      expect(await readdir(conditionStatePath("rapi", dir))).toEqual([]);
      expect((await readdir(dir)).filter((name) => name.includes("condition-state"))).toEqual(["rapi.condition-state.json"]);
      await waitForRelationshipIdle(dir, "rapi", localDateKey(now));
    });

    it("기억 파일을 읽지 못해 기억 없이 여는 경로에서도 컨디션이 붙는다", async () => {
      await saveFixture();
      await saveConditionSheet(sheet, dir);
      await writeFile(conditionStatePath("rapi", dir), JSON.stringify(activeState), "utf8");
      await mkdir(memoriesPath("rapi", dir));
      const result = await openPersona("rapi", { ...deps(dir), clock: () => now });
      expect(result.ok && (await result.runtime.conditionReport())).toContain("감기 기운 3일 중 2일째");
    });
  });

  describe("기억", () => {
    async function saveFixture(): Promise<void> {
      const profile = JSON.parse(await readFile(new URL("./fixtures/persona-rapi.json", import.meta.url), "utf8")) as PersonaProfile;
      await saveProfile(profile, dir);
    }

    const message = (type: "user" | "assistant", uuid: string, text: string): SessionMessage => ({
      type,
      uuid,
      session_id: "old",
      message: { role: type, content: type === "user" ? text : [{ type: "text", text }] },
      parent_tool_use_id: null,
      parent_agent_id: null,
    });

    const trackedSession = {
      sessionId: "old",
      cwd: "/other/project",
      cursor: null,
      failures: 0,
      lastSeenAt: new Date().toISOString(),
      lastReadAt: null,
      recordedUntil: new Date().toISOString(),
    };

    it("기억 파일이 없으면 기억 단락 없이 열고 PreCompact 훅이 있다", async () => {
      await saveFixture();
      const result = await openPersona("rapi", deps(dir));
      expect(result.ok && result.runtime.systemAppend).not.toContain("## 기억");
      expect(result.ok && result.runtime.hooks.PreCompact).toBeTruthy();
    });

    it("기억이 있으면 시작 기억을 append에 넣는다", async () => {
      await saveFixture();
      const memory = {
        id: "e1",
        summary: "main이 바뀌어 있었다",
        feeling: "다행이었어요.",
        importance: 2 as const,
        at: new Date().toISOString(),
        sessionId: "old",
        moodReasons: [],
        moodDelta: { stress: 0, dopamine: 0 },
      };
      await saveMemories("rapi", { ...emptyMemoryFile(), experiences: [memory] }, dir);
      const result = await openPersona("rapi", deps(dir));
      expect(result.ok && result.runtime.systemAppend).toContain("main이 바뀌어 있었다 (다행이었어요.)");
    });

    it("깨진 기억 파일은 경고하고 연다", async () => {
      await saveFixture();
      await writeFile(memoriesPath("rapi", dir), "{", "utf8");
      const warnings: string[] = [];
      const result = await openPersona("rapi", { ...deps(dir), onWarning: (text) => warnings.push(text) });
      expect(result.ok).toBe(true);
      expect(warnings).toEqual(["기억 파일이 깨져 새로 시작합니다"]);
    });

    it("기억 파일을 읽지 못하면 경고하고 기억 없이 연다", async () => {
      await saveFixture();
      await mkdir(memoriesPath("rapi", dir));
      const warnings: string[] = [];
      const result = await openPersona("rapi", { ...deps(dir), onWarning: (text) => warnings.push(text) });
      expect(result.ok).toBe(true);
      expect(result.ok && result.runtime.hooks.PreCompact).toBeFalsy();
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toMatch(/^기억 파일을 읽지 못해 이번 실행은 기억 없이 시작합니다: /);
    });

    it("커서 뒤에 대화가 남은 세션을 따라잡아 기록한다", async () => {
      await saveFixture();
      await saveMemories("rapi", { ...emptyMemoryFile(), sessions: [trackedSession] }, dir);
      const queryFn = vi.fn(() =>
        (async function* () {
          yield {
            type: "result",
            subtype: "success",
            // 관계 변화를 넣어 기록 뒤 관계 저장이 디스크에 보이게 한다(그 뒤 잠금 정리를 기다린다).
            structured_output: {
              experiences: [{ summary: "칭찬을 들었다", feeling: "…흥.", importance: 2, intimacy: 1, trust: 0 }],
            },
            total_cost_usd: 0.001,
          } as unknown as SDKMessage;
        })(),
      );
      const readMessages = vi.fn(async () => [message("user", "m1", "잘했어"), message("assistant", "m2", "…네.")]);
      await openPersona("rapi", { ...deps(dir), queryFn, readMessages });
      await vi.waitFor(async () => {
        const { file } = await loadMemories("rapi", dir);
        expect(file.experiences.map((item) => item.summary)).toEqual(["칭찬을 들었다"]);
        expect(file.sessions[0]?.cursor).toBe("m2");
        expect((await readRelationshipFile(dir, "rapi")).entries).toHaveLength(1);
      });
      await waitForRelationshipUnlocked(dir, "rapi");
      expect(readMessages).toHaveBeenCalledWith("old", "/other/project");
      expect(queryFn).toHaveBeenCalledTimes(1);
    });

    it("남은 대화가 없으면 모델을 부르지 않는다", async () => {
      await saveFixture();
      await saveMemories("rapi", { ...emptyMemoryFile(), sessions: [{ ...trackedSession, cursor: "m2" }] }, dir);
      const queryFn = vi.fn(unusedQuery);
      const readMessages = vi.fn(async () => [message("user", "m1", "잘했어"), message("assistant", "m2", "…네.")]);
      await openPersona("rapi", { ...deps(dir), queryFn, readMessages });
      // 읽은 시각을 저장할 때까지 기다린다(그 전에 끝내면 임시 디렉터리 삭제와 겹친다).
      await vi.waitFor(async () => {
        const { file } = await loadMemories("rapi", dir);
        expect(file.sessions[0]?.lastReadAt).not.toBeNull();
      });
      expect(queryFn).not.toHaveBeenCalled();
    });
  });
  describe("관계", () => {
    const now = new Date(2026, 11, 14, 10, 0);

    async function saveFixture(): Promise<void> {
      const profile = JSON.parse(await readFile(new URL("./fixtures/persona-rapi.json", import.meta.url), "utf8")) as PersonaProfile;
      await saveProfile(profile, dir);
    }

    async function readRelationship(): Promise<RelationshipFile> {
      return JSON.parse(await readFile(relationshipPath("rapi", dir), "utf8")) as RelationshipFile;
    }

    async function writeRelationship(file: RelationshipFile): Promise<void> {
      await writeFile(relationshipPath("rapi", dir), JSON.stringify(file), "utf8");
    }

    /** 1단계에 올라 있는 기본 규칙 관계 파일. */
    function stageOneFile(): RelationshipFile {
      const base = emptyRelationshipFile(DEFAULT_RELATIONSHIP_RULES);
      return { ...base, snapshot: { ...base.snapshot, intimacy: 25, trust: 20, stage: 1 } };
    }

    async function sendPrompt(runtime: PersonaRuntime, prompt: string): Promise<void> {
      const hook = runtime.hooks.UserPromptSubmit?.[0]?.hooks[0];
      if (hook === undefined) throw new Error("UserPromptSubmit 훅 없음");
      await hook.call(
        undefined,
        { hook_event_name: "UserPromptSubmit", prompt, session_id: "s", transcript_path: "/tmp/t", cwd: "/tmp" },
        undefined,
        { signal: new AbortController().signal },
      );
    }

    it("관계 파일이 없으면 시작값으로 열고 관계 단락을 넣지 않으며 파일을 만들지 않는다", async () => {
      await saveFixture();
      const result = await openPersona("rapi", { ...deps(dir), clock: () => now });
      if (!result.ok) throw new Error("열려야 합니다");
      expect(result.runtime.systemAppend).not.toContain("## 지금의 관계");
      expect(result.relationship.report()).toContain("친밀도 10");
      await expect(readFile(relationshipPath("rapi", dir), "utf8")).rejects.toThrow();
    });

    it("1단계 확정 서술이 있으면 append에 그 서술을 넣는다", async () => {
      await saveFixture();
      const file = stageOneFile();
      // 1단계가 확정돼 있어 needsProposal이 거짓이다(시작 때 백그라운드 제안·쓰기 없음).
      await writeRelationship({
        ...file,
        stages: {
          ...file.stages,
          approved: [{ stage: 1, text: "툴툴대지만 먼저 챙겨 주는 사이.", approvedAt: "2026-12-01T00:00:00.000Z", evidence: [] }],
        },
      });
      const result = await openPersona("rapi", { ...deps(dir), clock: () => now });
      expect(result.ok && result.runtime.systemAppend).toContain("## 지금의 관계\n툴툴대지만 먼저 챙겨 주는 사이.");
    });

    it("인격별 규칙이 바뀌었으면 이력에 남기고 수치는 그대로 둔다", async () => {
      await saveFixture();
      // 0단계라 시작 때 단계 서술 제안을 만들지 않는다(테스트 뒤 백그라운드 쓰기 없음).
      const base = emptyRelationshipFile(DEFAULT_RELATIONSHIP_RULES);
      await writeRelationship({ ...base, snapshot: { ...base.snapshot, intimacy: 15, trust: 12 } });
      await writeFile(relationshipRulesPath("rapi", dir), JSON.stringify({ experience: { negativeFactor: 0.7 } }), "utf8");
      const result = await openPersona("rapi", { ...deps(dir), clock: () => now });
      expect(result.ok).toBe(true);
      const saved = await readRelationship();
      expect(saved.history.at(-1)?.kind).toBe("rulesChanged");
      expect(saved.history.at(-1)?.detail).toContain("experience.negativeFactor 0.5 → 0.7");
      expect(saved.snapshot.rules.experience.negativeFactor).toBe(0.7);
      expect(saved.snapshot).toMatchObject({ intimacy: 15, trust: 12, stage: 0 });
    });

    it("규칙의 단계가 줄면 시작 때 단계를 다시 정해 낡은 대기를 띄우지 않고 낮아진 단계 서술을 넣는다", async () => {
      await saveFixture();
      const base = emptyRelationshipFile(DEFAULT_RELATIONSHIP_RULES);
      const approvedAt = "2026-12-01T00:00:00.000Z";
      // 2단계가 확정돼 있어 다시 정한 뒤에도 needsProposal이 거짓이다(시작 때 백그라운드 제안·쓰기 없음).
      await writeRelationship({
        ...base,
        snapshot: { ...base.snapshot, intimacy: 80, trust: 40, stage: 3 },
        stages: {
          ...base.stages,
          approved: [
            { stage: 2, text: "서로 편하게 농담하는 사이.", approvedAt, evidence: [] },
            { stage: 3, text: "무엇이든 털어놓는 사이.", approvedAt, evidence: [] },
          ],
          pending: { stage: 3, text: "새 3단계 서술.", evidence: [], createdAt: "2026-12-13T00:00:00.000Z", request: null },
        },
      });
      await writeFile(relationshipRulesPath("rapi", dir), JSON.stringify({ stages: [20, 45] }), "utf8");
      const result = await openPersona("rapi", { ...deps(dir), clock: () => now });
      if (!result.ok) throw new Error("열려야 합니다");

      expect((await readRelationship()).snapshot.stage).toBe(2);
      expect(result.relationship.hasPendingProposal()).toBe(false);
      expect(result.runtime.systemAppend).toContain("## 지금의 관계\n서로 편하게 농담하는 사이.");
      expect(result.runtime.systemAppend).not.toContain("무엇이든 털어놓는 사이.");

      const printed: string[] = [];
      await result.relationship.review({
        print: (text) => printed.push(text),
        signal: new AbortController().signal,
        ask: async (request) => ({ [request.questions[0]!.question]: "승인" }),
      });
      expect(printed.at(-1)).toBe("승인했어요. 3단계에 오르면 반영돼요.");
      await waitForRelationshipUnlocked(dir, "rapi");
    });

    it("규칙 파일 경고를 onWarning으로 알린다", async () => {
      await saveFixture();
      await writeFile(join(dir, "relationship-rules.json"), "{", "utf8");
      const warnings: string[] = [];
      const result = await openPersona("rapi", { ...deps(dir), clock: () => now, onWarning: (text) => warnings.push(text) });
      expect(result.ok).toBe(true);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toMatch(/^관계 규칙 파일을 무시해요 \(.*relationship-rules\.json\): JSON 형식 오류/);
    });

    it("깨진 관계 파일은 .broken으로 옮기고 경고 후 연다", async () => {
      await saveFixture();
      await writeFile(relationshipPath("rapi", dir), "{", "utf8");
      const warnings: string[] = [];
      const result = await openPersona("rapi", { ...deps(dir), clock: () => now, onWarning: (text) => warnings.push(text) });
      expect(result.ok).toBe(true);
      expect(warnings).toEqual(["관계 파일이 깨져 새로 시작합니다"]);
      expect(await readFile(`${relationshipPath("rapi", dir)}.broken`, "utf8")).toBe("{");
    });

    it("관계 파일을 읽지 못하면 경고하고 관계 없이 연다", async () => {
      await saveFixture();
      const plain = await openPersona("rapi", { ...deps(dir), clock: () => now });
      if (!plain.ok) throw new Error("열려야 합니다");
      await mkdir(relationshipPath("rapi", dir));
      const warnings: string[] = [];
      const result = await openPersona("rapi", { ...deps(dir), clock: () => now, onWarning: (text) => warnings.push(text) });
      if (!result.ok) throw new Error("열려야 합니다");
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toMatch(/^관계 파일을 읽지 못해 이번 실행은 관계 없이 시작합니다: .*EISDIR/);
      expect(result.relationship.report()).toMatch(/^관계 파일을 읽지 못해 이번 실행은 관계 없이 시작했어요: .*EISDIR/);
      expect(result.relationship.hasPendingProposal()).toBe(false);
      expect(result.runtime.systemAppend).toBe(plain.runtime.systemAppend);
    });

    it("대기 제안이 있는 파일이면 hasPendingProposal이 참이다", async () => {
      await saveFixture();
      const file = stageOneFile();
      // 대기 제안이 있어 needsProposal이 거짓이다(시작 때 백그라운드 제안·쓰기 없음).
      await writeRelationship({
        ...file,
        stages: {
          ...file.stages,
          pending: { stage: 1, text: "조금 가까워진 사이.", evidence: [], createdAt: "2026-12-13T00:00:00.000Z", request: null },
        },
      });
      const result = await openPersona("rapi", { ...deps(dir), clock: () => now });
      expect(result.ok && result.relationship.hasPendingProposal()).toBe(true);
    });

    it("기억을 따라잡아 기록하면 그 경험이 관계 원장에 들어간다", async () => {
      await saveFixture();
      const trackedSession = {
        sessionId: "old",
        cwd: "/other/project",
        cursor: null,
        failures: 0,
        lastSeenAt: new Date().toISOString(),
        lastReadAt: null,
        recordedUntil: new Date().toISOString(),
      };
      await saveMemories("rapi", { ...emptyMemoryFile(), sessions: [trackedSession] }, dir);
      const queryFn = vi.fn(() =>
        (async function* () {
          yield {
            type: "result",
            subtype: "success",
            structured_output: {
              experiences: [{ summary: "밤새 같이 버그를 잡았다", feeling: "…피곤해요.", importance: 2, intimacy: 3, trust: 0 }],
            },
            total_cost_usd: 0.001,
          } as unknown as SDKMessage;
        })(),
      );
      const message = (type: "user" | "assistant", uuid: string, text: string): SessionMessage => ({
        type,
        uuid,
        session_id: "old",
        message: { role: type, content: type === "user" ? text : [{ type: "text", text }] },
        parent_tool_use_id: null,
        parent_agent_id: null,
      });
      const readMessages = async () => [message("user", "m1", "버그 잡자"), message("assistant", "m2", "…네.")];
      await openPersona("rapi", { ...deps(dir), queryFn, readMessages });
      await vi.waitFor(async () => {
        const { file: memories } = await loadMemories("rapi", dir);
        const recorded = memories.experiences[0];
        expect(recorded?.summary).toBe("밤새 같이 버그를 잡았다");
        const saved = await readRelationship();
        expect(saved.entries.map((entry) => entry.id)).toEqual([recorded?.id]);
      });
      await waitForRelationshipUnlocked(dir, "rapi");
    });

    it("기억 파일을 읽지 못해도 관계가 붙어 함께한 날을 기록한다", async () => {
      await saveFixture();
      await mkdir(memoriesPath("rapi", dir));
      const result = await openPersona("rapi", { ...deps(dir), clock: () => now });
      if (!result.ok) throw new Error("열려야 합니다");
      expect(result.relationship.report()).toContain("친밀도 10");
      await sendPrompt(result.runtime, "안녕");
      await waitForRelationshipIdle(dir, "rapi", localDateKey(now));
      expect((await readRelationship()).togetherDays).toEqual([localDateKey(now)]);
    });
  });
  describe("성장", () => {
    const now = new Date(2026, 11, 14, 10, 0);
    const grownSummary = "요즘은 칭찬을 들으면 고맙다고 말하는 후배 엔지니어";

    async function saveFixture(): Promise<PersonaProfile> {
      const profile = JSON.parse(await readFile(new URL("./fixtures/persona-rapi.json", import.meta.url), "utf8")) as PersonaProfile;
      await saveProfile(profile, dir);
      return profile;
    }

    function approvedSummaryFile(original: string): GrowthFile {
      return {
        ...emptyGrowthFile(),
        revision: 1,
        changes: [
          {
            id: "g-1",
            message: "칭찬을 받아들이게 됐어요",
            ops: [{ op: "set", path: "summary", before: original, base: original, after: grownSummary }],
            evidence: [],
            userReply: null,
            approvedAt: "2026-12-10T00:00:00.000Z",
          },
        ],
        lastDecisionAt: "2026-12-10T00:00:00.000Z",
      };
    }

    async function writeGrowth(file: GrowthFile): Promise<void> {
      await writeFile(growthPath("rapi", dir), JSON.stringify(file), "utf8");
    }

    async function waitForUnlocked(filePath: string): Promise<void> {
      await vi.waitFor(async () => {
        await expect(readdir(`${filePath}.lock`)).rejects.toThrow();
      });
    }

    const trackedSession = {
      sessionId: "old",
      cwd: "/other/project",
      cursor: null,
      failures: 0,
      // 주입 시계와 같은 시각이어야 저장 병합에서 커서가 밀리지 않는다.
      lastSeenAt: now.toISOString(),
      lastReadAt: null,
      recordedUntil: now.toISOString(),
    };

    const message = (type: "user" | "assistant", uuid: string, text: string): SessionMessage => ({
      type,
      uuid,
      session_id: "old",
      message: { role: type, content: type === "user" ? text : [{ type: "text", text }] },
      parent_tool_use_id: null,
      parent_agent_id: null,
    });

    function resultMessage(output: unknown): SDKMessage {
      return { type: "result", subtype: "success", structured_output: output, total_cost_usd: 0.001 } as unknown as SDKMessage;
    }

    it("growth 파일이 없으면 원본으로 열고 append가 그대로이며 current만 만든다", async () => {
      const profile = await saveFixture();
      const result = await openPersona("rapi", { ...deps(dir), clock: () => now });
      if (!result.ok) throw new Error("열려야 합니다");
      expect(result.runtime.snapshot().profile).toEqual(profile);
      expect(result.runtime.systemAppend).toBe(buildSystemAppend(profile, { memories: [] }, null, null));
      expect(JSON.parse(await readFile(currentProfilePath("rapi", dir), "utf8"))).toEqual(profile);
      await expect(readFile(growthPath("rapi", dir), "utf8")).rejects.toThrow();
      expect(result.growthTools?.allowedTools).toEqual(GROWTH_ALLOWED_TOOLS);
      expect(result.growth.report()).not.toMatch(/^성장 기능이 꺼져 있어요/);
    });

    it("승인된 summary 변경이 있으면 런타임과 append가 성장 값을 쓴다", async () => {
      const profile = await saveFixture();
      await writeGrowth(approvedSummaryFile(profile.summary));
      const result = await openPersona("rapi", { ...deps(dir), clock: () => now });
      if (!result.ok) throw new Error("열려야 합니다");
      expect(result.runtime.snapshot().profile.summary).toBe(grownSummary);
      expect(result.runtime.systemAppend).toContain(grownSummary);
      expect(result.runtime.systemAppend).not.toContain(profile.summary);
      await waitForUnlocked(growthPath("rapi", dir));
    });

    it("기억 기록기와 관계 추적기도 성장한 프로필을 받는다", async () => {
      const profile = await saveFixture();
      await writeGrowth(approvedSummaryFile(profile.summary));
      await saveMemories("rapi", { ...emptyMemoryFile(), sessions: [trackedSession] }, dir);
      // 1단계에 확정 서술이 없어 시작 때 단계 서술 제안을 만든다.
      const base = emptyRelationshipFile(DEFAULT_RELATIONSHIP_RULES);
      await writeFile(
        relationshipPath("rapi", dir),
        JSON.stringify({ ...base, snapshot: { ...base.snapshot, intimacy: 25, trust: 20, stage: 1 } }),
        "utf8",
      );
      const prompts: string[] = [];
      const queryFn: OneShotQueryFn = ({ prompt }) => {
        prompts.push(prompt);
        const output = prompt.includes("일기를 대신 정리한다")
          ? { experiences: [{ summary: "칭찬을 들었다", feeling: "…흥.", importance: 1, intimacy: 0, trust: 0 }] }
          : { text: "조금 가까워진 사이.", evidence: [] };
        return (async function* () {
          yield resultMessage(output);
        })();
      };
      const readMessages = async () => [message("user", "m1", "잘했어"), message("assistant", "m2", "…네.")];
      await openPersona("rapi", { ...deps(dir), queryFn, readMessages, clock: () => now });
      await vi.waitFor(async () => {
        const record = prompts.find((prompt) => prompt.includes("일기를 대신 정리한다"));
        const stage = prompts.find((prompt) => prompt.includes("지금 관계를 서술해 주세요"));
        expect(record).toContain(`라피: ${grownSummary}.`);
        expect(stage).toContain(`인격: 라피 — ${grownSummary}`);
        expect((await readRelationshipFile(dir, "rapi")).stages.pending?.text).toBe("조금 가까워진 사이.");
        const { file } = await loadMemories("rapi", dir);
        expect(file.sessions[0]?.cursor).toBe("m2");
      });
      await waitForRelationshipUnlocked(dir, "rapi");
      await waitForUnlocked(memoriesPath("rapi", dir));
      await waitForUnlocked(growthPath("rapi", dir));
    });

    it("대기 초안이 있으면 append에 마음에 담아 둔 변화를 넣는다", async () => {
      await saveFixture();
      await writeGrowth({
        ...emptyGrowthFile(),
        draft: {
          id: "d-1",
          createdAt: "2026-12-13T00:00:00.000Z",
          note: "요즘 조금 부드러워진 것 같아요",
          ops: [{ op: "add", path: "catchphrases", item: "…괜찮아요." }],
          evidence: [],
        },
      });
      const result = await openPersona("rapi", { ...deps(dir), clock: () => now });
      if (!result.ok) throw new Error("열려야 합니다");
      expect(result.runtime.systemAppend).toContain("## 마음에 담아 둔 변화");
      expect(result.runtime.systemAppend).toContain("- 메모: 요즘 조금 부드러워진 것 같아요");
      await waitForUnlocked(growthPath("rapi", dir));
    });

    it("growth 파일이 깨졌으면 경고하고 원본으로 열며 파일·도구를 건드리지 않는다", async () => {
      const profile = await saveFixture();
      await writeFile(growthPath("rapi", dir), "{", "utf8");
      const warnings: string[] = [];
      const result = await openPersona("rapi", { ...deps(dir), clock: () => now, onWarning: (text) => warnings.push(text) });
      if (!result.ok) throw new Error("열려야 합니다");
      expect(warnings).toEqual(["성장 파일을 읽지 못해 이번 실행은 원본 인격으로 시작합니다: 성장 파일이 깨졌습니다"]);
      expect(await readFile(growthPath("rapi", dir), "utf8")).toBe("{");
      expect(result.growthTools).toBeUndefined();
      expect(result.growth.report()).toBe("성장 기능이 꺼져 있어요: 성장 파일이 깨졌습니다");
      expect(result.runtime.snapshot().profile).toEqual(profile);
      await expect(readFile(currentProfilePath("rapi", dir), "utf8")).rejects.toThrow();
    });

    it("growth 파일을 읽지 못하면 오류 메시지로 경고하고 원본으로 연다", async () => {
      const profile = await saveFixture();
      await mkdir(growthPath("rapi", dir));
      const warnings: string[] = [];
      const result = await openPersona("rapi", { ...deps(dir), clock: () => now, onWarning: (text) => warnings.push(text) });
      if (!result.ok) throw new Error("열려야 합니다");
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toMatch(/^성장 파일을 읽지 못해 이번 실행은 원본 인격으로 시작합니다: .*EISDIR/);
      expect(result.growthTools).toBeUndefined();
      expect(result.growth.report()).toMatch(/^성장 기능이 꺼져 있어요: .*EISDIR/);
      expect(result.runtime.snapshot().profile).toEqual(profile);
    });

    it("기억 파일을 읽지 못해 기억 없이 여는 경로에서도 성장을 투사한다", async () => {
      const profile = await saveFixture();
      await writeGrowth(approvedSummaryFile(profile.summary));
      await mkdir(memoriesPath("rapi", dir));
      const result = await openPersona("rapi", { ...deps(dir), clock: () => now });
      if (!result.ok) throw new Error("열려야 합니다");
      expect(result.runtime.snapshot().profile.summary).toBe(grownSummary);
      expect(result.growthTools).toBeDefined();
      await waitForUnlocked(growthPath("rapi", dir));
    });

    it("기록한 기억이 관계와 성장 추적기 둘 다에 전달된다", async () => {
      await saveFixture();
      await saveMemories("rapi", { ...emptyMemoryFile(), sessions: [trackedSession] }, dir);
      await writeFile(growthRulesPath("rapi", dir), JSON.stringify({ minWeight: 2 }), "utf8");
      const prompts: string[] = [];
      const queryFn: OneShotQueryFn = ({ prompt }) => {
        prompts.push(prompt);
        const output = prompt.includes("일기를 대신 정리한다")
          ? { experiences: [{ summary: "밤새 같이 버그를 잡았다", feeling: "…피곤해요.", importance: 2, intimacy: 1, trust: 0 }] }
          : {
              change: true,
              note: "조금 달라졌어요",
              ops: [{ op: "add", path: "catchphrases", item: "…괜찮아요." }],
              evidence: [],
            };
        return (async function* () {
          yield resultMessage(output);
        })();
      };
      const readMessages = async () => [message("user", "m1", "버그 잡자"), message("assistant", "m2", "…네.")];
      await openPersona("rapi", { ...deps(dir), queryFn, readMessages, clock: () => now, newId: () => "g-test" });
      await vi.waitFor(async () => {
        const { file: memories } = await loadMemories("rapi", dir);
        const recorded = memories.experiences[0];
        expect(recorded?.summary).toBe("밤새 같이 버그를 잡았다");
        expect((await readRelationshipFile(dir, "rapi")).entries.map((entry) => entry.id)).toEqual([recorded?.id]);
        const growth = JSON.parse(await readFile(growthPath("rapi", dir), "utf8")) as GrowthFile;
        expect(growth.draft?.id).toBe("g-test");
      });
      const drafts = prompts.filter((prompt) => prompt.includes("함께한 경험으로 조금 달라졌는지"));
      expect(drafts).toHaveLength(1);
      expect(drafts[0]).toContain("밤새 같이 버그를 잡았다");
      await waitForRelationshipUnlocked(dir, "rapi");
      await waitForUnlocked(growthPath("rapi", dir));
    });
  });
});
