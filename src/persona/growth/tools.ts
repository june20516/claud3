import { createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import type { McpSdkServerConfigWithInstance, SdkMcpToolDefinition } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { HarnessTool, HarnessToolResult } from "../../harness/tools.js";
import type { UserQuestion, UserQuestionAnswers, UserQuestionPrompter } from "../../types.js";
import { isRecord } from "../guards.js";
import type { Experience } from "../memory/experience.js";
import type { PersonaProfile } from "../profile.js";
import { formatMemoryDate } from "../prompt.js";
import { charCount, sliceChars } from "../text.js";
import { GROWTH_EVIDENCE_MAX, GROWTH_MESSAGE_MAX } from "../tuning.js";
import { LIST_PATHS, TEXT_PATHS, describeOp, validateProposedOps } from "./changes.js";
import type { ChangeOp } from "./changes.js";
import type { GrowthTracker } from "./tracker.js";

// 되돌리기(undo)는 숨은 비상구다. 도구 이름·설명에는 쓰지 않는다.

export const GROWTH_SERVER_NAME = "persona";
export const GROWTH_ALLOWED_TOOLS = [
  "mcp__persona__propose_profile_change",
  "mcp__persona__withdraw_profile_change",
] as const;

const APPROVE = "승인";
const DECLINE = "거절";
const NO_ANSWER = "사용자가 답하지 않았어요.";
const DECLINE_DETAIL_MESSAGE_CHARS = 100;

const PROPOSE_SHAPE = {
  message: z.string(),
  ops: z.array(
    z.object({
      op: z.string(),
      path: z.string(),
      after: z.string().optional(),
      item: z.unknown().optional(),
    }),
  ),
  evidence: z.array(z.string()),
};
const WITHDRAW_SHAPE = { reason: z.string() };

export type GrowthToolDefinition =
  | SdkMcpToolDefinition<typeof PROPOSE_SHAPE>
  | SdkMcpToolDefinition<typeof WITHDRAW_SHAPE>;

export interface GrowthToolsDeps {
  tracker: GrowthTracker;
  original: PersonaProfile;
  maxOps: number;
  experiences: () => readonly Experience[];
  ask: () => UserQuestionPrompter | undefined;
}

export interface ProposeArgs {
  message: string;
  ops: unknown[];
  evidence: string[];
}

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

function errorText(errors: readonly string[]): string {
  return `변경을 확인하지 못했어요:\n${errors.map((line) => `- ${line}`).join("\n")}`;
}

/** 근거 id를 기억 목록에서 찾는다. 모르는 id와 중복은 빼고 최대 GROWTH_EVIDENCE_MAX개. */
function pickEvidence(ids: readonly string[], experiences: readonly Experience[]): Experience[] {
  const known = new Map(experiences.map((item) => [item.id, item]));
  const picked: Experience[] = [];
  for (const id of ids) {
    const item = known.get(id);
    if (item !== undefined && !picked.includes(item)) picked.push(item);
  }
  return picked.slice(0, GROWTH_EVIDENCE_MAX);
}

/**
 * 근거를 줄로 만든다. 인격은 기억 id를 모르므로 인자 근거가 비면 대기 초안의 근거를 쓴다.
 * 인자 근거가 하나라도 맞으면 그것을 우선한다.
 */
function evidenceLines(
  argIds: readonly string[],
  draftIds: readonly string[],
  experiences: readonly Experience[],
): { ids: string[]; lines: string[] } {
  const fromArgs = pickEvidence(argIds, experiences);
  const used = fromArgs.length > 0 ? fromArgs : pickEvidence(draftIds, experiences);
  return {
    ids: used.map((item) => item.id),
    lines: used.map((item) => {
      const feeling = item.feeling.trim() === "" ? "" : ` (${item.feeling})`;
      return `- ${formatMemoryDate(item.at)} ${item.summary}${feeling}`;
    }),
  };
}

function buildQuestion(message: string, ops: readonly ChangeOp[], evidence: readonly string[]): UserQuestion {
  const lines = [message, "", "바뀌는 것", ...ops.map((op) => `- ${describeOp(op)}`)];
  if (evidence.length > 0) lines.push("근거", ...evidence);
  return {
    question: lines.join("\n"),
    header: "성장",
    options: [
      { label: APPROVE, description: "다음 세션부터 반영돼요" },
      { label: DECLINE, description: "이번 제안을 받지 않아요" },
    ],
    multiSelect: false,
  };
}

export function createProposeHandler(
  deps: GrowthToolsDeps,
): (args: ProposeArgs, signal?: AbortSignal) => Promise<string> {
  /** 사용자가 직접 쓴 글. 다음 승인 묶음에 한 번 붙이고 비운다. */
  let pendingReply: string | null = null;

  return async (args, signal) => {
    const { tracker } = deps;
    const errors: string[] = [];
    const length = charCount(args.message);
    if (length < 1 || length > GROWTH_MESSAGE_MAX) errors.push(`message: 1~${GROWTH_MESSAGE_MAX}자여야 합니다`);
    // 추적기 approve는 연산을 다시 검증하지 않으므로, 여기서 검증한 연산만 넘긴다.
    const checked = validateProposedOps(args.ops, tracker.latestProfile(), deps.original, deps.maxOps);
    if (args.ops.length === 0) errors.push("ops: 바꿀 것이 없습니다");
    errors.push(...checked.errors);
    if (errors.length > 0) return errorText(errors);

    const ask = deps.ask();
    if (ask === undefined) return "지금은 승인을 받을 수 없어요.";

    const evidence = evidenceLines(args.evidence, tracker.current().draft?.evidence ?? [], deps.experiences());
    const question = buildQuestion(args.message, checked.ops, evidence.lines);
    if (isAborted(signal)) return NO_ANSWER;
    let answers: UserQuestionAnswers | undefined;
    try {
      answers = await ask({ questions: [question], signal });
    } catch {
      // 화면 쪽 예외가 인격의 턴을 깨지 않게 답 없음으로 본다.
      return NO_ANSWER;
    }
    const answer = answers?.[question.question];
    if (answer === undefined || answer === "" || isAborted(signal)) return NO_ANSWER;

    if (answer === APPROVE) {
      const userReply = pendingReply;
      pendingReply = null;
      const saved = await tracker.approve({
        message: args.message,
        ops: checked.ops,
        evidence: evidence.ids,
        userReply,
      });
      return saved.ok ? "승인됐어요. 다음 세션부터 반영돼요." : `저장하지 못했어요: ${saved.reason}`;
    }
    if (answer === DECLINE) {
      pendingReply = null;
      const detail = `${sliceChars(args.message, DECLINE_DETAIL_MESSAGE_CHARS)} · ${checked.ops.map(describeOp).join(" / ")}`;
      const saved = await tracker.decline(detail);
      return saved.ok ? "사용자가 거절했어요." : `저장하지 못했어요: ${saved.reason}`;
    }
    // 직접 쓴 글은 아무것도 반영하지 않고 인격에게 돌려준다.
    pendingReply = answer;
    return `사용자의 답: ${answer}`;
  };
}

export function createWithdrawHandler(deps: GrowthToolsDeps): (args: { reason: string }) => Promise<string> {
  return async (args) => {
    const saved = await deps.tracker.withdraw(args.reason);
    return saved.ok ? "접어 두었어요." : `저장하지 못했어요: ${saved.reason}`;
  };
}

function textResult(text: string): { content: [{ type: "text"; text: string }] } {
  return { content: [{ type: "text", text }] };
}

/** SDK가 처리기에 넘기는 extra에서 abort signal을 꺼낸다. */
function signalOf(extra: unknown): AbortSignal | undefined {
  return isRecord(extra) && extra.signal instanceof AbortSignal ? extra.signal : undefined;
}

const PROPOSE_DESCRIPTION =
  "네 성격 서술을 바꾸자고 사용자에게 승인을 묻는다. message는 네 말투로 왜 달라졌는지 말하는 글이다. " +
  "ops는 set(path, after) 또는 add/remove(path, item). 사용자가 승인해야만 반영되며 다음 세션부터 적용된다. " +
  "사용자가 직접 쓴 답은 그대로 돌려주니, 그 말에 맞게 다시 제안하거나 접으면 된다.";

const WITHDRAW_DESCRIPTION = "마음에 담아 둔 변화를 이번에는 접는다. reason에 이유를 적는다.";

/** 서버에 등록할 도구 정의. 서버 조립(`createGrowthTools`)과 테스트(이름·설명·처리기 직접 호출)에서 쓴다. */
export function createGrowthToolDefinitions(deps: GrowthToolsDeps): GrowthToolDefinition[] {
  const propose = createProposeHandler(deps);
  const withdraw = createWithdrawHandler(deps);
  const allowed = `\n문자열 경로(set): ${TEXT_PATHS.join(", ")}\n목록 경로(add/remove): ${LIST_PATHS.join(", ")}`;
  return [
    tool(
      "propose_profile_change",
      PROPOSE_DESCRIPTION + allowed,
      PROPOSE_SHAPE,
      async (args, extra) => textResult(await propose(args, signalOf(extra))),
    ),
    tool("withdraw_profile_change", WITHDRAW_DESCRIPTION, WITHDRAW_SHAPE, async (args) =>
      textResult(await withdraw(args)),
    ),
  ];
}

function serverOf(definitions: GrowthToolDefinition[]): McpSdkServerConfigWithInstance {
  return createSdkMcpServer({ name: GROWTH_SERVER_NAME, tools: definitions });
}

const PROPOSE_INPUT_SCHEMA = {
  type: "object",
  properties: {
    message: { type: "string" },
    ops: {
      type: "array",
      items: {
        type: "object",
        properties: {
          op: { type: "string" },
          path: { type: "string" },
          after: { type: "string" },
          item: {},
        },
        required: ["op", "path"],
        additionalProperties: false,
      },
    },
    evidence: { type: "array", items: { type: "string" } },
  },
  required: ["message", "ops", "evidence"],
  additionalProperties: false,
};
const WITHDRAW_INPUT_SCHEMA = {
  type: "object",
  properties: { reason: { type: "string" } },
  required: ["reason"],
  additionalProperties: false,
};

function invalidInput(): HarnessToolResult {
  return { text: "입력 형식을 읽지 못했어요.", isError: true };
}

function parseProposeArgs(input: unknown): ProposeArgs | undefined {
  if (!isRecord(input) || typeof input.message !== "string") return undefined;
  const { ops, evidence } = input;
  if (!Array.isArray(ops) || !Array.isArray(evidence)) return undefined;
  if (!evidence.every((id) => typeof id === "string")) return undefined;
  return { message: input.message, ops: ops as unknown[], evidence: evidence as string[] };
}

/** SDK 정의와 같은 처리기·이름·설명을 `HarnessTool`로 낸다. */
function harnessToolsOf(deps: GrowthToolsDeps, definitions: readonly GrowthToolDefinition[]): HarnessTool[] {
  const propose = createProposeHandler(deps);
  const withdraw = createWithdrawHandler(deps);
  const describeOf = (name: string): string => definitions.find((item) => item.name === name)?.description ?? "";
  return [
    {
      name: "propose_profile_change",
      description: describeOf("propose_profile_change"),
      inputSchema: PROPOSE_INPUT_SCHEMA,
      async handler(input, signal) {
        const args = parseProposeArgs(input);
        return args === undefined ? invalidInput() : { text: await propose(args, signal) };
      },
    },
    {
      name: "withdraw_profile_change",
      description: describeOf("withdraw_profile_change"),
      inputSchema: WITHDRAW_INPUT_SCHEMA,
      async handler(input) {
        if (!isRecord(input) || typeof input.reason !== "string") return invalidInput();
        return { text: await withdraw({ reason: input.reason }) };
      },
    },
  ];
}

export interface GrowthTools {
  /**
   * 같은 정의로 새 서버를 만든다. SDK는 query를 열 때마다 서버 인스턴스를 transport에 연결하고
   * 인스턴스는 transport 하나에만 묶이므로, 연결(첫 시작·/clear·/resume·재연결)마다 새로 만들어 넘긴다.
   */
  createServer(): McpSdkServerConfigWithInstance;
  allowedTools: readonly string[];
  /** 서버에 등록하는 것과 같은 정의(같은 bindAsker·직접 쓴 글 상태). 테스트가 처리기를 직접 부른다. */
  definitions: GrowthToolDefinition[];
  /** 화면의 질문 창을 묶는다. 묶기 전·해제 뒤에는 승인을 받을 수 없다. */
  bindAsker(ask: UserQuestionPrompter | undefined): void;
  /** 같은 처리기(같은 질문 창·직접 쓴 글 상태)를 실행기 무관한 `HarnessTool`로 낸다. */
  harnessTools(): HarnessTool[];
}

export function createGrowthTools(deps: Omit<GrowthToolsDeps, "ask">): GrowthTools {
  let asker: UserQuestionPrompter | undefined;
  const fullDeps = { ...deps, ask: () => asker };
  const definitions = createGrowthToolDefinitions(fullDeps);
  // 처리기는 한 번만 만든다(직접 쓴 글 상태 공유). 옛 SDK 정의와는 상태가 따로이며, 둘 중 한 경로만 쓴다.
  let harness: HarnessTool[] | undefined;
  return {
    harnessTools: () => (harness ??= harnessToolsOf(fullDeps, definitions)),
    createServer: () => serverOf(definitions),
    definitions,
    allowedTools: GROWTH_ALLOWED_TOOLS,
    bindAsker: (ask) => {
      asker = ask;
    },
  };
}
