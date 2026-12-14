import type { Options } from "@anthropic-ai/claude-agent-sdk";
import type { LearnedReaction, MoodEvent, MoodState } from "./mood.js";
import { OneShotQueryError, runStructuredQuery } from "./oneShot.js";
import type { OneShotQueryFn } from "./oneShot.js";
import { DIRECTIONS } from "./profile.js";
import type { PersonaProfile } from "./profile.js";
import { isRecord } from "./guards.js";
import { sliceChars } from "./text.js";
import { normalizePrompt, toneCandidates } from "./turnEvents.js";
import type { ToneCandidates } from "./turnEvents.js";
import { ACTION_LINE_PATTERN, JUDGE_TIMEOUT_MS, MAX_JUDGED_ACTIONS, REACTION_LIMIT, TONE_PROMPT_MAX } from "./tuning.js";

const CODE_FENCE = "```";
const JUDGE_MODEL = "claude-haiku-5-5";
const ONE_SHOT_MAX_TURNS = 3;

/** 한 줄을 읽어 코드 블록 상태를 갱신하고, 코드 블록 밖의 행동 줄이면 안쪽 문장을 돌려준다. */
function readLine(line: string, state: { inCodeBlock: boolean }): string | undefined {
  if (line.trimStart().startsWith(CODE_FENCE)) {
    state.inCodeBlock = !state.inCodeBlock;
    return undefined;
  }
  const match = state.inCodeBlock ? null : ACTION_LINE_PATTERN.exec(line);
  return match?.[1]?.trim();
}

/** 코드 블록 밖에서 줄 전체가 괄호인 줄의 안쪽 문장. */
export function extractActionLines(text: string): string[] {
  const state = { inCodeBlock: false };
  return text.split("\n").flatMap((line) => readLine(line, state) ?? []);
}

export interface ActionLineTracker {
  /** 스트리밍 조각을 더하고, 새로 완성된 줄 중 마지막 행동을 돌려준다. */
  push(text: string): string | undefined;
  /** 줄바꿈 없이 남은 마지막 줄까지 읽고 상태를 초기화한다(턴 끝). */
  end(): string | undefined;
}

/** 응답을 처음부터 다시 읽지 않고 새로 완성된 줄만 처리한다. 긴 응답에서도 조각마다 드는 일이 일정하다. */
export function createActionLineTracker(): ActionLineTracker {
  const state = { inCodeBlock: false };
  let pending = "";
  const latestOf = (lines: string[]): string | undefined => {
    let latest: string | undefined;
    for (const line of lines) {
      latest = readLine(line, state) ?? latest;
    }
    return latest;
  };
  return {
    push(text) {
      const lines = (pending + text).split("\n");
      pending = lines.pop() ?? "";
      return latestOf(lines);
    },
    end() {
      const latest = latestOf([pending]);
      pending = "";
      state.inCodeBlock = false;
      return latest;
    },
  };
}

/** 인격이 이 행동에 어떻게 반응할지 판단한다. 판단하지 못하면 undefined. */
export type ReactionJudge = (params: {
  profile: PersonaProfile;
  state: MoodState;
  action: string;
  signal: AbortSignal;
}) => Promise<LearnedReaction | undefined>;

export interface ResolvedActions {
  events: MoodEvent[];
  /** 이번에 새로 판단해 기억할 반응. */
  learned: LearnedReaction[];
}

function userAction(action: string, stress: number, dopamine: number): MoodEvent {
  return { kind: "userAction", action, stress, dopamine };
}

/** 시간 안에 판단하지 못하거나 실패하면 undefined. 시간이 지나면 판단기를 abort한다. */
async function judgeWithTimeout<Params, Result>(
  judge: (params: Params & { signal: AbortSignal }) => Promise<Result | undefined>,
  params: Params,
): Promise<Result | undefined> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(undefined);
    }, JUDGE_TIMEOUT_MS);
  });
  try {
    return await Promise.race([judge({ ...params, signal: controller.signal }).catch(() => undefined), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** spec 5장 순서: 인격의 반응 키워드 → 기억한 반응 → 판단기. */
export async function resolveReactions(
  actions: string[],
  profile: PersonaProfile,
  state: MoodState,
  judge: ReactionJudge,
): Promise<ResolvedActions> {
  const events: MoodEvent[] = [];
  const learned: LearnedReaction[] = [];
  let judgedCount = 0;
  for (const action of actions) {
    const known = profile.reactions.find((reaction) => reaction.keywords.some((keyword) => action.includes(keyword)));
    if (known !== undefined) {
      events.push(userAction(action, known.stress, known.dopamine));
      continue;
    }
    const normalized = normalizePrompt(action);
    const remembered = [...state.learnedReactions, ...learned].find((reaction) => reaction.action === normalized);
    if (remembered !== undefined) {
      events.push(userAction(action, remembered.stress, remembered.dopamine));
      continue;
    }
    if (judgedCount >= MAX_JUDGED_ACTIONS) {
      events.push(userAction(action, 0, 0));
      continue;
    }
    judgedCount++;
    const judged = await judgeWithTimeout(judge, { profile, state, action });
    if (judged === undefined) {
      events.push(userAction(action, 0, 0));
      continue;
    }
    learned.push({ ...judged, action: normalized });
    events.push(userAction(action, judged.stress, judged.dopamine));
  }
  return { events, learned };
}

const REACTION_SCHEMA = {
  type: "object",
  properties: {
    stress: { type: "integer", minimum: -REACTION_LIMIT, maximum: REACTION_LIMIT },
    dopamine: { type: "integer", minimum: -REACTION_LIMIT, maximum: REACTION_LIMIT },
    note: { type: "string" },
  },
  required: ["stress", "dopamine", "note"],
  additionalProperties: false,
} as const;

function buildJudgePrompt(profile: PersonaProfile, state: MoodState, action: string): string {
  const tendencies = DIRECTIONS.map(
    (direction) =>
      `- ${direction}: ${profile.directions[direction].normal.tendency} / 극단: ${profile.directions[direction].extreme.tendency}`,
  );
  const reactions = profile.reactions.map(
    (reaction) => `- ${reaction.keywords.join(", ")}: stress ${reaction.stress}, dopamine ${reaction.dopamine} (${reaction.note})`,
  );
  return [
    `캐릭터 "${profile.displayName}": ${profile.summary}`,
    `사용자와의 관계: ${profile.relationship}`,
    "기분 방향별 성향:",
    ...tendencies,
    "이미 정해진 반응:",
    ...(reactions.length > 0 ? reactions : ["- 없음"]),
    `현재 stress ${Math.round(state.stress)}, dopamine ${Math.round(state.dopamine)} (−100~100)`,
    "",
    `사용자가 이 캐릭터에게 한 행동: "${action}"`,
    `이 캐릭터라면 이 행동에 어떻게 반응할지 stress·dopamine 변화(−${REACTION_LIMIT}~${REACTION_LIMIT} 정수)와 한 문장 note로 답하세요.`,
    "싫어하는 행동이면 stress를 올려도 됩니다.",
    '답은 {"stress": 정수, "dopamine": 정수, "note": "문장"} JSON 하나로만 합니다.',
  ].join("\n");
}

function clampReaction(value: number): number {
  return Math.max(-REACTION_LIMIT, Math.min(REACTION_LIMIT, Math.round(value)));
}

function parseJudgeOutput(output: unknown): { stress: number; dopamine: number; note: string } | undefined {
  if (typeof output !== "object" || output === null) {
    return undefined;
  }
  const { stress, dopamine, note } = output as Record<string, unknown>;
  if (typeof stress !== "number" || typeof dopamine !== "number" || !Number.isFinite(stress) || !Number.isFinite(dopamine)) {
    return undefined;
  }
  return { stress: clampReaction(stress), dopamine: clampReaction(dopamine), note: typeof note === "string" ? note : "" };
}

/**
 * Haiku 한 번으로 묻고 구조화 출력을 돌려준다. 도구 없이, 사용자 설정(hook·플러그인)과 격리해 부른다.
 * 실패해도 쓴 비용은 기록한다. 실패한 판단은 기억하지 않아 다음에 다시 판단하므로 빠뜨리면 계속 샌다.
 */
async function askHaiku(
  queryFn: OneShotQueryFn,
  env: Record<string, string | undefined>,
  onCost: (usd: number) => void,
  request: { prompt: string; schema: Record<string, unknown>; signal: AbortSignal },
): Promise<unknown> {
  const abortController = new AbortController();
  request.signal.addEventListener("abort", () => abortController.abort(), { once: true });
  const options: Options = {
    model: JUDGE_MODEL,
    tools: [],
    settingSources: [],
    // one-shot 세션이 /resume 목록에 남지 않게 한다.
    persistSession: false,
    // 구조화 출력은 내부 도구 호출로 끝나므로 1턴으로는 모자랄 수 있다.
    maxTurns: ONE_SHOT_MAX_TURNS,
    env,
    abortController,
    outputFormat: { type: "json_schema", schema: request.schema },
  };
  let result: Awaited<ReturnType<typeof runStructuredQuery>>;
  try {
    result = await runStructuredQuery(queryFn, request.prompt, options);
  } catch (error) {
    if (error instanceof OneShotQueryError) {
      onCost(error.costUsd);
    }
    throw error;
  }
  onCost(result.costUsd);
  return result.output;
}

/** Haiku 한 번으로 반응을 판단한다. */
export function createReactionJudge(
  queryFn: OneShotQueryFn,
  env: Record<string, string | undefined>,
  onCost: (usd: number) => void,
): ReactionJudge {
  return async ({ profile, state, action, signal }) => {
    const output = await askHaiku(queryFn, env, onCost, {
      prompt: buildJudgePrompt(profile, state, action),
      schema: REACTION_SCHEMA,
      signal,
    });
    const parsed = parseJudgeOutput(output);
    return parsed === undefined ? undefined : { action, ...parsed };
  };
}

/** 칭찬·욕이 누구를 향했는지. persona만 기분에 반영한다. */
export type ToneTarget = "persona" | "other" | "not_said";

const TONE_TARGETS: readonly ToneTarget[] = ["persona", "other", "not_said"];
const TONE_KINDS = ["praise", "insult"] as const satisfies readonly (keyof ToneCandidates)[];
const TONE_LABELS: Record<keyof ToneCandidates, string> = { praise: "칭찬", insult: "욕" };

export type ToneVerdict = Partial<Record<keyof ToneCandidates, ToneTarget>>;

/** 후보 칭찬·욕이 인격을 향한 말인지 판단한다. 판단하지 못하면 undefined. */
export type ToneJudge = (params: {
  profile: PersonaProfile;
  prompt: string;
  recentPrompts: readonly string[];
  candidates: ToneCandidates;
  signal: AbortSignal;
}) => Promise<ToneVerdict | undefined>;

/** 키워드 후보가 있을 때만 판단기에 묻고, 인격을 향한 후보만 이벤트로 돌려준다. 실패·시간 초과면 반영하지 않는다. */
export async function resolveTone(
  prompt: string,
  recentPrompts: readonly string[],
  profile: PersonaProfile,
  judge: ToneJudge,
): Promise<MoodEvent[]> {
  const candidates = toneCandidates(prompt);
  if (candidateKinds(candidates).length === 0) {
    return [];
  }
  const verdict = await judgeWithTimeout(judge, { profile, prompt, recentPrompts, candidates });
  if (verdict === undefined) {
    return [];
  }
  return candidateKinds(candidates).flatMap((kind) => (verdict[kind] === "persona" ? [{ kind }] : []));
}

function candidateKinds(candidates: ToneCandidates): (keyof ToneCandidates)[] {
  return TONE_KINDS.filter((kind) => candidates[kind].length > 0);
}

/** 후보인 항목만 묻는 schema. */
function toneSchema(candidates: ToneCandidates): Record<string, unknown> {
  const kinds = candidateKinds(candidates);
  return {
    type: "object",
    properties: Object.fromEntries(kinds.map((kind) => [kind, { type: "string", enum: TONE_TARGETS }])),
    required: kinds,
    additionalProperties: false,
  };
}

function buildTonePrompt(
  profile: PersonaProfile,
  prompt: string,
  recentPrompts: readonly string[],
  candidates: ToneCandidates,
): string {
  const kinds = candidateKinds(candidates);
  // 따옴표가 든 입력도 경계가 흐려지지 않게 JSON 문자열로 넣는다. 행동 줄만 있던 입력은 빈 문자열이라 뺀다.
  const quote = (text: string): string => JSON.stringify(sliceChars(text, TONE_PROMPT_MAX));
  const recent = recentPrompts.filter((item) => item !== "").map((item) => `- ${quote(item)}`);
  const found = kinds.map((kind) => `- ${TONE_LABELS[kind]}: ${candidates[kind].map((keyword) => JSON.stringify(keyword)).join(", ")}`);
  return [
    `당신은 대화 속 말이 누구를 향했는지 판단합니다. 캐릭터는 사용자와 함께 일하는 AI 코딩 도우미 "${profile.displayName}"(${profile.name})입니다.`,
    "사용자의 최근 입력(오래된 것부터, JSON 문자열):",
    ...(recent.length > 0 ? recent : ["- 없음"]),
    "",
    `이번 입력(JSON 문자열): ${quote(prompt)}`,
    "",
    `이번 입력에 ${kinds.map((kind) => TONE_LABELS[kind]).join("·")}으로 보이는 말이 있습니다. 걸린 키워드:`,
    ...found,
    "각각 다음 중 하나로 답하세요.",
    `- persona: ${profile.displayName}(지금 대화 중인 AI)에게 한 말. 이름 없이 "너", "잘했어"처럼 대화 상대에게 한 말도 포함`,
    '- other: 다른 대상에게 한 말(다른 AI, 코드, 사용자 자신, 제3자 등). 예: "제미나이 멍청해", "이 코드 진짜 최고다"',
    '- not_said: 실제로 그 말을 한 것이 아님(인용, 단어 자체에 대한 이야기, "멍청하지 않아" 같은 부정문, 칭찬·욕이 아닌 뜻으로 쓰인 경우. 예: "최고값", "대단히 큰 파일")',
    `답은 ${JSON.stringify(Object.fromEntries(kinds.map((kind) => [kind, "persona|other|not_said"])))} 형식의 JSON 하나로만 합니다.`,
  ].join("\n");
}

function isToneTarget(value: unknown): value is ToneTarget {
  return TONE_TARGETS.some((target) => target === value);
}

/** 객체가 아니면 undefined. 모르는 값은 빼서 그 후보는 반영하지 않는다. */
function parseToneOutput(output: unknown, candidates: ToneCandidates): ToneVerdict | undefined {
  if (!isRecord(output)) {
    return undefined;
  }
  const verdict: ToneVerdict = {};
  for (const kind of candidateKinds(candidates)) {
    const value = output[kind];
    if (isToneTarget(value)) {
      verdict[kind] = value;
    }
  }
  return verdict;
}

/** Haiku 한 번으로 칭찬·욕의 대상을 판단한다. */
export function createToneJudge(
  queryFn: OneShotQueryFn,
  env: Record<string, string | undefined>,
  onCost: (usd: number) => void,
): ToneJudge {
  return async ({ profile, prompt, recentPrompts, candidates, signal }) => {
    const output = await askHaiku(queryFn, env, onCost, {
      prompt: buildTonePrompt(profile, prompt, recentPrompts, candidates),
      schema: toneSchema(candidates),
      signal,
    });
    return parseToneOutput(output, candidates);
  };
}
