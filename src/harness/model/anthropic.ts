import Anthropic from "@anthropic-ai/sdk";
import type { Message, MessageCreateParamsNonStreaming } from "@anthropic-ai/sdk/resources/messages";
import type { TokenUsage } from "../events.js";
import { isRecord } from "../guards.js";
import { estimateCostUsd, type PriceTable } from "../pricing.js";
import {
  ModelCallError,
  ModelKeyUnavailableError,
  type ModelClient,
  type StructuredRequest,
  type StructuredResult,
} from "./client.js";

export type MessagesCreate = (
  body: MessageCreateParamsNonStreaming,
  options?: { signal?: AbortSignal },
) => Promise<Message>;

/**
 * 구조화 출력 schema에서 API가 400으로 거부하는 키워드.
 * 근거: Claude 문서 Structured outputs의 "JSON Schema limitations > Not supported"
 * (https://platform.claude.com/docs/en/build-with-claude/structured-outputs)
 * — 숫자 제약(`minimum`·`maximum`·`multipleOf`), 문자열 제약(`minLength`·`maxLength`),
 * "minItems 0·1을 넘는 배열 제약". `maxItems`는 probe에서 400으로 확인했다.
 * 같은 문서에 따라 object에 `additionalProperties`가 없으면 false로 채운다(이미 있는 값은 그대로).
 * 문서에 이름이 없는 `exclusiveMinimum`·`exclusiveMaximum`은 숫자 제약의 같은 갈래라 함께 뺀다.
 */
const UNSUPPORTED_KEYWORDS = new Set([
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "minLength",
  "maxLength",
  "maxItems",
]);

/** 값이 schema가 아니라 데이터라서 손대지 않는 키워드 */
const DATA_KEYWORDS = new Set(["enum", "const", "default", "examples"]);

/** 값이 schema 하나가 아니라 "이름 → schema" 표인 키워드 */
const SCHEMA_MAP_KEYWORDS = new Set(["properties", "patternProperties", "$defs", "definitions"]);

function stripNode(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(stripNode);
  if (!isRecord(node)) return node;
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    if (UNSUPPORTED_KEYWORDS.has(key)) continue;
    if (key === "minItems" && typeof value === "number" && value > 1) continue;
    if (DATA_KEYWORDS.has(key)) result[key] = value;
    else result[key] = SCHEMA_MAP_KEYWORDS.has(key) && isRecord(value) ? stripSchemaMap(value) : stripNode(value);
  }
  // 문서: object는 additionalProperties가 false여야 한다(SDK 헬퍼는 채워 주지만 raw create는 아님)
  const isObjectSchema = node.type === "object" || "properties" in node;
  if (isObjectSchema && !("additionalProperties" in result)) result.additionalProperties = false;
  return result;
}

/** 속성 이름이 키워드와 같아도(`maximum` 속성 등) 지우지 않도록 표의 키는 그대로 둔다 */
function stripSchemaMap(map: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(map).map(([name, schema]) => [name, stripNode(schema)]));
}

/** API가 거부하는 키워드를 재귀적으로 뺀 복사본을 돌려준다. 원본은 바꾸지 않는다. */
export function stripUnsupportedSchemaKeywords(schema: Record<string, unknown>): Record<string, unknown> {
  return stripNode(schema) as Record<string, unknown>;
}

function toTokenUsage(usage: Message["usage"]): TokenUsage {
  return {
    input: usage.input_tokens,
    cacheRead: usage.cache_read_input_tokens ?? 0,
    cacheWrite: usage.cache_creation_input_tokens ?? 0,
    output: usage.output_tokens,
  };
}

function firstText(message: Message): string | undefined {
  for (const block of message.content) {
    if (block.type === "text") return block.text;
  }
  return undefined;
}

function parseJson(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false };
  }
}

function createDefaultMessagesCreate(apiKey: string): MessagesCreate {
  const client = new Anthropic({ apiKey });
  return (body, options) => client.messages.create(body, options);
}

export function createAnthropicModelClient(deps: {
  /** 부를 때마다 읽는다. 키를 바꾸면 다음 호출부터 새 키로 부른다 */
  apiKey: () => Promise<string>;
  /** 테스트용. 있으면 키를 읽지 않고 이것으로 부른다 */
  createMessage?: MessagesCreate;
  /** 테스트용. 키로 클라이언트를 만든다. 없으면 `@anthropic-ai/sdk` 클라이언트 */
  createClient?: (apiKey: string) => MessagesCreate;
  /** 비용 추정 가격표. 호출마다 읽는다. 없으면 기본 가격표 */
  priceTable?: () => PriceTable;
}): ModelClient {
  const createClient = deps.createClient ?? createDefaultMessagesCreate;
  // 키가 바뀔 때만 클라이언트를 새로 만든다
  let current: { apiKey: string; create: MessagesCreate } | undefined;
  async function messagesCreate(): Promise<MessagesCreate> {
    if (deps.createMessage !== undefined) return deps.createMessage;
    let apiKey: string;
    try {
      apiKey = await deps.apiKey();
    } catch (error) {
      throw new ModelKeyUnavailableError(error);
    }
    if (current?.apiKey !== apiKey) current = { apiKey, create: createClient(apiKey) };
    return current.create;
  }

  return {
    async structured(request: StructuredRequest): Promise<StructuredResult> {
      const createMessage = await messagesCreate();
      const body: MessageCreateParamsNonStreaming = {
        model: request.model,
        max_tokens: request.maxTokens,
        ...(request.system === undefined ? {} : { system: request.system }),
        messages: [{ role: "user", content: request.prompt }],
        output_config: { format: { type: "json_schema", schema: stripUnsupportedSchemaKeywords(request.schema) } },
      };
      const message = await createMessage(body, request.signal === undefined ? undefined : { signal: request.signal });

      const usage = toTokenUsage(message.usage);
      const costUsd = estimateCostUsd(request.model, usage, deps.priceTable?.());
      if (message.stop_reason === "refusal" || message.stop_reason === "max_tokens") {
        throw new ModelCallError(message.stop_reason, costUsd, usage);
      }
      const text = firstText(message);
      if (text === undefined) throw new ModelCallError("no_text", costUsd, usage);
      const parsed = parseJson(text);
      if (!parsed.ok) throw new ModelCallError("invalid_json", costUsd, usage);
      return { value: parsed.value, usage, costUsd };
    },
  };
}
