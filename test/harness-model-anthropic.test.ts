import { describe, expect, it } from "vitest";
import type { Message } from "@anthropic-ai/sdk/resources/messages";
import { createAnthropicModelClient, stripUnsupportedSchemaKeywords } from "../src/harness/model/anthropic.js";
import { ModelCallError, ModelKeyUnavailableError } from "../src/harness/model/client.js";
import { estimateCostUsd } from "../src/harness/pricing.js";

type Block = Message["content"][number];

function reply(overrides: { content?: Block[]; stop_reason?: Message["stop_reason"] } = {}): Message {
  return {
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: "claude-haiku-5-5",
    content: overrides.content ?? [{ type: "text", text: '{"ok":true}', citations: null }],
    stop_reason: overrides.stop_reason ?? "end_turn",
    stop_sequence: null,
    usage: {
      input_tokens: 100,
      output_tokens: 20,
      cache_read_input_tokens: 30,
      cache_creation_input_tokens: 10,
    },
  } as unknown as Message;
}

const schema = { type: "object", properties: { ok: { type: "boolean" } } };

function setup(message: Message) {
  const calls: Array<{ body: Record<string, unknown>; options: { signal?: AbortSignal } | undefined }> = [];
  const client = createAnthropicModelClient({
    apiKey: async () => "test-key",
    createMessage: async (body, options) => {
      calls.push({ body: body as unknown as Record<string, unknown>, options });
      return message;
    },
  });
  return { calls, client };
}

const request = { model: "claude-haiku-5-5", system: "시스템", prompt: "질문", schema, maxTokens: 500, purpose: "toneJudge" as const };

describe("createAnthropicModelClient 키", () => {
  it("부를 때마다 키를 읽고, 키가 바뀌었을 때만 클라이언트를 새로 만든다", async () => {
    let key = "k1";
    const made: string[] = [];
    const client = createAnthropicModelClient({
      apiKey: async () => key,
      createClient: (apiKey) => {
        made.push(apiKey);
        return async () => reply();
      },
    });
    await client.structured(request);
    await client.structured(request);
    expect(made).toEqual(["k1"]);
    key = "k2";
    await client.structured(request);
    expect(made).toEqual(["k1", "k2"]);
  });

  it("키를 읽지 못하면 그 오류로 던지고 다음 호출에서 다시 읽는다", async () => {
    let fail = true;
    const client = createAnthropicModelClient({
      apiKey: async () => {
        if (fail) throw new Error("키 없음");
        return "k";
      },
      createClient: () => async () => reply(),
    });
    const error: unknown = await client.structured(request).catch((e: unknown) => e);
    // 요청을 보내기 전 실패라 기록 래퍼가 비용을 적지 않게 전용 오류로 감싼다
    expect(error).toBeInstanceOf(ModelKeyUnavailableError);
    expect((error as Error).message).toContain("키 없음");
    fail = false;
    await expect(client.structured(request)).resolves.toMatchObject({ value: { ok: true } });
  });
});

describe("createAnthropicModelClient", () => {
  it("모델·max_tokens·system·사용자 메시지·구조화 출력 schema를 요청에 담는다", async () => {
    const { calls, client } = setup(reply());
    await client.structured(request);
    expect(calls[0].body).toEqual({
      model: "claude-haiku-5-5",
      max_tokens: 500,
      system: "시스템",
      messages: [{ role: "user", content: "질문" }],
      output_config: { format: { type: "json_schema", schema: { ...schema, additionalProperties: false } } },
    });
  });

  it("system이 없으면 요청에 넣지 않는다", async () => {
    const { calls, client } = setup(reply());
    await client.structured({ ...request, system: undefined });
    expect("system" in calls[0].body).toBe(false);
  });

  it("응답 글의 JSON, 토큰 네 칸, 추정 비용을 돌려준다", async () => {
    const { client } = setup(reply());
    const result = await client.structured(request);
    const usage = { input: 100, cacheRead: 30, cacheWrite: 10, output: 20 };
    expect(result.value).toEqual({ ok: true });
    expect(result.usage).toEqual(usage);
    expect(result.costUsd).toBe(estimateCostUsd("claude-haiku-5-5", usage));
  });

  it("가격표를 받으면 호출마다 다시 읽어 비용을 낸다(실패 비용도)", async () => {
    const price = { input: 1000, output: 0, cacheRead: 0, cacheWrite: 0 };
    let table = { "claude-haiku-5-5": price };
    let message = reply();
    const client = createAnthropicModelClient({
      apiKey: async () => "test-key",
      createMessage: async () => message,
      priceTable: () => table,
    });
    expect((await client.structured(request)).costUsd).toBeCloseTo(0.1);
    table = { "claude-haiku-5-5": { ...price, input: 2000 } };
    message = reply({ stop_reason: "refusal" });
    await expect(client.structured(request)).rejects.toMatchObject({ costUsd: 0.2 });
  });

  it("캐시 토큰이 null이면 0으로 센다", async () => {
    const message = reply();
    message.usage.cache_read_input_tokens = null;
    message.usage.cache_creation_input_tokens = null;
    const { client } = setup(message);
    const result = await client.structured(request);
    expect(result.usage).toEqual({ input: 100, cacheRead: 0, cacheWrite: 0, output: 20 });
  });

  it.each(["refusal", "max_tokens"] as const)("stop_reason이 %s이면 비용과 함께 ModelCallError를 던진다", async (reason) => {
    const { client } = setup(reply({ stop_reason: reason }));
    const error = await client.structured(request).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ModelCallError);
    expect((error as ModelCallError).reason).toBe(reason);
    expect((error as ModelCallError).costUsd).toBeGreaterThan(0);
    expect((error as ModelCallError).usage).toEqual({ input: 100, cacheRead: 30, cacheWrite: 10, output: 20 });
  });

  it("응답 글이 JSON이 아니면 invalid_json", async () => {
    const { client } = setup(reply({ content: [{ type: "text", text: "not json", citations: null }] }));
    await expect(client.structured(request)).rejects.toMatchObject({ reason: "invalid_json" });
  });

  it("text 블록이 없으면 no_text", async () => {
    const { client } = setup(reply({ content: [] }));
    await expect(client.structured(request)).rejects.toMatchObject({ reason: "no_text" });
  });

  it("signal을 요청 옵션으로 넘긴다", async () => {
    const { calls, client } = setup(reply());
    const controller = new AbortController();
    await client.structured({ ...request, signal: controller.signal });
    expect(calls[0].options?.signal).toBe(controller.signal);
  });

  it("클라이언트가 던진 오류는 그대로 다시 던진다", async () => {
    const failure = new Error("network");
    const client = createAnthropicModelClient({
      apiKey: async () => "test-key",
      createMessage: async () => {
        throw failure;
      },
    });
    await expect(client.structured(request)).rejects.toBe(failure);
  });

  it("API가 거부하는 키워드를 뺀 schema를 보내고 원본은 바꾸지 않는다", async () => {
    const original = {
      type: "object",
      properties: {
        items: { type: "array", maxItems: 3, items: { type: "object", properties: { tags: { type: "array", maxItems: 2 } } } },
      },
    };
    const snapshot = structuredClone(original);
    const { calls, client } = setup(reply());
    await client.structured({ ...request, schema: original });
    const sent = (calls[0].body.output_config as { format: { schema: unknown } }).format.schema;
    expect(JSON.stringify(sent)).not.toContain("maxItems");
    expect(original).toEqual(snapshot);
  });
});

describe("stripUnsupportedSchemaKeywords", () => {
  it("중첩된 array의 maxItems와 숫자·문자열 제약을 뺀다", () => {
    const stripped = stripUnsupportedSchemaKeywords({
      type: "array",
      maxItems: 5,
      items: { type: "object", properties: { n: { type: "integer", minimum: 0, maximum: 3 }, s: { type: "string", maxLength: 9 } } },
    });
    expect(stripped).toEqual({
      type: "array",
      items: { type: "object", additionalProperties: false, properties: { n: { type: "integer" }, s: { type: "string" } } },
    });
  });

  it("minItems는 0·1만 남긴다", () => {
    expect(stripUnsupportedSchemaKeywords({ type: "array", minItems: 1 })).toEqual({ type: "array", minItems: 1 });
    expect(stripUnsupportedSchemaKeywords({ type: "array", minItems: 2 })).toEqual({ type: "array" });
  });

  it("속성 이름이 키워드와 같아도 지우지 않는다", () => {
    const schema = { type: "object", properties: { maximum: { type: "integer", maximum: 3 } } };
    expect(stripUnsupportedSchemaKeywords(schema)).toEqual({
      type: "object",
      additionalProperties: false,
      properties: { maximum: { type: "integer" } },
    });
  });

  it("object에 additionalProperties가 없으면 false로 채우고 기존 값은 그대로 둔다", () => {
    const original = {
      type: "object",
      properties: {
        list: { type: "array", items: { type: "object", properties: { a: { type: "string" } } } },
        open: { type: "object", additionalProperties: true },
        inferred: { properties: { b: { type: "string" } } },
      },
    };
    const snapshot = structuredClone(original);
    expect(stripUnsupportedSchemaKeywords(original)).toEqual({
      type: "object",
      additionalProperties: false,
      properties: {
        list: {
          type: "array",
          items: { type: "object", additionalProperties: false, properties: { a: { type: "string" } } },
        },
        open: { type: "object", additionalProperties: true },
        inferred: { additionalProperties: false, properties: { b: { type: "string" } } },
      },
    });
    expect(original).toEqual(snapshot);
  });

  it("속성 이름이 properties여도 object로 보지 않는다", () => {
    const schema = { type: "object", properties: { properties: { type: "string" } } };
    expect(stripUnsupportedSchemaKeywords(schema)).toEqual({
      type: "object",
      additionalProperties: false,
      properties: { properties: { type: "string" } },
    });
  });
});
