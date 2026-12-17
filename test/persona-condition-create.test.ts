import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildSheetPrompt, createConditionSheet, summarizeSheet } from "../src/persona/condition/create.js";
import type { ConditionCreateDeps } from "../src/persona/condition/create.js";
import { CONDITION_SHEET_PART_SCHEMAS } from "../src/persona/condition/sheet.js";
import type { ConditionSheetDraft } from "../src/persona/condition/sheet.js";
import { conditionSheetPath, conditionStatePath } from "../src/persona/condition/store.js";
import type { PersonaCreateIo } from "../src/persona/create.js";
import type { ModelClient, StructuredRequest, StructuredResult } from "../src/harness/model/client.js";
import { fakeModelClient } from "./fakeModelClient.js";
import type { FakeReply } from "./fakeModelClient.js";
import { DIRECTIONS } from "../src/persona/profile.js";
import type { PersonaProfile } from "../src/persona/profile.js";
import { saveProfile } from "../src/persona/store.js";
import { SHEET_TIMEOUT_MS } from "../src/persona/tuning.js";
import type { UserQuestionAnswers, UserQuestionRequest } from "../src/harness/prompts.js";

const FIXTURE = JSON.parse(
  await readFile(new URL("./fixtures/persona-rapi.json", import.meta.url), "utf8"),
) as PersonaProfile;

const DRAFT: ConditionSheetDraft = {
  daily: [{ start: "06:00", end: "10:00", effect: { baseline: { stress: 5, dopamine: -5 } } }],
  weekdays: { "1": { stressGain: 1.2 }, "5": { dopamineGain: 1.2 } },
  seasons: [{ months: [12, 1, 2], effect: { baseline: { stress: 3, dopamine: -3 } } }],
  holidays: { eve: { dopamineGain: 1.3 }, day: { dopamineGain: 1.2 }, after: { stressGain: 1.2 } },
  cycles: [],
  rareEvents: [
    {
      id: "cold",
      label: "감기",
      dailyChance: 0.1,
      overworkFactor: 2,
      durationDays: [2, 4],
      effect: { baseline: { stress: 10, dopamine: -10 } },
    },
  ],
};
const OUT_OF_RANGE = { ...DRAFT, rareEvents: [{ ...DRAFT.rareEvents[0]!, dailyChance: 0.9 }] };

/** 시도마다 두 부분(daily… / holidays…)을 차례로 묻는다. 시도별 응답을 두 부분 모두에 돌려준다. */
function sheetClient(...attempts: FakeReply[]) {
  return fakeModelClient(...attempts.flatMap((attempt) => [attempt, attempt]));
}

describe("buildSheetPrompt", () => {
  it("인격 정보와 범위 문구를 담고, 요청이 있으면 사용자 요청 줄을 붙인다", () => {
    const prompt = buildSheetPrompt(FIXTURE);
    for (const text of ["rapi", "라피", FIXTURE.summary, "칭찬을 숨기려다 실패한다", "dailyChance는 0~0.2", "연휴 날짜는 만들지 말고", "영향 없는 값은 baseline 0, 배율 1"]) {
      expect(prompt).toContain(text);
    }
    expect(prompt).not.toContain("사용자 요청:");
    // 평소(calm)와 네 방향의 성향은 서로 다른 줄이라 각각 한 번만 들어간다.
    for (const style of [FIXTURE.directions.calm, ...DIRECTIONS.map((direction) => FIXTURE.directions[direction])]) {
      expect(prompt.split(style.normal.tendency)).toHaveLength(2);
    }
    expect(buildSheetPrompt(FIXTURE, "두통으로")).toContain("사용자 요청: 두통으로");
  });
});

describe("summarizeSheet", () => {
  it("드문 사건과 시간대·요일·계절·연휴를 한 줄씩 낸다", () => {
    expect(summarizeSheet(DRAFT).split("\n")).toEqual([
      "시간대: 06:00~10:00",
      "요일: 월·금",
      "계절: 12·1·2월",
      "연휴: 전날·당일·다음 날",
      "- 감기: 하루 10%, 2~4일, 무리하면 최대 3배",
    ]);
  });

  it("항목이 없으면 그 줄을 내지 않는다", () => {
    expect(summarizeSheet({ ...DRAFT, daily: [], weekdays: {}, seasons: [], holidays: {} })).toBe(
      "- 감기: 하루 10%, 2~4일, 무리하면 최대 3배",
    );
  });
});

describe("createConditionSheet", () => {
  let dir: string;
  let printed: string[];
  let costs: number[];
  let saved: unknown[];

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "claud3-condition-create-"));
    await saveProfile(FIXTURE, dir);
    printed = [];
    costs = [];
    saved = [];
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  function deps(modelClient: ModelClient): ConditionCreateDeps {
    return {
      modelClient,
      onCost: (usd) => costs.push(usd),
      clock: () => new Date("2026-12-14T00:00:00.000Z"),
      dir,
      onSaved: async (sheet) => {
        saved.push(sheet);
      },
    };
  }

  /** 저장 질문과 덮어쓰기 질문에 차례로 답한다. undefined는 취소. */
  function io(answers: (string | undefined)[], signal = new AbortController().signal): { io: PersonaCreateIo; asked: string[] } {
    const asked: string[] = [];
    let index = 0;
    const ask = async ({ questions }: UserQuestionRequest): Promise<UserQuestionAnswers | undefined> => {
      const question = questions[0]!;
      asked.push(question.question);
      const answer = answers[index++];
      return answer === undefined ? undefined : { [question.question]: answer };
    };
    return { io: { ask, print: (text) => printed.push(text), signal }, asked };
  }

  async function exists(file: string): Promise<boolean> {
    return stat(file).then(
      () => true,
      () => false,
    );
  }

  it("저장하면 persona·version·createdAt을 붙여 쓰고 onSaved와 경로 안내를 한다", async () => {
    const { client, requests } = sheetClient({ value: DRAFT, costUsd: 0.02 });
    await writeFile(conditionStatePath("rapi", dir), "{}");
    await createConditionSheet("rapi", io(["저장"]).io, deps(client));
    const file = conditionSheetPath("rapi", dir);
    expect(JSON.parse(await readFile(file, "utf8"))).toMatchObject({
      version: 1,
      persona: "rapi",
      createdAt: "2026-12-14T00:00:00.000Z",
      rareEvents: DRAFT.rareEvents,
    });
    expect(saved).toHaveLength(1);
    expect(printed).toContain(`컨디션 시트를 저장했어요: ${file}`);
    expect(await exists(conditionStatePath("rapi", dir))).toBe(false);
    expect(costs).toEqual([0.02, 0.02]);
    expect(requests).toHaveLength(2);
    CONDITION_SHEET_PART_SCHEMAS.forEach((part, index) => {
      expect(requests[index]).toMatchObject({ model: "claude-haiku-5-5", schema: part.schema, maxTokens: 4096, purpose: "conditionSheet" });
      expect(requests[index]!.prompt).toContain(`이번에는 ${part.label} 만든다.`);
    });
    expect(requests[0]!.signal).toBeInstanceOf(AbortSignal);
  });

  it("런타임 반영이 실패하면 알리고 저장 완료 안내는 이어 간다", async () => {
    const { client } = sheetClient({ value: DRAFT });
    const onSaved = async (): Promise<void> => {
      throw new Error("런타임 고장");
    };
    await createConditionSheet("rapi", io(["저장"]).io, { ...deps(client), onSaved });
    expect(printed.slice(-2)).toEqual([
      "런타임 반영 실패: 런타임 고장",
      `컨디션 시트를 저장했어요: ${conditionSheetPath("rapi", dir)}`,
    ]);
  });

  it("상태 파일을 지운 뒤 onSaved를 부르고, 런타임 반영이 끝나야 저장 안내를 한다", async () => {
    const { client } = sheetClient({ value: DRAFT });
    await writeFile(conditionStatePath("rapi", dir), "{}");
    let stateExisted: boolean | undefined;
    const onSaved = async (): Promise<void> => {
      stateExisted = await exists(conditionStatePath("rapi", dir));
      await new Promise((resolve) => setTimeout(resolve, 0));
      printed.push("반영 끝");
    };
    await createConditionSheet("rapi", io(["저장"]).io, { ...deps(client), onSaved });
    expect(stateExisted).toBe(false);
    expect(printed.slice(-2)).toEqual(["반영 끝", `컨디션 시트를 저장했어요: ${conditionSheetPath("rapi", dir)}`]);
  });

  it("상태 파일을 지우지 못해도 알리고 저장 완료까지 이어 간다", async () => {
    // 상태 경로가 비어 있지 않은 디렉터리라 rm이 실패한다.
    await mkdir(conditionStatePath("rapi", dir));
    await writeFile(join(conditionStatePath("rapi", dir), "x"), "x");
    const { client } = sheetClient({ value: DRAFT });
    await createConditionSheet("rapi", io(["저장"]).io, deps(client));
    const file = conditionSheetPath("rapi", dir);
    expect(printed.some((text) => text.startsWith("컨디션 상태 파일을 지우지 못했어요: "))).toBe(true);
    expect(saved).toHaveLength(1);
    expect(printed.at(-1)).toBe(`컨디션 시트를 저장했어요: ${file}`);
  });

  it("다시 만들기 답과 직접 쓴 글은 다음 호출에 반영한다", async () => {
    const { client, requests } = sheetClient({ value: DRAFT });
    await createConditionSheet("rapi", io(["다시 만들기", "감기 말고 두통으로", "저장"]).io, deps(client));
    expect(requests).toHaveLength(6);
    expect(requests[2]!.prompt).not.toContain("사용자 요청:");
    expect(requests[4]!.prompt).toContain("사용자 요청: 감기 말고 두통으로");
    expect(await exists(conditionSheetPath("rapi", dir))).toBe(true);
  });

  it.each([["취소"], [undefined]])("저장 질문에서 %s이면 취소한다", async (answer) => {
    const { client } = sheetClient({ value: DRAFT });
    await createConditionSheet("rapi", io([answer]).io, deps(client));
    expect(printed.at(-1)).toBe("컨디션 시트 만들기를 취소했어요");
    expect(await exists(conditionSheetPath("rapi", dir))).toBe(false);
    expect(saved).toEqual([]);
  });

  it("시트가 있으면 덮어쓸지 묻고, 취소면 기존 파일을 그대로 둔다", async () => {
    await writeFile(conditionSheetPath("rapi", dir), "OLD");
    const { client } = sheetClient({ value: DRAFT });
    const harness = io(["저장", "취소"]);
    await createConditionSheet("rapi", harness.io, deps(client));
    expect(harness.asked).toEqual(["이 시트를 저장할까요?", "이미 있는 시트를 덮어쓸까요?"]);
    expect(await readFile(conditionSheetPath("rapi", dir), "utf8")).toBe("OLD");
    expect(printed.at(-1)).toBe("컨디션 시트 만들기를 취소했어요");
  });

  it("덮어쓰기를 고르면 저장한다", async () => {
    await writeFile(conditionSheetPath("rapi", dir), "OLD");
    const { client } = sheetClient({ value: DRAFT });
    await createConditionSheet("rapi", io(["저장", "덮어쓰기"]).io, deps(client));
    expect(JSON.parse(await readFile(conditionSheetPath("rapi", dir), "utf8")).persona).toBe("rapi");
  });

  it("검증에 실패하면 한 번 다시 요청하고, 두 번 실패하면 이유와 함께 끝낸다", async () => {
    const retry = sheetClient({ value: OUT_OF_RANGE, costUsd: 0.01 }, { value: DRAFT, costUsd: 0.02 });
    await createConditionSheet("rapi", io(["저장"]).io, deps(retry.client));
    expect(retry.requests).toHaveLength(4);
    expect(retry.requests[0]!.prompt).not.toContain("이전 출력의 문제:");
    expect(retry.requests[2]!.prompt).toContain("이전 출력의 문제: rareEvents[0].dailyChance");
    expect(saved).toHaveLength(1);
    expect(costs).toEqual([0.01, 0.01, 0.02, 0.02]);

    printed = [];
    costs = [];
    const bad = sheetClient({ value: OUT_OF_RANGE, costUsd: 0.01 });
    await createConditionSheet("rapi", io([]).io, deps(bad.client));
    expect(bad.requests).toHaveLength(4);
    expect(printed.at(-1)).toMatch(/^시트 초안을 만들지 못했어요: rareEvents\[0\]\.dailyChance/);
    expect(costs).toEqual([0.01, 0.01, 0.01, 0.01]);
  });

  it("ModelCallError는 reason을 보이고 비용을 기록한다", async () => {
    const { client, requests } = fakeModelClient({ failure: "max_tokens", costUsd: 0.03 });
    await createConditionSheet("rapi", io([]).io, deps(client));
    expect(printed.at(-1)).toBe("시트 초안을 만들지 못했어요: 출력 길이 한도 초과");
    expect(costs).toEqual([0.03]);
    expect(requests).toHaveLength(1);
  });

  it("둘째 부분 호출이 실패해도 첫째 부분 비용까지 기록한다", async () => {
    const { client, requests } = fakeModelClient({ value: DRAFT, costUsd: 0.02 }, { failure: "max_tokens", costUsd: 0.03 });
    await createConditionSheet("rapi", io([]).io, deps(client));
    expect(requests).toHaveLength(2);
    expect(costs).toEqual([0.02, 0.03]);
    expect(printed.at(-1)).toBe("시트 초안을 만들지 못했어요: 출력 길이 한도 초과");
  });

  it("저장 질문에 공백만 답하면 요청 없이 다시 만든다", async () => {
    const { client, requests } = sheetClient({ value: DRAFT });
    await createConditionSheet("rapi", io(["   ", "저장"]).io, deps(client));
    expect(requests).toHaveLength(4);
    expect(requests[2]!.prompt).not.toContain("사용자 요청:");
  });

  it("직접 쓴 요청은 앞뒤 공백을 뗀다", async () => {
    const { client, requests } = sheetClient({ value: DRAFT });
    await createConditionSheet("rapi", io([" 두통으로 ", "저장"]).io, deps(client));
    expect(requests[2]!.prompt).toContain("사용자 요청: 두통으로");
    expect(requests[2]!.prompt).not.toContain("사용자 요청:  ");
  });

  it("인격 파일이 깨졌으면 첫 문제 이유를 붙여 안내한다", async () => {
    await writeFile(join(dir, "rapi.json"), "{깨짐");
    const { client, requests } = sheetClient({ value: DRAFT });
    await createConditionSheet("rapi", io([]).io, deps(client));
    expect(printed).toHaveLength(1);
    expect(printed[0]).toMatch(/^인격 "rapi"을 읽지 못했어요: JSON 형식 오류/);
    expect(requests).toHaveLength(0);
  });

  it("인격이 없으면 안내한다", async () => {
    const { client, requests } = sheetClient({ value: DRAFT });
    await createConditionSheet("nobody", io([]).io, deps(client));
    expect(printed).toEqual(['인격 "nobody"을 찾을 수 없어요.']);
    expect(requests).toHaveLength(0);
  });

  it("SHEET_TIMEOUT_MS가 지나면 요청 signal을 abort하고 실패 문구로 끝낸다", async () => {
    vi.useFakeTimers();
    try {
      // 실제 어댑터처럼 signal이 abort되면 호출이 거부된다.
      const requests: StructuredRequest[] = [];
      let started!: () => void;
      const startedPromise = new Promise<void>((resolve) => (started = resolve));
      const client: ModelClient = {
        structured: (request) => {
          requests.push(request);
          started();
          return new Promise<StructuredResult>((_, reject) => {
            request.signal?.addEventListener("abort", () => reject(new Error("가짜 호출이 abort로 끊김")), { once: true });
          });
        },
      };
      const pending = createConditionSheet("rapi", io([]).io, deps(client));
      await startedPromise;
      await vi.advanceTimersByTimeAsync(SHEET_TIMEOUT_MS - 1);
      expect(requests[0]!.signal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await pending;
      expect(requests[0]!.signal?.aborted).toBe(true);
      // 시간 초과로 끊긴 것은 abort 오류 문구 대신 시간 초과로 알린다.
      expect(printed.at(-1)).toBe("시트 초안을 만들지 못했어요: 시간 초과(60초)");
      expect(await exists(conditionSheetPath("rapi", dir))).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("시간 제한은 부분 호출마다 따로 적용한다(첫 부분이 50초 걸려도 둘째 부분은 60초를 받는다)", async () => {
    vi.useFakeTimers();
    try {
      const requests: StructuredRequest[] = [];
      let firstStarted!: () => void;
      const firstStartedPromise = new Promise<void>((resolve) => (firstStarted = resolve));
      let secondStarted!: () => void;
      const secondStartedPromise = new Promise<void>((resolve) => (secondStarted = resolve));
      const client: ModelClient = {
        structured: (request) => {
          requests.push(request);
          if (requests.length === 1) {
            firstStarted();
            return new Promise<StructuredResult>((resolve) =>
              setTimeout(() => resolve({ value: DRAFT, usage: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 }, costUsd: 0 }), 50_000),
            );
          }
          secondStarted();
          return new Promise<StructuredResult>((_, reject) => {
            request.signal?.addEventListener("abort", () => reject(new Error("abort")), { once: true });
          });
        },
      };
      const pending = createConditionSheet("rapi", io([]).io, deps(client));
      await firstStartedPromise;
      await vi.advanceTimersByTimeAsync(50_000);
      await secondStartedPromise;
      // 합계 기준이면 여기(전체 60초)서 이미 끊긴다.
      await vi.advanceTimersByTimeAsync(SHEET_TIMEOUT_MS - 1);
      expect(requests[1]!.signal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await pending;
      expect(requests[1]!.signal?.aborted).toBe(true);
      expect(printed.at(-1)).toBe("시트 초안을 만들지 못했어요: 시간 초과(60초)");
    } finally {
      vi.useRealTimers();
    }
  });

  it("생성 중 중단하면 취소 문구로 끝내고 파일을 만들지 않는다", async () => {
    const controller = new AbortController();
    const requests: StructuredRequest[] = [];
    const client: ModelClient = {
      structured: async (request) => {
        requests.push(request);
        controller.abort();
        throw new Error("aborted");
      },
    };
    await createConditionSheet("rapi", io([], controller.signal).io, deps(client));
    // io.signal abort가 모델 요청의 signal로 이어져야 한다.
    expect(requests[0]!.signal?.aborted).toBe(true);
    expect(printed.at(-1)).toBe("컨디션 시트 만들기를 취소했어요");
    expect(await exists(conditionSheetPath("rapi", dir))).toBe(false);
  });
});
