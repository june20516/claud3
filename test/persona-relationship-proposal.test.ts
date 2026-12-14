import { readFileSync } from "node:fs";
import type { Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Experience } from "../src/persona/memory/experience.js";
import { OneShotQueryError } from "../src/persona/oneShot.js";
import type { PersonaProfile } from "../src/persona/profile.js";
import { emptyRelationshipFile } from "../src/persona/relationship/ledger.js";
import type { RelationshipFile, StageProposal } from "../src/persona/relationship/ledger.js";
import {
  approvedFor,
  buildStageProposalInput,
  buildStageProposalPrompt,
  createStageProposalModel,
  hasFreshPending,
  needsProposal,
  parseStageProposal,
  proposalTargetStage,
  replacePending,
  selectProposalMemories,
  stageTextFor,
  STAGE_PROPOSAL_SCHEMA,
  withApproved,
  withPending,
  withProposalFailure,
} from "../src/persona/relationship/proposal.js";
import type { StageProposalInput } from "../src/persona/relationship/proposal.js";
import { DEFAULT_RELATIONSHIP_RULES } from "../src/persona/relationship/rules.js";
import { PROPOSAL_BUDGET_USD, PROPOSAL_TIMEOUT_MS } from "../src/persona/tuning.js";

const PROFILE = JSON.parse(
  readFileSync(new URL("./fixtures/persona-rapi.json", import.meta.url), "utf8"),
) as PersonaProfile;

function fileAt(stage: number, approvedStages: number[] = [], patch: Partial<RelationshipFile["stages"]> = {}) {
  const base = emptyRelationshipFile(DEFAULT_RELATIONSHIP_RULES);
  return {
    ...base,
    snapshot: { ...base.snapshot, stage, intimacy: 38.7, trust: 52.2 },
    stages: {
      ...base.stages,
      approved: approvedStages.map((s) => ({
        stage: s,
        text: `${s}단계 서술`,
        approvedAt: `2026-12-0${s}T09:00:00.000Z`,
        evidence: [`${s}단계 근거`],
      })),
      ...patch,
    },
  };
}

function proposal(stage: number, text = "새 서술"): StageProposal {
  return { stage, text, evidence: ["근거"], createdAt: "2026-12-10T09:00:00.000Z", request: null };
}

function experience(id: string, at: string, importance: 1 | 2 | 3, summary = id): Experience {
  return { id, summary, feeling: "소감", importance, at, sessionId: "s", moodReasons: [], moodDelta: { stress: 0, dopamine: 0 } };
}

describe("단계 상태 도우미", () => {
  it("stageTextFor는 스냅샷 단계 이하에서 가장 높은 확정 서술을 돌려준다", () => {
    expect(stageTextFor(fileAt(0, [1]))).toBeNull();
    expect(stageTextFor(fileAt(2, [1]))).toBe("1단계 서술");
    expect(stageTextFor(fileAt(2, [1, 3]))).toBe("1단계 서술");
    expect(stageTextFor(fileAt(1, [2]))).toBeNull();
  });

  it("approvedFor", () => {
    expect(approvedFor(fileAt(3, [1, 3]), 2)?.stage).toBe(1);
    expect(approvedFor(fileAt(3, [2]), 1)).toBeUndefined();
  });

  it("needsProposal", () => {
    expect(needsProposal(fileAt(2, [1]))).toBe(true);
    expect(needsProposal(fileAt(2, [1], { proposalFailures: 3 }))).toBe(false);
    expect(needsProposal(fileAt(2, [1], { pending: proposal(2) }))).toBe(false);
  });

  it("needsProposal은 현재 단계 이하에서 가장 높은 확정만 본다(더 높은 단계 확정은 무관)", () => {
    expect(needsProposal(fileAt(1, [2]))).toBe(true);
    expect(needsProposal(fileAt(2, [1, 3]))).toBe(true);
    expect(needsProposal(fileAt(2, [2, 3]))).toBe(false);
  });

  it("현재 단계보다 높은 대기는 낡은 것이라 새 제안을 막지 않는다. 현재 단계 이하 대기는 막는다", () => {
    expect(needsProposal(fileAt(1, [], { pending: proposal(2) }))).toBe(true);
    expect(needsProposal(fileAt(2, [1], { pending: proposal(1) }))).toBe(false);
  });

  it("hasFreshPending은 현재 단계 이하의 대기만 참이다", () => {
    expect(hasFreshPending(fileAt(1))).toBe(false);
    expect(hasFreshPending(fileAt(1, [], { pending: proposal(1) }))).toBe(true);
    expect(hasFreshPending(fileAt(1, [], { pending: proposal(2) }))).toBe(false);
  });

  it("proposalTargetStage는 스냅샷 단계를 규칙의 단계 수로 자른다", () => {
    const file = fileAt(3);
    expect(proposalTargetStage(file)).toBe(3);
    const shrunk = { ...file, snapshot: { ...file.snapshot, rules: { ...file.snapshot.rules, stages: [20, 30] } } };
    expect(proposalTargetStage(shrunk)).toBe(2);
    expect(needsProposal({ ...shrunk, stages: { ...shrunk.stages, approved: fileAt(0, [2]).stages.approved } })).toBe(false);
  });

  it("withPending은 대기가 비었고 확정보다 높은 단계일 때만 넣고 실패 횟수를 0으로 한다", () => {
    const file = fileAt(2, [1], { proposalFailures: 2 });
    const next = withPending(file, proposal(2));
    expect(next.stages.pending?.text).toBe("새 서술");
    expect(next.stages.proposalFailures).toBe(0);

    const withExisting = fileAt(2, [1], { pending: proposal(2, "다른 창") });
    expect(withPending(withExisting, proposal(2))).toBe(withExisting);
    expect(withPending(file, proposal(1))).toBe(file);
  });

  it("withPending은 낡은 대기(현재 단계보다 높은 단계)를 현재 단계 제안으로 바꾼다", () => {
    const stale = fileAt(1, [], { pending: proposal(2, "낡은 2단계") });
    expect(withPending(stale, proposal(1)).stages.pending?.stage).toBe(1);
  });

  it("withPending은 더 높은 단계만 확정돼 있어도 그 단계가 확정되지 않았으면 넣는다", () => {
    const file = fileAt(1, [2]);
    expect(withPending(file, proposal(1)).stages.pending?.stage).toBe(1);
  });

  it("replacePending은 무조건 바꾼다", () => {
    const file = fileAt(2, [1], { pending: proposal(2, "옛") });
    expect(replacePending(file, proposal(2, "새")).stages.pending?.text).toBe("새");
  });

  it("withApproved는 같은 단계 확정을 바꿔 넣고 대기를 비운다", () => {
    const base = fileAt(2, [1, 2], { pending: proposal(2) });
    const file = { ...base, stages: { ...base.stages, proposalFailures: 2 } };
    const now = new Date("2026-12-14T00:00:00.000Z");
    const next = withApproved(file, proposal(2, "고친 서술"), now);
    expect(next.stages.approved.map((a) => a.stage)).toEqual([1, 2]);
    expect(next.stages.approved[1]).toEqual({
      stage: 2,
      text: "고친 서술",
      approvedAt: now.toISOString(),
      evidence: ["근거"],
    });
    expect(next.stages.pending).toBeNull();
    expect(next.stages.proposalFailures).toBe(0);
  });

  it("withProposalFailure는 실패 횟수를 1 올린다", () => {
    expect(withProposalFailure(fileAt(2, [1])).stages.proposalFailures).toBe(1);
  });
});

describe("selectProposalMemories", () => {
  const items = [
    experience("old", "2026-12-01T00:00:00.000Z", 3),
    experience("low", "2026-12-05T00:00:00.000Z", 1),
    experience("mid-new", "2026-12-07T00:00:00.000Z", 2),
    experience("mid-old", "2026-12-06T00:00:00.000Z", 2),
  ];

  it("since 이후만 중요도 내림차순, 같으면 최근 순으로 고른다", () => {
    const ids = selectProposalMemories(items, "2026-12-01T00:00:00.000Z").map((e) => e.id);
    expect(ids).toEqual(["mid-new", "mid-old", "low"]);
  });

  it("since가 null이면 전체", () => {
    expect(selectProposalMemories(items, null)[0]?.id).toBe("old");
  });

  it("최대 15개", () => {
    const many = Array.from({ length: 20 }, (_, i) => experience(`e${i}`, `2026-12-${String(i + 1).padStart(2, "0")}T00:00:00.000Z`, 2));
    expect(selectProposalMemories(many, null)).toHaveLength(15);
  });
});

describe("buildStageProposalInput", () => {
  const memories = [
    experience("a", "2026-12-01T00:00:00.000Z", 2),
    experience("b", "2026-12-05T00:00:00.000Z", 2),
  ];

  it("확정이 없으면 이전 서술은 인격의 relationship이고 기억은 전체", () => {
    const input = buildStageProposalInput(fileAt(1), PROFILE, memories, 1, null);
    expect(input.previousText).toBe(PROFILE.relationship);
    expect(input.memories).toHaveLength(2);
    expect(input.intimacy).toBe(38.7);
    expect(input.trust).toBe(52.2);
    expect(input.stage).toBe(1);
  });

  it("1단계 확정이 있으면 그 서술과 그 이후 기억을 쓴다", () => {
    const file = fileAt(2, [1]);
    const input = buildStageProposalInput(file, PROFILE, memories, 2, "더 다정하게");
    expect(input.previousText).toBe("1단계 서술");
    expect(input.memories.map((e) => e.id)).toEqual(["b"]);
    expect(input.request).toBe("더 다정하게");
  });
});

describe("buildStageProposalPrompt", () => {
  const input: StageProposalInput = {
    profile: PROFILE,
    stage: 2,
    previousText: "이전 서술 문장",
    memories: [experience("m", "2026-12-18T12:00:00.000Z", 2, "밤새 같이 테스트를 고쳤다")],
    intimacy: 38.9,
    trust: 52.4,
    request: null,
  };

  it("필요한 정보와 지침을 담는다", () => {
    const prompt = buildStageProposalPrompt(input);
    for (const text of [
      PROFILE.displayName,
      PROFILE.summary,
      PROFILE.relationship,
      PROFILE.directions.calm.normal.tendency,
      "현재 단계: 2",
      "친밀도 38, 신뢰 52",
      "이전 서술 문장",
      "- 12/18 밤새 같이 테스트를 고쳤다 (소감)",
      "두세 문장",
      "200자 이내",
      "숫자를 쓰지 않는다",
      "근거 기억 요약 최대 3개",
    ]) {
      expect(prompt).toContain(text);
    }
    expect(prompt).not.toContain("사용자 요청:");
  });

  it("request가 있을 때만 요청 줄을 넣는다", () => {
    expect(buildStageProposalPrompt({ ...input, request: "더 다정하게" })).toContain("사용자 요청: 더 다정하게");
  });
});

describe("parseStageProposal", () => {
  it("공백을 다듬고 200자로 자르고 evidence를 걸러낸다", () => {
    expect(parseStageProposal({ text: "  서술  ", evidence: ["a", "", "b", "c", "d"] })).toEqual({
      text: "서술",
      evidence: ["a", "b", "c"],
    });
    expect(parseStageProposal({ text: "가".repeat(201), evidence: [] })?.text).toHaveLength(200);
    expect(parseStageProposal({ text: `${"가".repeat(199)} 나`, evidence: [] })?.text).toBe("가".repeat(199));
  });

  it("evidence가 배열이 아니면 빈 배열, text가 없거나 비면 undefined", () => {
    expect(parseStageProposal({ text: "서술", evidence: "x" })?.evidence).toEqual([]);
    expect(parseStageProposal({ evidence: [] })).toBeUndefined();
    expect(parseStageProposal({ text: "  ", evidence: [] })).toBeUndefined();
    expect(parseStageProposal(null)).toBeUndefined();
  });
});

describe("createStageProposalModel", () => {
  afterEach(() => vi.useRealTimers());

  const input: StageProposalInput = {
    profile: PROFILE,
    stage: 1,
    previousText: "x",
    memories: [],
    intimacy: 10,
    trust: 10,
    request: null,
  };

  function resultMessage(fields: Record<string, unknown>): SDKMessage {
    return { type: "result", ...fields } as unknown as SDKMessage;
  }

  it("Global Constraints의 옵션으로 부르고 성공 비용을 알린다", async () => {
    let seen: Options | undefined;
    let seenPrompt: unknown;
    const queryFn = (params: { prompt: string; options: Options }) => {
      seen = params.options;
      seenPrompt = params.prompt;
      return (async function* () {
        yield resultMessage({ subtype: "success", structured_output: { text: "서술", evidence: ["a"] }, total_cost_usd: 0.01 });
      })();
    };
    const costs: number[] = [];
    const draft = await createStageProposalModel(queryFn, { K: "v" }, (usd) => costs.push(usd))(input);
    expect(seenPrompt).toBe(buildStageProposalPrompt(input));
    expect(draft).toEqual({ text: "서술", evidence: ["a"] });
    expect(costs).toEqual([0.01]);
    expect(seen).toMatchObject({
      model: "claude-haiku-5-5",
      tools: [],
      settingSources: [],
      persistSession: false,
      maxTurns: 3,
      maxBudgetUsd: PROPOSAL_BUDGET_USD,
      env: { K: "v" },
      outputFormat: { type: "json_schema", schema: STAGE_PROPOSAL_SCHEMA },
    });
    expect(seen?.abortController).toBeInstanceOf(AbortController);
  });

  it("실패한 호출의 비용도 알린다", async () => {
    const queryFn = () =>
      (async function* () {
        yield resultMessage({ subtype: "error_max_turns", total_cost_usd: 0.03 });
      })();
    const costs: number[] = [];
    await expect(createStageProposalModel(queryFn, {}, (usd) => costs.push(usd))(input)).rejects.toBeInstanceOf(
      OneShotQueryError,
    );
    expect(costs).toEqual([0.03]);
  });

  it("해석할 수 없는 출력이면 던진다", async () => {
    const queryFn = () =>
      (async function* () {
        yield resultMessage({ subtype: "success", structured_output: { text: "" }, total_cost_usd: 0 });
      })();
    await expect(createStageProposalModel(queryFn, {}, () => {})(input)).rejects.toThrow("단계 서술 형식이 맞지 않습니다");
  });

  it("넘긴 signal이 abort되면 호출을 abort한다", async () => {
    let controller: AbortController | undefined;
    const queryFn = (params: { prompt: string; options: Options }) => {
      controller = params.options.abortController;
      return (async function* () {
        await new Promise<never>(() => {});
      })();
    };
    const outer = new AbortController();
    void createStageProposalModel(queryFn, {}, () => {})(input, outer.signal);
    await vi.waitFor(() => expect(controller).toBeDefined());
    expect(controller?.signal.aborted).toBe(false);
    outer.abort();
    expect(controller?.signal.aborted).toBe(true);
  });

  it("이미 abort된 signal이면 시작부터 abort된 상태로 부른다", async () => {
    let controller: AbortController | undefined;
    const queryFn = (params: { prompt: string; options: Options }) => {
      controller = params.options.abortController;
      return (async function* () {
        yield resultMessage({ subtype: "success", structured_output: { text: "서술", evidence: [] }, total_cost_usd: 0 });
      })();
    };
    const outer = new AbortController();
    outer.abort();
    await createStageProposalModel(queryFn, {}, () => {})(input, outer.signal).catch(() => undefined);
    expect(controller?.signal.aborted).toBe(true);
  });

  it("시간 제한이 지나면 abort한다", async () => {
    vi.useFakeTimers();
    let controller: AbortController | undefined;
    const queryFn = (params: { prompt: string; options: Options }) => {
      controller = params.options.abortController;
      return (async function* () {
        await new Promise<never>(() => {});
      })();
    };
    void createStageProposalModel(queryFn, {}, () => {})(input);
    await vi.advanceTimersByTimeAsync(PROPOSAL_TIMEOUT_MS - 1);
    expect(controller?.signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(controller?.signal.aborted).toBe(true);
  });
});
