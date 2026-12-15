import { readFileSync } from "node:fs";
import type { Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LIST_PATHS, TEXT_PATHS, pathLabel } from "../src/persona/growth/changes.js";
import type { ChangeSet, GrowthEvent } from "../src/persona/growth/ledger.js";
import { emptyGrowthFile } from "../src/persona/growth/ledger.js";
import type { GrowthFile } from "../src/persona/growth/ledger.js";
import {
  GROWTH_DRAFT_SCHEMA,
  buildGrowthDraftPrompt,
  createGrowthDraftModel,
  draftWeight,
  parseGrowthDraft,
  recentHistoryLines,
  selectDraftMemories,
  shouldDraft,
} from "../src/persona/growth/draft.js";
import type { GrowthDraftInput } from "../src/persona/growth/draft.js";
import { DEFAULT_GROWTH_RULES } from "../src/persona/growth/rules.js";
import type { Experience } from "../src/persona/memory/experience.js";
import { OneShotQueryError } from "../src/persona/oneShot.js";
import type { PersonaProfile } from "../src/persona/profile.js";
import { formatMemoryDate } from "../src/persona/prompt.js";
import { GROWTH_DRAFT_MEMORIES, GROWTH_EVIDENCE_MAX, GROWTH_RECENT_HISTORY, PROPOSAL_BUDGET_USD, PROPOSAL_TIMEOUT_MS } from "../src/persona/tuning.js";

const PROFILE = JSON.parse(
  readFileSync(new URL("./fixtures/persona-rapi.json", import.meta.url), "utf8"),
) as PersonaProfile;

function experience(id: string, at: string, importance: 1 | 2 | 3 = 3, summary = `${id} 요약`): Experience {
  return { id, summary, feeling: `${id} 소감`, importance, at, sessionId: "s", moodReasons: [], moodDelta: { stress: 0, dopamine: 0 } };
}

function growthFile(patch: Partial<GrowthFile> = {}): GrowthFile {
  return { ...emptyGrowthFile(), ...patch };
}

const NOW = new Date("2026-12-20T12:00:00.000Z");
const FOUR = [1, 2, 3, 4].map((n) => experience(`e${n}`, `2026-12-1${n}T12:00:00.000Z`));

describe("draftWeight", () => {
  it("lastCheckedAt이 null이면 전체 중요도를 더한다", () => {
    expect(draftWeight(growthFile(), FOUR)).toBe(12);
  });

  it("lastCheckedAt 이전·같은 시각 기억은 세지 않는다", () => {
    const file = growthFile({ lastCheckedAt: "2026-12-12T12:00:00.000Z" });
    expect(draftWeight(file, FOUR)).toBe(6);
  });
});

describe("shouldDraft", () => {
  it("중요도 합이 minWeight 이상이면 true, 모자라면 false", () => {
    expect(shouldDraft(growthFile(), DEFAULT_GROWTH_RULES, FOUR, NOW)).toBe(true);
    expect(shouldDraft(growthFile(), DEFAULT_GROWTH_RULES, FOUR.slice(0, 3), NOW)).toBe(false);
  });

  it("lastCheckedAt 이전 기억은 가중치에 세지 않는다", () => {
    const file = growthFile({ lastCheckedAt: "2026-12-11T12:00:00.000Z" });
    expect(shouldDraft(file, DEFAULT_GROWTH_RULES, FOUR, NOW)).toBe(false);
  });

  it("마지막 결정 뒤 minDays 미만이면 false, 정확히 minDays면 true", () => {
    const sixDays = new Date(NOW.getTime() - (6 * 24 + 23) * 3_600_000).toISOString();
    const sevenDays = new Date(NOW.getTime() - 7 * 24 * 3_600_000).toISOString();
    expect(shouldDraft(growthFile({ lastDecisionAt: sixDays }), DEFAULT_GROWTH_RULES, FOUR, NOW)).toBe(false);
    expect(shouldDraft(growthFile({ lastDecisionAt: sevenDays }), DEFAULT_GROWTH_RULES, FOUR, NOW)).toBe(true);
  });

  it("이미 초안이 있으면 false", () => {
    const draft = { id: "d1", createdAt: "2026-12-19T12:00:00.000Z", note: "n", ops: [], evidence: [] };
    expect(shouldDraft(growthFile({ draft }), DEFAULT_GROWTH_RULES, FOUR, NOW)).toBe(false);
  });
});

describe("selectDraftMemories", () => {
  it("since 이후 기억만, 중요도 내림 → 최근 순으로 고른다", () => {
    const list = [
      experience("old", "2026-12-01T12:00:00.000Z", 3),
      experience("low", "2026-12-12T12:00:00.000Z", 1),
      experience("mid-old", "2026-12-10T12:00:00.000Z", 2),
      experience("mid-new", "2026-12-11T12:00:00.000Z", 2),
      experience("top", "2026-12-05T12:00:00.000Z", 3),
    ];
    const ids = selectDraftMemories(list, "2026-12-02T00:00:00.000Z").map((item) => item.id);
    expect(ids).toEqual(["top", "mid-new", "mid-old", "low"]);
  });

  it("since가 null이면 전체, 최대 GROWTH_DRAFT_MEMORIES개", () => {
    const many = Array.from({ length: 25 }, (_, i) =>
      experience(`m${i}`, new Date(Date.UTC(2026, 11, 1, 12, i)).toISOString(), 2),
    );
    const picked = selectDraftMemories(many, null);
    expect(picked).toHaveLength(GROWTH_DRAFT_MEMORIES);
    expect(picked[0].id).toBe("m24");
  });
});

describe("recentHistoryLines", () => {
  const approved = (id: string, at: string, message: string, extra: Partial<ChangeSet> = {}): ChangeSet => ({
    id,
    message,
    ops: [{ op: "add", path: "catchphrases", item: "좋아요" }],
    evidence: [],
    userReply: null,
    approvedAt: at,
    ...extra,
  });
  const event = (kind: GrowthEvent["kind"], at: string, detail?: string): GrowthEvent => ({ kind, at, ...(detail === undefined ? {} : { detail }) });

  it("승인·거절·철회를 시각순으로 섞어 `날짜 종류: 내용` 줄로 낸다", () => {
    const file = growthFile({
      changes: [approved("c1", "2026-12-03T12:00:00.000Z", "말버릇이 늘었어요")],
      history: [
        event("declined", "2026-12-05T12:00:00.000Z", "소개를 더 차갑게"),
        event("withdrawn", "2026-12-02T12:00:00.000Z", "말투 예시 삭제"),
        event("nothing", "2026-12-04T12:00:00.000Z"),
        event("approved", "2026-12-03T12:00:00.000Z", "중복되면 안 됨"),
      ],
    });
    expect(recentHistoryLines(file)).toEqual([
      `${formatMemoryDate("2026-12-02T12:00:00.000Z")} 철회: 말투 예시 삭제`,
      `${formatMemoryDate("2026-12-03T12:00:00.000Z")} 승인: 말버릇이 늘었어요 — 말버릇 추가: "좋아요"`,
      `${formatMemoryDate("2026-12-05T12:00:00.000Z")} 거절: 소개를 더 차갑게`,
    ]);
  });

  it("되돌린 묶음은 빼고, detail이 없으면 (내용 없음)", () => {
    const file = growthFile({
      changes: [approved("c1", "2026-12-03T12:00:00.000Z", "되돌림", { revertedAt: "2026-12-04T12:00:00.000Z" })],
      history: [event("declined", "2026-12-05T12:00:00.000Z")],
    });
    expect(recentHistoryLines(file)).toEqual([`${formatMemoryDate("2026-12-05T12:00:00.000Z")} 거절: (내용 없음)`]);
  });

  it("마지막 GROWTH_RECENT_HISTORY개만 오래된 것부터 낸다", () => {
    const history = Array.from({ length: 8 }, (_, i) => event("declined", `2026-12-0${i + 1}T12:00:00.000Z`, `d${i}`));
    const lines = recentHistoryLines(growthFile({ history }));
    expect(lines).toHaveLength(GROWTH_RECENT_HISTORY);
    expect(lines[0]).toContain("d3");
    expect(lines[4]).toContain("d7");
  });
});

describe("buildGrowthDraftPrompt", () => {
  const input: GrowthDraftInput = {
    profile: PROFILE,
    memories: [experience("e1", "2026-12-18T12:00:00.000Z", 3, "배포를 같이 끝냈다")],
    stageText: "서로 편해진 사이",
    recent: ["12/01 거절: 소개를 더 차갑게"],
    maxOps: 3,
  };
  const prompt = buildGrowthDraftPrompt(input);

  it("이름과 바꿀 수 있는 필드를 라벨·경로·값과 함께 낸다", () => {
    expect(prompt).toContain(PROFILE.displayName);
    for (const path of [...TEXT_PATHS, ...LIST_PATHS]) {
      expect(prompt).toContain(`${pathLabel(path)} (${path})`);
    }
    expect(prompt).toContain(PROFILE.summary);
    expect(prompt).toContain(PROFILE.directions.calm.normal.tendency);
    expect(prompt).toContain(PROFILE.reactions[0].keywords[0]);
    expect(prompt).toContain(PROFILE.directions.calm.normal.examples[0].line);
  });

  it("기억 줄과 최근 이력, 관계 서술을 넣는다", () => {
    expect(prompt).toContain(`- [e1] ${formatMemoryDate("2026-12-18T12:00:00.000Z")} 배포를 같이 끝냈다 (e1 소감)`);
    expect(prompt).toContain("12/01 거절: 소개를 더 차갑게");
    expect(prompt).toContain("지금의 관계: 서로 편해진 사이");
  });

  it("stageText가 없으면 관계 줄을 넣지 않고 이력이 없으면 (없음)", () => {
    const bare = buildGrowthDraftPrompt({ ...input, stageText: null, recent: [] });
    expect(bare).not.toContain("지금의 관계");
    expect(bare).toContain("최근 이력");
    expect(bare).toContain("- (없음)");
  });

  it("지침을 글자 그대로 담는다", () => {
    expect(prompt).toContain("바꿀 것이 없으면 change를 false로");
    expect(prompt).toContain("기억이 분명히 보여 주는 변화만");
    expect(prompt).toContain("최근에 거절·철회된 방향은 다시 내지 않는다");
    expect(prompt).toContain("연산은 최대 3개");
    expect(prompt).toContain("note는 라피의 시점에서 200자 이내");
    expect(prompt).toContain("evidence에는 위 기억의 id만");
    expect(prompt).toContain("`set`은 `after`만");
    expect(prompt).toContain("`item`");
  });
});

describe("GROWTH_DRAFT_SCHEMA", () => {
  it("필수 필드와 evidence 개수 제한을 가진다", () => {
    expect(GROWTH_DRAFT_SCHEMA.required).toEqual(["change", "note", "ops", "evidence"]);
    expect(GROWTH_DRAFT_SCHEMA.properties.evidence.maxItems).toBe(GROWTH_EVIDENCE_MAX);
  });
});

describe("parseGrowthDraft", () => {
  it("note를 다듬고 200자로 자르고 evidence는 문자열만 앞 3개", () => {
    const parsed = parseGrowthDraft({
      change: true,
      note: `  ${"가".repeat(250)}  `,
      ops: [{ op: "add" }],
      evidence: ["a", 1, "b", "c", "d"],
    });
    expect(parsed?.change).toBe(true);
    expect(Array.from(parsed?.note ?? "")).toHaveLength(200);
    expect(parsed?.ops).toEqual([{ op: "add" }]);
    expect(parsed?.evidence).toEqual(["a", "b", "c"]);
  });

  it("ops가 배열이 아니면 [], evidence가 배열이 아니면 []", () => {
    expect(parseGrowthDraft({ change: false, note: "", ops: "x", evidence: null })).toEqual({
      change: false,
      note: "",
      ops: [],
      evidence: [],
    });
  });

  it("change가 불리언이 아니거나 객체가 아니면 undefined", () => {
    expect(parseGrowthDraft({ change: "true", note: "", ops: [], evidence: [] })).toBeUndefined();
    expect(parseGrowthDraft(null)).toBeUndefined();
    expect(parseGrowthDraft({ change: true, ops: [], evidence: [] })).toBeUndefined();
  });
});

describe("createGrowthDraftModel", () => {
  afterEach(() => vi.useRealTimers());

  const input: GrowthDraftInput = { profile: PROFILE, memories: [], stageText: null, recent: [], maxOps: 3 };
  const OK = { change: true, note: "달라졌어요", ops: [], evidence: ["e1"] };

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
        yield resultMessage({ subtype: "success", structured_output: OK, total_cost_usd: 0.01 });
      })();
    };
    const costs: number[] = [];
    const draft = await createGrowthDraftModel(queryFn, { K: "v" }, (usd) => costs.push(usd))(input);
    expect(seenPrompt).toBe(buildGrowthDraftPrompt(input));
    expect(draft).toEqual(OK);
    expect(costs).toEqual([0.01]);
    expect(seen).toMatchObject({
      model: "claude-haiku-5-5",
      tools: [],
      settingSources: [],
      persistSession: false,
      maxTurns: 3,
      maxBudgetUsd: PROPOSAL_BUDGET_USD,
      env: { K: "v" },
      outputFormat: { type: "json_schema", schema: GROWTH_DRAFT_SCHEMA },
    });
    expect(seen?.abortController).toBeInstanceOf(AbortController);
  });

  it("실패한 호출의 비용도 알린다", async () => {
    const queryFn = () =>
      (async function* () {
        yield resultMessage({ subtype: "error_max_turns", total_cost_usd: 0.03 });
      })();
    const costs: number[] = [];
    await expect(createGrowthDraftModel(queryFn, {}, (usd) => costs.push(usd))(input)).rejects.toBeInstanceOf(
      OneShotQueryError,
    );
    expect(costs).toEqual([0.03]);
  });

  it("해석할 수 없는 출력이면 던진다", async () => {
    const queryFn = () =>
      (async function* () {
        yield resultMessage({ subtype: "success", structured_output: { note: "x" }, total_cost_usd: 0 });
      })();
    await expect(createGrowthDraftModel(queryFn, {}, () => {})(input)).rejects.toThrow("성장 초안 형식이 맞지 않습니다");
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
    void createGrowthDraftModel(queryFn, {}, () => {})(input, outer.signal);
    await vi.waitFor(() => expect(controller).toBeDefined());
    expect(controller?.signal.aborted).toBe(false);
    outer.abort();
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
    void createGrowthDraftModel(queryFn, {}, () => {})(input);
    await vi.advanceTimersByTimeAsync(PROPOSAL_TIMEOUT_MS - 1);
    expect(controller?.signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(controller?.signal.aborted).toBe(true);
  });
});
