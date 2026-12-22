import { createInterface, emitKeypressEvents } from "node:readline";
import { styleText } from "node:util";
import { parseInput, runCommand, startSession } from "../commands.js";
import { formatDiffSummary, formatToolDiff } from "../diffView.js";
import type { HarnessEvent, PermissionMode, TodoStatus, TokenUsage } from "../harness/events.js";
import type {
  PermissionDecision,
  PermissionPrompter,
  PermissionRequest,
  UserQuestionAnswers,
  UserQuestionPrompter,
  UserQuestionRequest,
} from "../harness/prompts.js";
import type { HarnessSession } from "../harness/session.js";
import { HISTORY_SIZE, createHistorySaver, loadHistory } from "../inputHistory.js";
import { createMarkdownRenderer } from "../markdown.js";
import { describePermissionMode, nextPermissionMode } from "../permissionModes.js";
import { historyLines } from "../sessionHistory.js";
import { remainingCreditUsd } from "../usageStore.js";
import { formatQuestionPrompt, parseQuestionAnswer } from "../userQuestions.js";
import { formatSessionTime } from "../sessionList.js";
import type { SessionListItem } from "../sessionList.js";
import { formatLocation } from "../workspaceInfo.js";
import { columnsOf } from "./ink/terminalSize.js";
import type { ChatUi, UiRunOptions } from "./runOptions.js";

const PROMPT = "> ";
const CONTINUATION_PROMPT = "… ";
const EXIT_CONFIRM_WINDOW_MS = 2000;
const ANSWER_PROMPT = "답 › ";
const PICK_PROMPT = "번호 › ";
const PLAN_QUESTION = "\n계획을 승인할까요? [y]승인 [e]승인+편집 자동 허용 [n]계속 계획 › ";
export const HISTORY_HEADER = "── 이전 대화 ──";
export const CREDIT_HINT = "프로모션 크레딧이 소진되었거나 만료되었을 수 있습니다 (Console › Billing 확인)";
export const COMPACTING_LABEL = "대화 압축 중…";

/** 1000 미만은 그대로, 10만 미만은 소수 한 자리 k, 그 이상은 k. */
export function formatTokenCount(count: number): string {
  if (count < 1_000) {
    return String(count);
  }
  return count < 100_000 ? `${(count / 1_000).toFixed(1)}k` : `${Math.round(count / 1_000)}k`;
}

/** 턴 진행 표시의 보낸 토큰: 입력과 캐시 읽기·쓰기를 모두 더한다. */
export function sentTokens(usage: TokenUsage): number {
  return usage.input + usage.cacheRead + usage.cacheWrite;
}

/** 연결될 때마다 남기는 머리줄. 모델이 비었으면 설정의 기본 모델로 연 것이다. */
export function formatSessionHeader(event: Extract<HarnessEvent, { type: "session_start" }>): string {
  return `claud3 · ${event.runner} · ${event.model === "" ? "기본 모델" : event.model}`;
}

/** 할 일 목록의 한 줄 요약. */
export function formatTodoSummary(items: readonly { status: TodoStatus }[]): string {
  const done = items.filter((item) => item.status === "done").length;
  return `할 일 ${items.length}개 중 ${done}개 완료`;
}

const AGENT_INDENT = "  ";
/** 서브에이전트 도구·오류 줄에 붙이는 묶음 설명 글자 수. 병렬 묶음의 줄이 섞여도 구분된다. */
const AGENT_LABEL_CHARS = 20;
/** 서브에이전트가 오류로 끝났을 때의 줄. */
export const AGENT_FAILED_TEXT = "서브에이전트가 실패했어요";

/** 서브에이전트 줄의 자리: 들여쓰기 단계와 붙일 묶음 설명. */
export interface AgentPlace {
  depth: number;
  label: string;
}

/** 묶음 설명의 앞 AGENT_LABEL_CHARS자. 잘랐으면 …을 붙인다. */
export function agentLabel(description: string): string {
  const chars = Array.from(description.trim());
  return chars.length > AGENT_LABEL_CHARS ? `${chars.slice(0, AGENT_LABEL_CHARS).join("")}…` : chars.join("");
}

/** 서브에이전트 묶음 줄. depth만큼 부모 묶음 아래로 들여쓴다. */
export function formatAgentLine(agentType: string, description: string, depth: number): string {
  return `${AGENT_INDENT.repeat(depth)}⏺ ${agentType === "" ? "Agent" : agentType}(${description})`;
}

/** 서브에이전트 묶음 아래 한 줄(도구·오류). 앞에 묶음 설명을 붙인다. */
function formatAgentDetailLine(text: string, place: AgentPlace): string {
  const label = place.label === "" ? "" : `[${place.label}] `;
  return `${AGENT_INDENT.repeat(place.depth)}⎿ ${label}${text}`;
}

/** 서브에이전트가 부른 도구 줄. 그 묶음 줄 아래 depth만큼 들여쓴다. */
export function formatAgentToolLine(name: string, summary: string, place: AgentPlace): string {
  return formatAgentDetailLine(`${name}(${summary})`, place);
}

/** 서브에이전트 도구 오류·서브에이전트 실패 줄. */
export function formatAgentErrorLine(text: string, place: AgentPlace): string {
  return formatAgentDetailLine(text, place);
}

/** 서브에이전트 글·생각·성공한 도구 끝은 메인 대화 흐름에 그리지 않는다. */
function isSubagentDetail(event: HarnessEvent): boolean {
  if (event.type === "tool_end") return event.agentId !== undefined && !event.isError;
  return (event.type === "text_delta" || event.type === "thinking_delta") && event.agentId !== undefined;
}

/** plain이 그리지 않는 이벤트. 입력은 readline이 이미 보였고, 생각·토큰 진행은 그리지 않는다. */
const SILENT_EVENTS: readonly HarnessEvent["type"][] = ["input", "thinking_delta", "token_usage"];

function drawsNothing(event: HarnessEvent): boolean {
  if (event.type === "agent_end") return !event.isError;
  return SILENT_EVENTS.includes(event.type) || isSubagentDetail(event);
}

/** 서브에이전트 id → 묶음 자리. 화면이 이벤트 순서대로 갱신한다(Ink 리듀서·plain 공용). */
export type AgentPlaces = Readonly<Record<string, AgentPlace>>;

/** agent_start면 그 묶음의 자리를 더한다. */
export function withAgentPlace(places: AgentPlaces, event: HarnessEvent): AgentPlaces {
  if (event.type !== "agent_start") return places;
  const parent = event.parentAgentId === undefined ? undefined : places[event.parentAgentId];
  const depth = parent === undefined ? 0 : parent.depth + 1;
  return { ...places, [event.agentId]: { depth, label: agentLabel(event.description) } };
}

/** 이벤트를 그릴 자리. agent_start는 그 묶음 줄, 서브에이전트 도구·끝은 그 묶음 아래 한 단계. */
export function agentPlaceOf(places: AgentPlaces, event: HarnessEvent): AgentPlace {
  if (event.type === "agent_start") return places[event.agentId] ?? { depth: 0, label: "" };
  const agentId = "agentId" in event ? event.agentId : undefined;
  if (agentId === undefined) return { depth: 0, label: "" };
  const place = places[agentId];
  return place === undefined ? { depth: 1, label: "" } : { depth: place.depth + 1, label: place.label };
}

const CARRY_OVER_PREVIEW_CHARS = 80;

/** 다시 연 세션이 이어받은 글의 앞부분 한 줄 */
export function formatCarryOver(event: Extract<HarnessEvent, { type: "carry_over" }>): string {
  const oneLine = event.carryOver.text.replace(/\s+/g, " ").trim();
  return `이어받은 대화: ${Array.from(oneLine).slice(0, CARRY_OVER_PREVIEW_CHARS).join("")}`;
}

/** 압축 완료 줄. 압축 후 토큰을 모르면 압축 전만 보인다. */
export function formatCompactDone(event: Extract<HarnessEvent, { type: "compact_done" }>): string {
  const trigger = event.trigger === "manual" ? "수동" : "자동";
  const tokens =
    event.postTokens === undefined
      ? `압축 전 ${formatTokenCount(event.preTokens)}`
      : `${formatTokenCount(event.preTokens)} → ${formatTokenCount(event.postTokens)}`;
  return `대화를 압축했습니다 (${trigger} · ${tokens} 토큰)`;
}

export function formatCompactFailed(message: string): string {
  return `대화 압축 실패: ${message}`;
}

export interface PlainUiIo {
  input: NodeJS.ReadableStream;
  output: NodeJS.WritableStream;
  /** 기본값은 input이 TTY인지 여부. */
  terminal?: boolean;
  /** 입력 기록 파일. 첫 줄이 가장 최근 입력이다. */
  historyFile?: string;
}

/** 줄 끝의 \\로 이어지는 여러 줄 입력을 모은다. */
export class MultilineBuffer {
  private readonly lines: string[] = [];

  /** 입력이 완성되면 모은 줄을 \\n으로 이어 돌려주고, 이어지는 중이면 undefined. */
  push(line: string): string | undefined {
    if (line.endsWith("\\")) {
      this.lines.push(line.slice(0, -1));
      return undefined;
    }
    const text = [...this.lines, line].join("\n");
    this.reset();
    return text;
  }

  reset(): void {
    this.lines.length = 0;
  }

  get isCollecting(): boolean {
    return this.lines.length > 0;
  }
}

export interface StatusLineParams {
  model?: string;
  permissionMode?: PermissionMode;
  sessionCostUsd: number;
  /** 시작 잔액을 아직 모르면 없다. 잔액 부분만 빼고 그린다. */
  remainingCreditUsd?: number;
}

/** 스타일 없는 상태 줄 문구. 화면마다 다른 스타일을 입힌다. */
export function statusLineText(params: StatusLineParams): string {
  const { before, mode, after } = statusLineSegments(params);
  return `${before}${mode}${after}`;
}

/** 상태 줄을 모드 앞·모드·모드 뒤로 나눈다. 모드를 따로 꾸밀 화면(Ink)이 쓴다. 모드가 없으면 `mode`는 빈 문자열. */
export function statusLineSegments(params: StatusLineParams): { before: string; mode: PermissionMode | ""; after: string } {
  const head = params.model ?? "기본 모델";
  const tail = [
    `세션 ${usd(params.sessionCostUsd)}`,
    ...(params.remainingCreditUsd === undefined ? [] : [`크레딧 잔여 추정 $${params.remainingCreditUsd.toFixed(2)}`]),
  ].join(" · ");
  if (params.permissionMode === undefined) {
    return { before: `${head} · `, mode: "", after: tail };
  }
  return { before: `${head} · `, mode: params.permissionMode, after: ` · ${tail}` };
}

export function formatStatusLine(params: StatusLineParams): string {
  const { before, mode, after } = statusLineSegments(params);
  if (mode !== "bypass") return styleText("dim", `${before}${mode}${after}`);
  return `${styleText("dim", before)}${styleText("red", mode)}${styleText("dim", after)}`;
}

function usd(amount: number): string {
  return `$${amount.toFixed(4)}`;
}

/** 종료 안내. 기록이 있는 세션만 이어갈 id를 알린다(Ink와 같이 쓴다) */
export function formatSessionClosed(event: Extract<HarnessEvent, { type: "session_closed" }>): string {
  const cost = `누적 비용 ${usd(event.totalCostUsd)}`;
  if (!event.resumable) return cost;
  return `세션 ID: ${event.sessionId}  (이어서: claud3 --resume ${event.sessionId})\n${cost}`;
}

export function parseDecision(answer: string): PermissionDecision | undefined {
  switch (answer.trim().toLowerCase()) {
    case "y":
    case "yes":
      return "allow";
    case "n":
    case "no":
      return "deny";
    case "a":
    case "always":
      return "always";
    default:
      return undefined;
  }
}

export function parsePlanDecision(answer: string): PermissionDecision | undefined {
  switch (answer.trim().toLowerCase()) {
    case "y":
    case "yes":
      return "allow";
    case "e":
      return "allowAcceptEdits";
    case "n":
    case "no":
      return "deny";
    default:
      return undefined;
  }
}

/** 계획 질문 앞에 보일 내용. 본문, 계획 파일 경로, 도구 요약 순으로 있는 것 하나만 보인다. */
export function formatPlanPreview(request: PermissionRequest, plan: { text?: string; filePath?: string }): string {
  if (plan.text !== undefined && plan.text.trim() !== "") {
    const renderer = createMarkdownRenderer();
    return `\n${renderer.push(`${plan.text}\n`)}${renderer.flush()}`;
  }
  if (plan.filePath !== undefined && plan.filePath !== "") {
    return `\n계획 파일: ${plan.filePath}\n`;
  }
  return `\n${request.toolName}(${request.summary})\n`;
}

export interface FormatEventOptions {
  /** 터미널 폭. 주면 diff의 바뀐 줄 배경을 폭 끝까지 채운다. */
  width?: number;
  /** 서브에이전트 줄의 들여쓰기 단계. 부르는 쪽이 소속을 따라 정한다(`agentPlaceOf`). */
  depth?: number;
  /** 서브에이전트 도구·오류 줄에 붙일 묶음 설명. */
  label?: string;
}

export function formatEvent(event: HarnessEvent, { width, depth = 0, label = "" }: FormatEventOptions = {}): string {
  if (drawsNothing(event)) {
    return "";
  }
  switch (event.type) {
    case "session_start":
      return `${styleText("dim", formatSessionHeader(event))}\n`;
    case "history": {
      const lines = historyLines(event.entries);
      return lines.length === 0 ? "" : `\n${styleText("dim", HISTORY_HEADER)}\n${lines.join("\n")}\n`;
    }
    case "text_delta":
      return event.text;
    case "input":
    case "thinking_delta":
    case "token_usage":
      return "";
    case "carry_over":
      // notice와 같은 노란 한 줄
      return `\n${styleText("yellow", formatCarryOver(event))}\n`;
    case "agent_end":
      return `${styleText("red", formatAgentErrorLine(AGENT_FAILED_TEXT, { depth, label }))}\n`;
    case "agent_start": {
      const line = styleText("dim", formatAgentLine(event.agentType, event.description, depth));
      // 최상위 묶음은 도구 줄처럼 빈 줄로 띄우고, 안쪽 묶음은 부모 묶음에 붙인다.
      return depth === 0 ? `\n${line}\n` : `${line}\n`;
    }
    case "todo_update":
      return `\n${styleText("dim", formatTodoSummary(event.items))}\n`;
    case "tool_start": {
      if (event.agentId !== undefined) {
        return `${styleText("dim", formatAgentToolLine(event.name, event.summary, { depth, label }))}\n`;
      }
      const diff = formatToolDiff(event.name, event.input, { width });
      const summary = formatDiffSummary(event.name, event.input);
      // 도구 줄과 요약은 메시지보다 흐리게 보여 대화 흐름과 구분한다.
      return (
        `\n${styleText("dim", `⏺ ${event.name}(${event.summary})`)}\n` +
        `${diff === undefined ? "" : `${diff}\n`}` +
        `${summary === undefined ? "" : `${styleText("dim", `  ${summary}`)}\n`}`
      );
    }
    case "tool_end":
      if (!event.isError) return "";
      if (event.agentId !== undefined) {
        return `${styleText("red", formatAgentErrorLine(event.summary, { depth, label }))}\n`;
      }
      return `${styleText("red", `  ⎿ ${event.summary}`)}\n`;
    case "turn_result": {
      const lines: string[] = [];
      if (event.isError && event.errorMessage) {
        lines.push(styleText("red", event.errorMessage));
        if (/credit balance/i.test(event.errorMessage)) {
          lines.push(styleText("red", CREDIT_HINT));
        }
      }
      lines.push(styleText("dim", `── ${usd(event.costUsd)} · 누적 ${usd(event.totalCostUsd)}`));
      return `\n${lines.join("\n")}\n`;
    }
    case "permission_mode":
      return `\n${styleText("dim", `권한 모드: ${describePermissionMode(event.mode)}`)}\n`;
    case "compact_start":
      return `\n${styleText("dim", COMPACTING_LABEL)}\n`;
    case "compact_done":
      return `${formatCompactDone(event)}\n`;
    case "compact_failed":
      return `${styleText("red", formatCompactFailed(event.message))}\n`;
    case "error":
      return `\n${styleText("red", `오류: ${event.message}`)}\n`;
    case "notice":
      // main 알림 통로(notices)와 같은 노란 한 줄
      return `\n${styleText("yellow", event.text)}\n`;
    case "session_closed":
      return `\n${formatSessionClosed(event)}\n`;
  }
}

function isTty(stream: NodeJS.ReadableStream): boolean {
  return "isTTY" in stream && stream.isTTY === true;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorLine(message: string): string {
  return `${styleText("red", `오류: ${message}`)}\n`;
}

/** readline 기반 화면. 이벤트를 그리고, 입력과 권한 응답만 하네스 세션에 돌려준다. */
export function createPlainUi({ input, output, terminal = isTty(input), historyFile }: PlainUiIo): ChatUi {
  const initialHistory = loadHistory(historyFile);
  const rl = createInterface({
    input,
    output,
    terminal,
    prompt: PROMPT,
    historySize: HISTORY_SIZE,
    history: [...initialHistory],
  });
  let activeQuestion: AbortController | undefined;
  let activeSession: HarnessSession | undefined;
  let lastIdleInterruptAt = 0;

  const write = (text: string): void => {
    if (text !== "") {
      output.write(text);
    }
  };

  const saveHistory =
    historyFile === undefined
      ? undefined
      : createHistorySaver(historyFile, (error) =>
          write(`\n${styleText("dim", `입력 기록을 저장하지 못했습니다: ${errorText(error)}`)}\n`),
        );

  // readline은 권한 질문의 답도 기록에 넣고, 답을 넘기기 전에 history 이벤트를 낸다.
  // 이벤트의 배열은 readline 내부 기록 자체이므로, 질문 중이면 직전 기록으로 되돌리고 저장하지 않는다.
  let acceptedHistory = initialHistory;
  rl.on("history", (history: string[]) => {
    if (activeQuestion) {
      history.splice(0, history.length, ...acceptedHistory);
      return;
    }
    acceptedHistory = [...history];
    saveHistory?.(history);
  });

  // 시작 질문(beforeStart) 중에 들어온 줄(파이프 입력 등). 다음에 묻는 쪽(ask)이 먼저 받고, 남은 줄은 시작 명령 뒤에 입력으로 처리한다.
  const linesDuringStartup: string[] = [];

  type AskResult = { kind: "answer"; text: string } | { kind: "cancelled"; by: "user" | "sdk" };

  // 사용자의 Ctrl+C(activeQuestion.abort)나 SDK의 취소 signal로 질문이 닫힐 수 있다.
  const ask = (question: string, sdkSignal: AbortSignal | undefined): Promise<AskResult> => {
    // 이미 abort된 질문이면 모아 둔 줄을 쓰지 않고 남겨 둔다.
    if (sdkSignal?.aborted) {
      return Promise.resolve({ kind: "cancelled", by: "sdk" });
    }
    // 시작 질문 중에 모아 둔 줄이 있으면 그것을 답으로 먼저 쓴다(파이프 입력에서 고르기 답 등).
    const buffered = linesDuringStartup.shift();
    if (buffered !== undefined) {
      write(`${question}${buffered}\n`);
      return Promise.resolve({ kind: "answer", text: buffered });
    }
    return new Promise((resolve) => {
      const controller = new AbortController();
      activeQuestion = controller;
      const signal = sdkSignal ? AbortSignal.any([controller.signal, sdkSignal]) : controller.signal;
      signal.addEventListener(
        "abort",
        () => {
          activeQuestion = undefined;
          resolve({ kind: "cancelled", by: sdkSignal?.aborted ? "sdk" : "user" });
        },
        { once: true },
      );
      rl.question(question, { signal }, (answer) => {
        activeQuestion = undefined;
        resolve({ kind: "answer", text: answer });
      });
    });
  };

  const askPermission: PermissionPrompter = async (request) => {
    const { toolName, summary, signal, plan, alwaysAllow, askReason } = request;
    const alwaysChoice = alwaysAllow === undefined ? "" : ` [a]${alwaysAllow.label}`;
    const question =
      plan === undefined ? `\n${toolName}(${summary}) 허용할까요? [y]이번만 [n]거부${alwaysChoice} › ` : PLAN_QUESTION;
    // 항상 허용 문구가 없으면 저장할 규칙이 없으므로 a는 받지 않는다.
    const parseTool = (answer: string): PermissionDecision | undefined => {
      const decision = parseDecision(answer);
      return decision === "always" && alwaysAllow === undefined ? undefined : decision;
    };
    const parse = plan === undefined ? parseTool : parsePlanDecision;
    if (plan !== undefined && !signal?.aborted) {
      write(formatPlanPreview(request, plan));
    }
    if (plan === undefined && askReason !== undefined && !signal?.aborted) {
      write(`\n${styleText("dim", askReason)}`);
    }
    for (;;) {
      if (signal?.aborted) {
        return "deny";
      }
      const result = await ask(question, signal);
      if (result.kind === "cancelled") {
        if (result.by === "user") {
          void activeSession?.interrupt();
        }
        return "deny";
      }
      const decision = parse(result.text);
      if (decision) {
        return decision;
      }
    }
  };

  /** 질문을 하나씩 보이고 답을 모은다. 취소되면 undefined. */
  const askQuestions = async ({ questions, signal }: UserQuestionRequest): Promise<UserQuestionAnswers | undefined> => {
    const answers: UserQuestionAnswers = {};
    for (const [index, question] of questions.entries()) {
      if (signal?.aborted) {
        return undefined;
      }
      write(`\n${formatQuestionPrompt(question, index, questions.length)}\n`);
      for (;;) {
        const result = await ask(ANSWER_PROMPT, signal);
        if (result.kind === "cancelled") {
          if (result.by === "user") {
            void activeSession?.interrupt();
          }
          return undefined;
        }
        const answer = parseQuestionAnswer(result.text, question);
        if (answer !== undefined) {
          answers[question.question] = answer;
          break;
        }
      }
    }
    return answers;
  };

  /** 세션 목록을 번호와 함께 보이고 번호로 고르게 한다. 빈 답이나 Ctrl+C는 취소. */
  const askSession = async (items: SessionListItem[]): Promise<string | undefined> => {
    const now = Date.now();
    const lines = items.map((item, index) => `  ${index + 1}. ${item.title} · ${formatSessionTime(item.lastModified, now)}`);
    write(`\n이어서 열 세션 (최신순, 빈 줄은 취소)\n${lines.join("\n")}\n`);
    for (;;) {
      const result = await ask(PICK_PROMPT, undefined);
      if (result.kind === "cancelled" || result.text.trim() === "") {
        return undefined;
      }
      const picked = /^\d+$/.test(result.text.trim()) ? items[Number(result.text.trim()) - 1] : undefined;
      if (picked !== undefined) {
        return picked.sessionId;
      }
    }
  };

  // readline은 질문을 한 번에 하나만 받을 수 있으므로 동시에 온 권한 요청과 질문을 차례로 묻는다.
  let questionQueue: Promise<unknown> = Promise.resolve();
  const enqueue = <T>(askNext: () => Promise<T>): Promise<T> => {
    const result = questionQueue.then(askNext);
    questionQueue = result.catch(() => undefined);
    return result;
  };
  const prompter: PermissionPrompter = (request) => enqueue(() => askPermission(request));
  const asker: UserQuestionPrompter = (request) => enqueue(() => askQuestions(request));
  const pickSession = (items: SessionListItem[]): Promise<string | undefined> => enqueue(() => askSession(items));

  const interruptTurn = (session: HarnessSession): void => {
    void session.interrupt();
    write(`\n${styleText("yellow", "(중단됨)")}\n`);
  };

  const run = (
    session: HarnessSession,
    { commandContext, usageAfterTurn, startupCommand, readWorkspace, resume, notices, beforeStart }: UiRunOptions,
  ): Promise<void> =>
    new Promise((resolve) => {
      activeSession = session;
      const multiline = new MultilineBuffer();
      const markdown = createMarkdownRenderer();
      /** 시작 질문(beforeStart)이 끝나기 전에는 프롬프트를 띄우지 않고 입력을 받지 않는다. */
      let starting = beforeStart !== undefined;

      const promptIfIdle = (): void => {
        if (!session.isBusy && !starting) {
          rl.prompt();
        }
      };

      // 입력 중이던 줄을 보존한 채 프롬프트를 다시 그린다.
      const redrawPromptIfIdle = (): void => {
        if (!session.isBusy && !starting) {
          rl.prompt(true);
        }
      };

      const printStatusLine = async (): Promise<void> => {
        try {
          const snapshot = await usageAfterTurn();
          const statusLine = formatStatusLine({
            model: session.currentModel,
            permissionMode: session.currentPermissionMode,
            sessionCostUsd: session.totalCostUsd,
            remainingCreditUsd: remainingCreditUsd(snapshot),
          });
          // 위치는 보조 정보라 읽지 못하면 빼고 보인다.
          const workspace = await readWorkspace?.().catch(() => undefined);
          const location = workspace === undefined ? "" : `${styleText("cyan", formatLocation(workspace))}${styleText("dim", " · ")}`;
          write(`${location}${statusLine}\n`);
        } catch (error) {
          write(errorLine(`사용량을 기록하지 못했습니다: ${errorText(error)}`));
        }
      };

      // 서브에이전트 id → 묶음 자리(들여쓰기·설명). 그 서브에이전트의 도구·오류는 한 단계 더 들여쓴다.
      let agentPlaces: AgentPlaces = {};
      const placeOf = (event: HarnessEvent): AgentPlace => {
        agentPlaces = withAgentPlace(agentPlaces, event);
        return agentPlaceOf(agentPlaces, event);
      };

      const renderEvent = async (event: HarnessEvent): Promise<void> => {
        if (event.type === "text_delta" && event.agentId === undefined) {
          write(markdown.push(event.text));
          return;
        }
        // 응답 조각마다 오거나 그리지 않는 이벤트는 마크다운 줄을 끊지 않도록 flush하지 않는다.
        if (drawsNothing(event)) {
          return;
        }
        write(markdown.flush());
        write(formatEvent(event, { width: columnsOf(output), ...placeOf(event) }));
        if (event.type === "turn_result") {
          await printStatusLine();
        }
        if (event.type === "turn_result" || event.type === "error") {
          promptIfIdle();
        }
        if (event.type === "permission_mode") {
          redrawPromptIfIdle();
        }
        if (event.type === "session_closed") {
          unsubscribeNotices();
          rl.close();
          resolve();
        }
      };

      // 사용량 기록을 기다리는 동안 다음 이벤트가 먼저 그려지지 않도록 차례로 처리한다.
      let rendering: Promise<void> = Promise.resolve();
      session.onEvent((event) => {
        rendering = rendering
          .then(() => renderEvent(event))
          .catch((error: unknown) => write(errorLine(errorText(error))));
      });

      const print = (text: string): void => {
        output.write(`${text}\n`);
      };

      /** 입력 한 건을 처리한다. 명령이면 끝날 때 resolve한다. */
      const submit = (text: string): Promise<void> => {
        const parsed = parseInput(text);
        if (parsed.kind === "prompt") {
          session.send(text);
          promptIfIdle();
          return Promise.resolve();
        }
        return runCommand(parsed, { ...commandContext, print, pickSession, askQuestions: asker })
          .catch((error: unknown) => write(errorLine(errorText(error))))
          .finally(promptIfIdle);
      };

      const handleLine = (line: string): void => {
        const text = multiline.push(line);
        if (text === undefined) {
          rl.setPrompt(CONTINUATION_PROMPT);
          rl.prompt();
          return;
        }
        rl.setPrompt(PROMPT);
        submit(text);
      };

      rl.on("line", (line) => {
        if (starting) {
          linesDuringStartup.push(line);
          return;
        }
        handleLine(line);
      });

      rl.on("SIGINT", () => {
        if (activeQuestion) {
          activeQuestion.abort();
          return;
        }
        if (multiline.isCollecting) {
          multiline.reset();
          rl.setPrompt(PROMPT);
          write("\n");
          rl.prompt();
          return;
        }
        // 시작 질문 중 질문이 없을 때(소스 훑기 등)의 처음 SIGINT는 시작 흐름을 취소한다.
        if (starting && !startupAbort.signal.aborted) {
          startupAbort.abort();
          write(`\n${styleText("dim", "(시작 질문을 취소했습니다)")}\n`);
          return;
        }
        if (session.isBusy) {
          interruptTurn(session);
          return;
        }
        const now = Date.now();
        if (now - lastIdleInterruptAt <= EXIT_CONFIRM_WINDOW_MS) {
          void session.close();
          return;
        }
        lastIdleInterruptAt = now;
        write(`\n${styleText("dim", "한 번 더 누르면 종료합니다")}\n`);
        promptIfIdle();
      });

      rl.on("close", () => {
        void session.close();
      });

      if (terminal) {
        emitKeypressEvents(input);
        input.on("keypress", (_text: string | undefined, key: { name?: string; shift?: boolean } | undefined) => {
          if (key?.name === "escape" && !activeQuestion && session.isBusy) {
            interruptTurn(session);
          }
          if (key?.name === "tab" && key.shift === true && !activeQuestion) {
            session
              .setPermissionMode(nextPermissionMode(session.currentPermissionMode))
              .catch((error: unknown) => {
                write(formatEvent({ type: "error", message: errorText(error) }));
                redrawPromptIfIdle();
              });
          }
        });
      }

      const unsubscribeNotices =
        notices?.subscribe((text) => {
          write(`\n${styleText("yellow", text)}\n`);
          redrawPromptIfIdle();
        }) ?? (() => undefined);
      const startupAbort = new AbortController();
      const startupIo = { ask: asker, print, signal: startupAbort.signal };
      void startSession(session, resume, {
        ...(commandContext.migration === undefined ? {} : { migration: commandContext.migration }),
        print: (text) => write(`${styleText("dim", text)}\n`),
        ...(beforeStart === undefined ? {} : { beforeStart: () => beforeStart(startupIo) }),
        onReady: () => {
          starting = false;
          // 시작 명령의 질문(/resume 고르기 등)이 모아 둔 줄을 먼저 받고, 남은 줄은 명령이 끝난 뒤 입력으로 처리한다.
          const commandDone =
            startupCommand === undefined
              ? Promise.resolve(rl.prompt())
              : // 명령이 끝나면 submit이 프롬프트를 띄운다.
                submit(startupCommand);
          void commandDone.then(() => {
            for (const line of linesDuringStartup.splice(0)) {
              handleLine(line);
            }
          });
        },
      });
    });

  return { prompter, asker, run };
}
