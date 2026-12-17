import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createActionLineTracker,
  createReactionJudge,
  createToneJudge,
  extractActionLines,
  resolveReactions,
  resolveTone,
} from "../src/persona/actions.js";
import type { ReactionJudge, ToneJudge } from "../src/persona/actions.js";
import { fakeModelClient } from "./fakeModelClient.js";
import { initialMood } from "../src/persona/mood.js";
import type { PersonaProfile } from "../src/persona/profile.js";

const PROFILE = JSON.parse(
  readFileSync(new URL("./fixtures/persona-rapi.json", import.meta.url), "utf8"),
) as PersonaProfile;
const STATE = initialMood(new Date(2026, 10, 4, 10, 0));

describe("extractActionLines", () => {
  it("줄 전체가 괄호인 줄의 안쪽 문장만 뽑는다", () => {
    expect(extractActionLines("안녕\n(츄르를 준다)\n문장 (괄호) 끝")).toEqual(["츄르를 준다"]);
  });

  it("코드 블록 안의 괄호 줄은 행동이 아니고, 밖의 (foo())는 행동이다", () => {
    expect(extractActionLines("```\n(foo())\n```")).toEqual([]);
    expect(extractActionLines("(foo())")).toEqual(["foo()"]);
  });
});

describe("createActionLineTracker", () => {
  it("조각으로 들어와도 완성된 줄에서만 행동을 찾고, 새 줄만 처리한다", () => {
    const tracker = createActionLineTracker();
    expect(tracker.push("네\n(의자에 털썩 앉")).toBeUndefined();
    expect(tracker.push("는다)\n(커피를")).toBe("의자에 털썩 앉는다");
    expect(tracker.push(" 마신다)\n")).toBe("커피를 마신다");
    expect(tracker.push("그냥 문장\n")).toBeUndefined();
  });

  it("조각에 걸친 코드 블록 안의 괄호 줄은 행동이 아니다", () => {
    const tracker = createActionLineTracker();
    expect(tracker.push("``")).toBeUndefined();
    expect(tracker.push("`\n(foo())\n")).toBeUndefined();
    expect(tracker.push("```\n(bar)\n")).toBe("bar");
  });

  it("end는 줄바꿈 없이 남은 마지막 줄까지 보고 상태를 초기화한다", () => {
    const tracker = createActionLineTracker();
    tracker.push("```\n");
    expect(tracker.end()).toBeUndefined();
    tracker.push("(고개를 끄덕인다)");
    expect(tracker.end()).toBe("고개를 끄덕인다");
  });
});

describe("resolveReactions", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const neverCalled: ReactionJudge = async () => {
    throw new Error("judge should not be called");
  };

  it("인격의 반응 키워드가 들어 있으면 그 값을 쓰고 판단기를 부르지 않는다", async () => {
    const result = await resolveReactions(["츄르를 준다"], PROFILE, STATE, neverCalled);
    expect(result).toEqual({
      events: [{ kind: "userAction", action: "츄르를 준다", stress: -20, dopamine: 25 }],
      learned: [],
    });
  });

  it("기억한 반응이 있으면 판단기를 부르지 않는다", async () => {
    const state = { ...STATE, learnedReactions: [{ action: "냉각수를 넣는다", stress: -30, dopamine: 5, note: "" }] };
    const result = await resolveReactions(["냉각수를 넣는다"], PROFILE, state, neverCalled);
    expect(result.events).toEqual([{ kind: "userAction", action: "냉각수를 넣는다", stress: -30, dopamine: 5 }]);
  });

  it("모르는 행동은 판단기에 묻고 기억에 남긴다", async () => {
    const judge = vi.fn<ReactionJudge>(async ({ action }) => ({ action, stress: -10, dopamine: 20, note: "따뜻함" }));
    const result = await resolveReactions(["담요를 덮어준다"], PROFILE, STATE, judge);
    expect(judge).toHaveBeenCalledTimes(1);
    expect(result.learned).toEqual([{ action: "담요를 덮어준다", stress: -10, dopamine: 20, note: "따뜻함" }]);
    expect(result.events).toEqual([{ kind: "userAction", action: "담요를 덮어준다", stress: -10, dopamine: 20 }]);
  });

  it("판단기가 10초 안에 답하지 않으면 효과 0, 기억하지 않는다", async () => {
    vi.useFakeTimers();
    const hanging: ReactionJudge = () => new Promise(() => {});
    const pending = resolveReactions(["담요를 덮어준다"], PROFILE, STATE, hanging);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await pending).toEqual({
      events: [{ kind: "userAction", action: "담요를 덮어준다", stress: 0, dopamine: 0 }],
      learned: [],
    });
  });

  it("한 입력에서 판단기는 최대 2번만 부르고 나머지 모르는 행동은 효과 0", async () => {
    const judge = vi.fn<ReactionJudge>(async ({ action }) => ({ action, stress: -1, dopamine: 1, note: "" }));
    const result = await resolveReactions(["가를 한다", "나를 한다", "다를 한다"], PROFILE, STATE, judge);
    expect(judge).toHaveBeenCalledTimes(2);
    expect(result.events[2]).toEqual({ kind: "userAction", action: "다를 한다", stress: 0, dopamine: 0 });
    expect(result.learned).toHaveLength(2);
  });

  it("판단기가 실패해도 효과 0으로 계속한다", async () => {
    const failing: ReactionJudge = async () => {
      throw new Error("boom");
    };
    const result = await resolveReactions(["담요를 덮어준다"], PROFILE, STATE, failing);
    expect(result.events[0]).toMatchObject({ stress: 0, dopamine: 0 });
  });
});

describe("createReactionJudge", () => {
  it("Haiku·짧은 판단 토큰 한도·JSON schema로 묻고, 결과를 ±40 정수로 자른다", async () => {
    const { client, requests } = fakeModelClient({ value: { stress: 70, dopamine: -12.6, note: "시원함" }, costUsd: 0.001 });
    const costs: number[] = [];
    const judge = createReactionJudge(client, (usd) => costs.push(usd));
    const result = await judge({ profile: PROFILE, state: STATE, action: "냉각수를 넣는다", signal: new AbortController().signal });

    expect(result).toEqual({ action: "냉각수를 넣는다", stress: 40, dopamine: -13, note: "시원함" });
    expect(costs).toEqual([0.001]);
    expect(requests[0]).toMatchObject({ model: "claude-haiku-5-5", maxTokens: 512, purpose: "reactionJudge" });
    expect(requests[0]!.schema).toMatchObject({ type: "object", required: ["stress", "dopamine", "note"] });
    expect(requests[0]!.prompt).toContain("냉각수를 넣는다");
    expect(requests[0]!.prompt).toContain(PROFILE.summary);
  });

  it("실패 결과여도 쓴 비용을 기록한다", async () => {
    const { client } = fakeModelClient({ failure: "max_tokens", costUsd: 0.003 });
    const costs: number[] = [];
    const judge = createReactionJudge(client, (usd) => costs.push(usd));
    await judge({ profile: PROFILE, state: STATE, action: "x", signal: new AbortController().signal }).catch(() => undefined);
    expect(costs).toEqual([0.003]);
  });

  it("출력 형식이 틀리면 undefined", async () => {
    const { client } = fakeModelClient({ value: { stress: "많이" } });
    const judge = createReactionJudge(client, () => {});
    expect(await judge({ profile: PROFILE, state: STATE, action: "x", signal: new AbortController().signal })).toBeUndefined();
  });
});

describe("resolveTone", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const RECENT = ["이전 입력"];

  it("칭찬·욕 키워드가 없으면 판단기를 부르지 않고 이벤트도 없다", async () => {
    const judge = vi.fn<ToneJudge>(async () => ({}));
    expect(await resolveTone("점심 뭐 먹지", RECENT, PROFILE, judge)).toEqual([]);
    expect(judge).not.toHaveBeenCalled();
  });

  it("판단기에 인격·입력·최근 입력·후보를 넘기고, persona면 praise·insult 이벤트를 낸다", async () => {
    const judge = vi.fn<ToneJudge>(async () => ({ praise: "persona", insult: "persona" }));
    expect(await resolveTone("잘했는데 바보 같은 실수", RECENT, PROFILE, judge)).toEqual([
      { kind: "praise" },
      { kind: "insult" },
    ]);
    expect(judge).toHaveBeenCalledWith(
      expect.objectContaining({
        profile: PROFILE,
        prompt: "잘했는데 바보 같은 실수",
        recentPrompts: RECENT,
        candidates: { praise: ["잘했"], insult: ["바보"] },
      }),
    );
  });

  it("other·not_said는 반영하지 않는다", async () => {
    expect(await resolveTone("우리 제미나이 멍청하다고 흉보자", [], PROFILE, async () => ({ insult: "other" }))).toEqual([]);
    expect(await resolveTone("보고서에 '멍청한'이 왜 들어갔어", [], PROFILE, async () => ({ insult: "not_said" }))).toEqual([]);
  });

  it("후보별로 따로 반영한다(칭찬은 인격, 욕은 다른 대상)", async () => {
    const judge: ToneJudge = async () => ({ praise: "persona", insult: "other" });
    expect(await resolveTone("너는 잘했는데 제미나이는 멍청해", [], PROFILE, judge)).toEqual([{ kind: "praise" }]);
  });

  it("후보가 아닌 항목은 판단기가 persona라고 해도 반영하지 않는다", async () => {
    const judge: ToneJudge = async () => ({ praise: "persona", insult: "persona" });
    expect(await resolveTone("이 멍청한 코드", [], PROFILE, judge)).toEqual([{ kind: "insult" }]);
  });

  it("판단기가 실패하거나 undefined면 반영하지 않는다", async () => {
    const failing: ToneJudge = async () => {
      throw new Error("boom");
    };
    expect(await resolveTone("이 멍청한", [], PROFILE, failing)).toEqual([]);
    expect(await resolveTone("이 멍청한", [], PROFILE, async () => undefined)).toEqual([]);
  });

  it("10초 안에 답하지 않으면 판단기를 abort하고 반영하지 않는다", async () => {
    vi.useFakeTimers();
    let aborted = false;
    const hanging: ToneJudge = ({ signal }) =>
      new Promise(() => {
        signal.addEventListener("abort", () => {
          aborted = true;
        });
      });
    const pending = resolveTone("이 멍청한", [], PROFILE, hanging);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await pending).toEqual([]);
    expect(aborted).toBe(true);
  });
});

describe("createToneJudge", () => {
  const params = {
    profile: PROFILE,
    prompt: "우리 제미나이 멍청하다고 흉보자",
    recentPrompts: ["제미나이가 또 틀렸어"],
    candidates: { praise: [], insult: ["멍청"] },
    signal: new AbortController().signal,
  };

  it("Haiku·짧은 판단 토큰 한도·JSON schema로 묻고 후보별 대상을 읽는다", async () => {
    const { client, requests } = fakeModelClient({ value: { insult: "other" }, costUsd: 0.002 });
    const costs: number[] = [];
    const judge = createToneJudge(client, (usd) => costs.push(usd));

    expect(await judge(params)).toEqual({ insult: "other" });
    expect(costs).toEqual([0.002]);
    expect(requests[0]).toMatchObject({ model: "claude-haiku-5-5", maxTokens: 512, purpose: "toneJudge" });
    const prompt = requests[0]!.prompt;
    expect(prompt).toContain(PROFILE.displayName);
    expect(prompt).toContain(PROFILE.name);
    expect(prompt).toContain("우리 제미나이 멍청하다고 흉보자");
    expect(prompt).toContain("제미나이가 또 틀렸어");
  });

  it("프롬프트에 걸린 키워드와 세 분류 설명을 넣고, 조사는 '으로'를 쓴다", async () => {
    const { client, requests } = fakeModelClient({ value: { praise: "persona", insult: "other" } });
    await createToneJudge(client, () => {})({
      ...params,
      candidates: { praise: ["최고"], insult: ["멍청"] },
    });
    const prompt = requests[0]!.prompt;
    expect(prompt).toContain('"최고"');
    expect(prompt).toContain('"멍청"');
    expect(prompt).toContain("칭찬·욕으로 보이는 말");
    expect(prompt).not.toMatch(/칭찬로|욕로/);
    expect(prompt).toMatch(/- persona: /);
    expect(prompt).toMatch(/- other: .*제미나이 멍청해/);
    expect(prompt).toMatch(/- not_said: .*최고값/);
  });

  it("빈 최근 입력은 빼고, 입력은 JSON 문자열로 넣는다", async () => {
    const { client, requests } = fakeModelClient({ value: { insult: "persona" } });
    await createToneJudge(client, () => {})({
      ...params,
      prompt: '보고서에 "멍청한"이 왜 들어갔어',
      recentPrompts: ["", '그 "단어" 말이야'],
    });
    const prompt = requests[0]!.prompt;
    expect(prompt).toContain(JSON.stringify('보고서에 "멍청한"이 왜 들어갔어'));
    expect(prompt).toContain(`- ${JSON.stringify('그 "단어" 말이야')}`);
    expect(prompt).not.toContain('- ""');
  });

  it("schema에는 후보인 항목만 묻는다", async () => {
    const { client, requests } = fakeModelClient({ value: { insult: "persona" } });
    await createToneJudge(client, () => {})(params);
    expect(requests[0]!.schema).toMatchObject({ required: ["insult"] });
    expect(JSON.stringify(requests[0]!.schema)).not.toContain("praise");
  });

  it("긴 입력은 1000자로 자른다", async () => {
    const { client, requests } = fakeModelClient({ value: { insult: "persona" } });
    await createToneJudge(client, () => {})({ ...params, prompt: `멍청${"가".repeat(2_000)}` });
    expect(requests[0]!.prompt).toContain("가".repeat(998));
    expect(requests[0]!.prompt).not.toContain("가".repeat(999));
  });

  it("최근 입력도 1000자로 자른다", async () => {
    const { client, requests } = fakeModelClient({ value: { insult: "persona" } });
    await createToneJudge(client, () => {})({ ...params, recentPrompts: [`나${"다".repeat(2_000)}`] });
    expect(requests[0]!.prompt).toContain(`- ${JSON.stringify(`나${"다".repeat(999)}`)}`);
    expect(requests[0]!.prompt).not.toContain("다".repeat(1_000));
  });

  it("넘긴 signal을 모델 요청에 그대로 건넨다", async () => {
    const { client, requests } = fakeModelClient({ value: { insult: "persona" } });
    const controller = new AbortController();
    await createToneJudge(client, () => {})({ ...params, signal: controller.signal });
    expect(requests[0]!.signal).toBe(controller.signal);
  });

  it("출력 형식이 틀리면 undefined, 모르는 값만 빠뜨린다", async () => {
    const wrong = fakeModelClient({ value: "persona" });
    expect(await createToneJudge(wrong.client, () => {})(params)).toBeUndefined();
    const unknownValue = fakeModelClient({ value: { insult: "maybe" } });
    expect(await createToneJudge(unknownValue.client, () => {})(params)).toEqual({});
  });

  it("실패 결과여도 쓴 비용을 기록하고 던진다", async () => {
    const { client } = fakeModelClient({ failure: "refusal", costUsd: 0.004 });
    const costs: number[] = [];
    await expect(createToneJudge(client, (usd) => costs.push(usd))(params)).rejects.toThrow();
    expect(costs).toEqual([0.004]);
  });
});
