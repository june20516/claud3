import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildSheetPrompt, createConditionSheet, summarizeSheet } from "../src/persona/condition/create.js";
import type { ConditionCreateDeps } from "../src/persona/condition/create.js";
import type { ConditionSheetDraft } from "../src/persona/condition/sheet.js";
import { conditionSheetPath, conditionStatePath } from "../src/persona/condition/store.js";
import type { PersonaCreateIo } from "../src/persona/create.js";
import type { OneShotQueryFn } from "../src/persona/oneShot.js";
import { DIRECTIONS } from "../src/persona/profile.js";
import type { PersonaProfile } from "../src/persona/profile.js";
import { saveProfile } from "../src/persona/store.js";
import { SHEET_BUDGET_USD, SHEET_TIMEOUT_MS } from "../src/persona/tuning.js";
import type { UserQuestionAnswers, UserQuestionRequest } from "../src/types.js";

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

function success(output: unknown, cost = 0.01): SDKMessage {
  return { type: "result", subtype: "success", structured_output: output, total_cost_usd: cost, uuid: "u", session_id: "s" } as unknown as SDKMessage;
}

function failure(subtype: string, cost: number): SDKMessage {
  return { type: "result", subtype, total_cost_usd: cost, uuid: "u", session_id: "s" } as unknown as SDKMessage;
}

/** 호출마다 다음 메시지 묶음을 낸다. 받은 호출은 calls에 쌓인다. */
function fakeQuery(replies: SDKMessage[]) {
  const calls: { prompt: string; options: Options }[] = [];
  const queryFn: OneShotQueryFn = (params) => {
    calls.push(params);
    const reply = replies[Math.min(calls.length - 1, replies.length - 1)]!;
    return (async function* () {
      yield reply;
    })();
  };
  return { queryFn, calls };
}

describe("buildSheetPrompt", () => {
  it("인격 정보와 범위 문구를 담고, 요청이 있으면 사용자 요청 줄을 붙인다", () => {
    const prompt = buildSheetPrompt(FIXTURE);
    for (const text of ["rapi", "라피", FIXTURE.summary, "칭찬을 숨기려다 실패한다", "dailyChance는 0~0.2", "연휴 날짜는 만들지 말고"]) {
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

  function deps(queryFn: OneShotQueryFn): ConditionCreateDeps {
    return {
      queryFn,
      env: {},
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
    const { queryFn, calls } = fakeQuery([success(DRAFT, 0.02)]);
    await writeFile(conditionStatePath("rapi", dir), "{}");
    await createConditionSheet("rapi", io(["저장"]).io, deps(queryFn));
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
    expect(costs).toEqual([0.02]);
    expect(calls[0]!.options).toMatchObject({
      model: "claude-haiku-5-5",
      tools: [],
      settingSources: [],
      persistSession: false,
      maxTurns: 3,
      maxBudgetUsd: SHEET_BUDGET_USD,
    });
    expect(calls[0]!.options.abortController).toBeInstanceOf(AbortController);
  });

  it("런타임 반영이 실패하면 알리고 저장 완료 안내는 이어 간다", async () => {
    const { queryFn } = fakeQuery([success(DRAFT)]);
    const onSaved = async (): Promise<void> => {
      throw new Error("런타임 고장");
    };
    await createConditionSheet("rapi", io(["저장"]).io, { ...deps(queryFn), onSaved });
    expect(printed.slice(-2)).toEqual([
      "런타임 반영 실패: 런타임 고장",
      `컨디션 시트를 저장했어요: ${conditionSheetPath("rapi", dir)}`,
    ]);
  });

  it("상태 파일을 지운 뒤 onSaved를 부르고, 런타임 반영이 끝나야 저장 안내를 한다", async () => {
    const { queryFn } = fakeQuery([success(DRAFT)]);
    await writeFile(conditionStatePath("rapi", dir), "{}");
    let stateExisted: boolean | undefined;
    const onSaved = async (): Promise<void> => {
      stateExisted = await exists(conditionStatePath("rapi", dir));
      await new Promise((resolve) => setTimeout(resolve, 0));
      printed.push("반영 끝");
    };
    await createConditionSheet("rapi", io(["저장"]).io, { ...deps(queryFn), onSaved });
    expect(stateExisted).toBe(false);
    expect(printed.slice(-2)).toEqual(["반영 끝", `컨디션 시트를 저장했어요: ${conditionSheetPath("rapi", dir)}`]);
  });

  it("상태 파일을 지우지 못해도 알리고 저장 완료까지 이어 간다", async () => {
    // 상태 경로가 비어 있지 않은 디렉터리라 rm이 실패한다.
    await mkdir(conditionStatePath("rapi", dir));
    await writeFile(join(conditionStatePath("rapi", dir), "x"), "x");
    const { queryFn } = fakeQuery([success(DRAFT)]);
    await createConditionSheet("rapi", io(["저장"]).io, deps(queryFn));
    const file = conditionSheetPath("rapi", dir);
    expect(printed.some((text) => text.startsWith("컨디션 상태 파일을 지우지 못했어요: "))).toBe(true);
    expect(saved).toHaveLength(1);
    expect(printed.at(-1)).toBe(`컨디션 시트를 저장했어요: ${file}`);
  });

  it("다시 만들기 답과 직접 쓴 글은 다음 호출에 반영한다", async () => {
    const { queryFn, calls } = fakeQuery([success(DRAFT)]);
    await createConditionSheet("rapi", io(["다시 만들기", "감기 말고 두통으로", "저장"]).io, deps(queryFn));
    expect(calls).toHaveLength(3);
    expect(calls[1]!.prompt).not.toContain("사용자 요청:");
    expect(calls[2]!.prompt).toContain("사용자 요청: 감기 말고 두통으로");
    expect(await exists(conditionSheetPath("rapi", dir))).toBe(true);
  });

  it.each([["취소"], [undefined]])("저장 질문에서 %s이면 취소한다", async (answer) => {
    const { queryFn } = fakeQuery([success(DRAFT)]);
    await createConditionSheet("rapi", io([answer]).io, deps(queryFn));
    expect(printed.at(-1)).toBe("컨디션 시트 만들기를 취소했어요");
    expect(await exists(conditionSheetPath("rapi", dir))).toBe(false);
    expect(saved).toEqual([]);
  });

  it("시트가 있으면 덮어쓸지 묻고, 취소면 기존 파일을 그대로 둔다", async () => {
    await writeFile(conditionSheetPath("rapi", dir), "OLD");
    const { queryFn } = fakeQuery([success(DRAFT)]);
    const harness = io(["저장", "취소"]);
    await createConditionSheet("rapi", harness.io, deps(queryFn));
    expect(harness.asked).toEqual(["이 시트를 저장할까요?", "이미 있는 시트를 덮어쓸까요?"]);
    expect(await readFile(conditionSheetPath("rapi", dir), "utf8")).toBe("OLD");
    expect(printed.at(-1)).toBe("컨디션 시트 만들기를 취소했어요");
  });

  it("덮어쓰기를 고르면 저장한다", async () => {
    await writeFile(conditionSheetPath("rapi", dir), "OLD");
    const { queryFn } = fakeQuery([success(DRAFT)]);
    await createConditionSheet("rapi", io(["저장", "덮어쓰기"]).io, deps(queryFn));
    expect(JSON.parse(await readFile(conditionSheetPath("rapi", dir), "utf8")).persona).toBe("rapi");
  });

  it("검증에 실패하면 한 번 다시 요청하고, 두 번 실패하면 이유와 함께 끝낸다", async () => {
    const retry = fakeQuery([success(OUT_OF_RANGE, 0.01), success(DRAFT, 0.02)]);
    await createConditionSheet("rapi", io(["저장"]).io, deps(retry.queryFn));
    expect(retry.calls).toHaveLength(2);
    expect(retry.calls[0]!.prompt).not.toContain("이전 출력의 문제:");
    expect(retry.calls[1]!.prompt).toContain("이전 출력의 문제: rareEvents[0].dailyChance");
    expect(saved).toHaveLength(1);
    expect(costs).toEqual([0.01, 0.02]);

    printed = [];
    costs = [];
    const bad = fakeQuery([success(OUT_OF_RANGE, 0.01)]);
    await createConditionSheet("rapi", io([]).io, deps(bad.queryFn));
    expect(bad.calls).toHaveLength(2);
    expect(printed.at(-1)).toMatch(/^시트 초안을 만들지 못했어요: rareEvents\[0\]\.dailyChance/);
    expect(costs).toEqual([0.01, 0.01]);
  });

  it("OneShotQueryError는 subtype을 보이고 비용을 기록한다", async () => {
    const { queryFn, calls } = fakeQuery([failure("error_max_turns", 0.03)]);
    await createConditionSheet("rapi", io([]).io, deps(queryFn));
    expect(printed.at(-1)).toBe("시트 초안을 만들지 못했어요: error_max_turns");
    expect(costs).toEqual([0.03]);
    expect(calls).toHaveLength(1);
  });

  it("저장 질문에 공백만 답하면 요청 없이 다시 만든다", async () => {
    const { queryFn, calls } = fakeQuery([success(DRAFT)]);
    await createConditionSheet("rapi", io(["   ", "저장"]).io, deps(queryFn));
    expect(calls).toHaveLength(2);
    expect(calls[1]!.prompt).not.toContain("사용자 요청:");
  });

  it("직접 쓴 요청은 앞뒤 공백을 뗀다", async () => {
    const { queryFn, calls } = fakeQuery([success(DRAFT)]);
    await createConditionSheet("rapi", io([" 두통으로 ", "저장"]).io, deps(queryFn));
    expect(calls[1]!.prompt).toContain("사용자 요청: 두통으로");
    expect(calls[1]!.prompt).not.toContain("사용자 요청:  ");
  });

  it("인격 파일이 깨졌으면 첫 문제 이유를 붙여 안내한다", async () => {
    await writeFile(join(dir, "rapi.json"), "{깨짐");
    const { queryFn, calls } = fakeQuery([success(DRAFT)]);
    await createConditionSheet("rapi", io([]).io, deps(queryFn));
    expect(printed).toHaveLength(1);
    expect(printed[0]).toMatch(/^인격 "rapi"을 읽지 못했어요: JSON 형식 오류/);
    expect(calls).toHaveLength(0);
  });

  it("인격이 없으면 안내한다", async () => {
    const { queryFn, calls } = fakeQuery([success(DRAFT)]);
    await createConditionSheet("nobody", io([]).io, deps(queryFn));
    expect(printed).toEqual(['인격 "nobody"을 찾을 수 없어요.']);
    expect(calls).toHaveLength(0);
  });

  it("SHEET_TIMEOUT_MS가 지나면 Haiku 호출을 abort하고 실패 문구로 끝낸다", async () => {
    vi.useFakeTimers();
    try {
      let captured: AbortController | undefined;
      let started!: () => void;
      const startedPromise = new Promise<void>((resolve) => (started = resolve));
      const queryFn: OneShotQueryFn = (params) => {
        const abortController = params.options.abortController!;
        captured = abortController;
        return (async function* () {
          started();
          await new Promise<void>((_, reject) => {
            abortController.signal.addEventListener("abort", () => reject(new Error("가짜 호출이 abort로 끊김")), { once: true });
          });
          yield success(DRAFT);
        })();
      };
      const pending = createConditionSheet("rapi", io([]).io, deps(queryFn));
      await startedPromise;
      await vi.advanceTimersByTimeAsync(SHEET_TIMEOUT_MS - 1);
      expect(captured?.signal.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await pending;
      expect(captured?.signal.aborted).toBe(true);
      // 실패 문구의 이유는 호출이 던진 오류 메시지를 errorReason으로 옮긴 것이다.
      expect(printed.at(-1)).toBe("시트 초안을 만들지 못했어요: 가짜 호출이 abort로 끊김");
      expect(await exists(conditionSheetPath("rapi", dir))).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("생성 중 중단하면 취소 문구로 끝내고 파일을 만들지 않는다", async () => {
    const controller = new AbortController();
    let captured: AbortController | undefined;
    const queryFn: OneShotQueryFn = (params) => {
      captured = params.options.abortController;
      return (async function* () {
        controller.abort();
        throw new Error("aborted");
        yield success(DRAFT);
      })();
    };
    await createConditionSheet("rapi", io([], controller.signal).io, deps(queryFn));
    // io.signal abort가 Haiku 호출의 abortController로 이어져야 한다.
    expect(captured?.signal.aborted).toBe(true);
    expect(printed.at(-1)).toBe("컨디션 시트 만들기를 취소했어요");
    expect(await exists(conditionSheetPath("rapi", dir))).toBe(false);
  });
});
