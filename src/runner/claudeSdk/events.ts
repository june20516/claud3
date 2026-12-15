/** SDK 메시지 → `RunnerEvent` 변환 (I/O 없음). 비용은 계산하지 않는다(하네스 몫). */
import type { SDKMessage, SDKResultMessage, SDKStatusMessage } from "@anthropic-ai/claude-agent-sdk";
import type { RunnerEvent, TokenUsage } from "../../harness/events.js";
import { isRecord } from "../../harness/guards.js";
import { displayToolName } from "./tools.js";

const SUMMARY_MAX_LENGTH = 80;
const UNKNOWN_COMPACT_ERROR = "알 수 없는 오류";
/** 서브에이전트를 띄우는 SDK 도구. 예전 이름 `Task`도 받는다. */
const AGENT_TOOLS: readonly string[] = ["Agent", "Task"];
/** 받는 중인 응답의 토큰 추정에 쓰는 글자 수. 정확한 값은 응답이 끝날 때 message_delta로 온다. */
const ESTIMATED_CHARS_PER_TOKEN = 4;

function truncate(text: string): string {
  return text.length <= SUMMARY_MAX_LENGTH ? text : `${text.slice(0, SUMMARY_MAX_LENGTH - 1)}…`;
}

function firstLine(text: string): string {
  return text.split("\n", 1)[0] ?? "";
}

function stringField(input: Record<string, unknown>, key: string): string {
  const value = input[key];
  return typeof value === "string" ? value : "";
}

function numberField(input: Record<string, unknown>, key: string): number {
  const value = input[key];
  return typeof value === "number" ? value : 0;
}

function summarizeQuestions(questions: unknown): string {
  if (!Array.isArray(questions)) return "";
  const [first]: unknown[] = questions;
  const firstQuestion = isRecord(first) ? stringField(first, "question") : "";
  return questions.length > 1 ? `질문 ${questions.length}개: ${firstQuestion}` : firstQuestion;
}

/** 도구 입력을 한 줄 요약으로. 이름은 하네스에 내는 이름(접두어를 뗀 것)이다. */
export function summarizeToolInput(toolName: string, input: Record<string, unknown>): string {
  switch (toolName) {
    case "Bash":
      return truncate(firstLine(stringField(input, "command")));
    case "Read":
    case "Edit":
    case "Write":
      return truncate(stringField(input, "file_path"));
    case "Grep":
    case "Glob":
      return truncate(stringField(input, "pattern"));
    case "AskUserQuestion":
    case "ask_user":
      return truncate(summarizeQuestions(input.questions));
    default:
      return truncate(JSON.stringify(input));
  }
}

function contentBlocks(content: unknown): Record<string, unknown>[] {
  return Array.isArray(content) ? content.filter(isRecord) : [];
}

function toolResultText(content: unknown): string {
  if (typeof content === "string") return content;
  const textBlock = contentBlocks(content).find((block) => block.type === "text" && typeof block.text === "string");
  return textBlock === undefined ? "" : stringField(textBlock, "text");
}

function resultErrorMessage(message: SDKResultMessage): string | undefined {
  if (message.subtype === "success") {
    return message.is_error ? message.result : undefined;
  }
  return message.errors.length > 0 ? message.errors.join("\n") : message.subtype;
}

/** 압축 시작과 실패만 알린다. 성공은 compact_boundary가 알린다. */
function compactStatusEvents(message: SDKStatusMessage): RunnerEvent[] {
  if (message.status === "compacting") return [{ type: "compact_start" }];
  if (message.compact_result === "failed") {
    return [{ type: "compact_failed", message: message.compact_error ?? UNKNOWN_COMPACT_ERROR }];
  }
  return [];
}

/** 받는 중인 응답 조각의 글자 수. 텍스트·도구 입력·생각 조각을 센다. */
function deltaLength(delta: Record<string, unknown>): number {
  return stringField(delta, "text").length + stringField(delta, "partial_json").length + stringField(delta, "thinking").length;
}

/** result의 usage를 읽는다. 없으면 undefined. */
function resultUsage(message: SDKResultMessage): TokenUsage | undefined {
  const usage: unknown = message.usage;
  if (!isRecord(usage)) return undefined;
  return {
    input: numberField(usage, "input_tokens"),
    cacheRead: numberField(usage, "cache_read_input_tokens"),
    cacheWrite: numberField(usage, "cache_creation_input_tokens"),
    output: numberField(usage, "output_tokens"),
  };
}

function withAgent<T extends RunnerEvent>(event: T, agentId: string | null): T {
  return agentId === null ? event : { ...event, agentId };
}

export interface EventMapper {
  map(message: SDKMessage): RunnerEvent[];
  /** 서브에이전트가 부른 도구면 그 서브에이전트 id(부른 Agent 도구의 toolUseId) */
  agentOf(toolUseId: string): string | undefined;
}

/**
 * SDK 메시지를 실행기 이벤트로 바꾸는 매퍼를 만든다. 연결마다 새로 만든다.
 * 최상위 글·생각은 stream_event에서만 낸다(최상위 assistant 메시지의 글은 중복이다).
 * 서브에이전트의 stream_event는 오지 않으므로 서브에이전트 글은 assistant 메시지에서 통째로 낸다.
 */
export function createEventMapper(): EventMapper {
  let model = "";
  // 이번 턴의 토큰. 턴 안의 API 호출(도구 사용마다 한 번)을 모두 더한다.
  let turnUsage: TokenUsage = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
  /** 진행 중인 응답에서 받은 글자 수. message_delta의 정확한 값이 오기 전까지 토큰을 추정한다. */
  let streamingChars = 0;
  const agentIds = new Set<string>();
  const toolOwners = new Map<string, string>();

  const tokenUsage = (): RunnerEvent => ({
    type: "token_usage",
    ...turnUsage,
    output: turnUsage.output + Math.ceil(streamingChars / ESTIMATED_CHARS_PER_TOKEN),
  });

  function streamEvents(event: Record<string, unknown>, agentId: string | null): RunnerEvent[] {
    if (event.type === "message_start") {
      const message = isRecord(event.message) ? event.message : {};
      const usage = isRecord(message.usage) ? message.usage : {};
      turnUsage = {
        input: turnUsage.input + numberField(usage, "input_tokens"),
        cacheRead: turnUsage.cacheRead + numberField(usage, "cache_read_input_tokens"),
        cacheWrite: turnUsage.cacheWrite + numberField(usage, "cache_creation_input_tokens"),
        output: turnUsage.output,
      };
      streamingChars = 0;
      return [tokenUsage()];
    }
    if (event.type === "message_delta") {
      const usage = isRecord(event.usage) ? event.usage : {};
      turnUsage = { ...turnUsage, output: turnUsage.output + numberField(usage, "output_tokens") };
      streamingChars = 0;
      return [tokenUsage()];
    }
    if (event.type === "content_block_delta" && isRecord(event.delta)) {
      const delta = event.delta;
      streamingChars += deltaLength(delta);
      const textEvents: RunnerEvent[] = [];
      if (delta.type === "text_delta") {
        textEvents.push(withAgent({ type: "text_delta", text: stringField(delta, "text") }, agentId));
      } else if (delta.type === "thinking_delta") {
        textEvents.push(withAgent({ type: "thinking_delta", text: stringField(delta, "thinking") }, agentId));
      }
      return [...textEvents, tokenUsage()];
    }
    return [];
  }

  function toolUseEvent(block: Record<string, unknown>, agentId: string | null): RunnerEvent[] {
    if (typeof block.id !== "string" || typeof block.name !== "string") return [];
    const input = isRecord(block.input) ? block.input : {};
    if (agentId !== null) toolOwners.set(block.id, agentId);
    if (AGENT_TOOLS.includes(block.name)) {
      agentIds.add(block.id);
      const start: RunnerEvent = {
        type: "agent_start",
        agentId: block.id,
        description: stringField(input, "description"),
        agentType: stringField(input, "subagent_type"),
      };
      return [agentId === null ? start : { ...start, parentAgentId: agentId }];
    }
    const name = displayToolName(block.name);
    return [withAgent({ type: "tool_start", toolUseId: block.id, name, summary: summarizeToolInput(name, input), input }, agentId)];
  }

  function assistantEvents(content: unknown, agentId: string | null): RunnerEvent[] {
    return contentBlocks(content).flatMap((block): RunnerEvent[] => {
      if (block.type === "tool_use") return toolUseEvent(block, agentId);
      // 최상위 글·생각은 stream_event로 이미 냈다.
      if (agentId === null) return [];
      if (block.type === "text") return [{ type: "text_delta", text: stringField(block, "text"), agentId }];
      if (block.type === "thinking") return [{ type: "thinking_delta", text: stringField(block, "thinking"), agentId }];
      return [];
    });
  }

  function userEvents(content: unknown, agentId: string | null): RunnerEvent[] {
    return contentBlocks(content).flatMap((block): RunnerEvent[] => {
      if (block.type !== "tool_result" || typeof block.tool_use_id !== "string") return [];
      const isError = block.is_error === true;
      toolOwners.delete(block.tool_use_id);
      if (agentIds.has(block.tool_use_id)) {
        agentIds.delete(block.tool_use_id);
        return [{ type: "agent_end", agentId: block.tool_use_id, isError }];
      }
      const summary = truncate(firstLine(toolResultText(block.content)));
      return [withAgent({ type: "tool_end", toolUseId: block.tool_use_id, isError, summary }, agentId)];
    });
  }

  function resultEvents(message: SDKResultMessage): RunnerEvent[] {
    const usage = resultUsage(message) ?? turnUsage;
    turnUsage = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
    streamingChars = 0;
    const errorMessage = resultErrorMessage(message);
    const isError = message.is_error || message.subtype !== "success";
    return [{ type: "turn_end", usage, model, isError, ...(errorMessage === undefined ? {} : { errorMessage }) }];
  }

  function map(message: SDKMessage): RunnerEvent[] {
    switch (message.type) {
      case "system":
        if (message.subtype === "init") {
          model = message.model;
          return [];
        }
        if (message.subtype === "status") return compactStatusEvents(message);
        if (message.subtype === "compact_boundary") {
          const { trigger, pre_tokens, post_tokens } = message.compact_metadata;
          return [
            { type: "compact_done", trigger, preTokens: pre_tokens, ...(post_tokens === undefined ? {} : { postTokens: post_tokens }) },
          ];
        }
        return [];
      case "stream_event":
        return isRecord(message.event) ? streamEvents(message.event, message.parent_tool_use_id) : [];
      case "assistant":
        return assistantEvents(message.message.content, message.parent_tool_use_id);
      case "user":
        return userEvents(message.message.content, message.parent_tool_use_id);
      case "result":
        return resultEvents(message);
      default:
        return [];
    }
  }

  return { map, agentOf: (toolUseId) => toolOwners.get(toolUseId) };
}
