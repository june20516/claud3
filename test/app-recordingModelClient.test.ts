import { describe, expect, it, vi } from "vitest";
import { createRecordingModelClient, noResponseEstimate } from "../src/app/recordingModelClient.js";
import { ModelCallError, ModelKeyUnavailableError } from "../src/harness/model/client.js";
import type { ModelClient, StructuredRequest } from "../src/harness/model/client.js";
import type { TokenUsage } from "../src/harness/events.js";
import { estimateCost } from "../src/harness/pricing.js";
import type { UsageCall } from "../src/usageLog.js";

const u = (input: number, output: number): TokenUsage => ({ input, cacheRead: 0, cacheWrite: 0, output });

function req(overrides: Partial<StructuredRequest> = {}): StructuredRequest {
  return {
    model: "claude-haiku-5-5",
    system: "시스템",
    prompt: "프롬프트",
    schema: { type: "object" },
    maxTokens: 100,
    purpose: "toneJudge",
    ...overrides,
  };
}

const NOW = new Date("2026-12-17T01:02:03.000Z");

function setup(inner: ModelClient, ...rest: [] | [string | undefined]) {
  const sessionId = rest.length === 0 ? "s1" : rest[0];
  const record = vi.fn<(call: UsageCall) => void>();
  const client = createRecordingModelClient(inner, { sessionId: () => sessionId, record, now: () => NOW });
  return { client, record };
}

describe("createRecordingModelClient", () => {
  it("성공하면 kind persona·purpose·세션 id·모델 사용량으로 한 줄", async () => {
    const inner: ModelClient = { structured: async () => ({ value: { ok: 1 }, usage: u(10, 5), costUsd: 0.1 }) };
    const { client, record } = setup(inner);
    const result = await client.structured(req());
    expect(result.value).toEqual({ ok: 1 });
    expect(record).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith({
      at: NOW.toISOString(),
      sessionId: "s1",
      kind: "persona",
      purpose: "toneJudge",
      models: { "claude-haiku-5-5": { ...u(10, 5), webSearchRequests: 0 } },
      usd: estimateCost("claude-haiku-5-5", u(10, 5)).usd,
      modelUsd: { "claude-haiku-5-5": estimateCost("claude-haiku-5-5", u(10, 5)).usd },
    });
  });

  it("가격표를 받으면 성공·응답 전 끊김 금액에 쓰고 modelUsd를 같은 값으로 적는다", async () => {
    const table = { "claude-haiku-5-5": { input: 0, output: 1000, cacheRead: 0, cacheWrite: 0 } };
    let fail = false;
    const record = vi.fn<(call: UsageCall) => void>();
    const client = createRecordingModelClient(
      {
        structured: async () => {
          if (fail) throw new Error("끊김");
          return { value: 1, usage: u(1, 1000), costUsd: 0 };
        },
      },
      { sessionId: () => "s1", record, priceTable: () => table },
    );
    await client.structured(req());
    fail = true;
    await expect(client.structured(req({ maxTokens: 2000 }))).rejects.toThrow("끊김");
    expect(record.mock.calls.map(([call]) => [call.usd, call.modelUsd])).toEqual([
      [1, { "claude-haiku-5-5": 1 }],
      [2, { "claude-haiku-5-5": 2 }],
    ]);
  });

  it("rulebookMerge는 kind rulebookMerge, purpose 없음", async () => {
    const inner: ModelClient = { structured: async () => ({ value: 1, usage: u(1, 1), costUsd: 0 }) };
    const { client, record } = setup(inner);
    await client.structured(req({ purpose: "rulebookMerge" }));
    const call = record.mock.calls[0]![0];
    expect(call.kind).toBe("rulebookMerge");
    expect("purpose" in call).toBe(false);
  });

  it("ModelCallError는 그 비용·사용량으로 한 줄 적고 같은 오류를 던진다", async () => {
    const error = new ModelCallError("max_tokens", 0.03, u(7, 9));
    const { client, record } = setup({ structured: async () => Promise.reject(error) });
    await expect(client.structured(req())).rejects.toBe(error);
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "persona",
        usd: 0.03,
        models: { "claude-haiku-5-5": { ...u(7, 9), webSearchRequests: 0 } },
      }),
    );
    expect("approx" in record.mock.calls[0]![0]).toBe(false);
  });

  it("ModelCallError에 usage가 없으면 토큰 0으로 적는다", async () => {
    const { client, record } = setup({ structured: async () => Promise.reject(new ModelCallError("no_text", 0.02)) });
    await expect(client.structured(req())).rejects.toBeInstanceOf(ModelCallError);
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({ usd: 0.02, models: { "claude-haiku-5-5": { ...u(0, 0), webSearchRequests: 0 } } }),
    );
  });

  it("abort 등 그 밖의 예외는 noResponse 어림으로 한 줄 적고 같은 예외를 던진다", async () => {
    const abort = new Error("aborted");
    const { client, record } = setup({ structured: async () => Promise.reject(abort) });
    const request = req();
    await expect(client.structured(request)).rejects.toBe(abort);
    const estimate = noResponseEstimate(request);
    expect(estimate.approx).toBe("noResponse");
    const inputChars = [..."시스템"].length + [..."프롬프트"].length + JSON.stringify(request.schema).length;
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        usd: estimate.usd,
        approx: "noResponse",
        models: { "claude-haiku-5-5": { input: inputChars, cacheRead: 0, cacheWrite: 0, output: 100, webSearchRequests: 0 } },
      }),
    );
  });

  it("API 키를 읽지 못한 호출은 보내지 않았으니 기록하지 않고 같은 오류를 던진다", async () => {
    const error = new ModelKeyUnavailableError(new Error("키 없음"));
    const { client, record } = setup({ structured: async () => Promise.reject(error) });
    await expect(client.structured(req())).rejects.toBe(error);
    expect(record).not.toHaveBeenCalled();
  });

  it("세션 id가 없으면 sessionId 칸이 없다", async () => {
    const inner: ModelClient = { structured: async () => ({ value: 1, usage: u(1, 1), costUsd: 0 }) };
    const { client, record } = setup(inner, undefined);
    await client.structured(req());
    expect("sessionId" in record.mock.calls[0]![0]).toBe(false);
  });

  it("가격표에 없는 모델의 성공 호출은 approx를 싣는다", async () => {
    const inner: ModelClient = { structured: async () => ({ value: 1, usage: u(1000, 1000), costUsd: 0 }) };
    const { client, record } = setup(inner);
    await client.structured(req({ model: "claude-unknown-9" }));
    const expected = estimateCost("claude-unknown-9", u(1000, 1000));
    expect(expected.approx).toBeDefined();
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ usd: expected.usd, approx: expected.approx }));
  });

  it("record가 던져도 삼키고 결과를 돌려준다", async () => {
    const inner: ModelClient = { structured: async () => ({ value: 1, usage: u(1, 1), costUsd: 0 }) };
    const client = createRecordingModelClient(inner, {
      sessionId: () => undefined,
      record: () => {
        throw new Error("디스크");
      },
    });
    await expect(client.structured(req())).resolves.toMatchObject({ value: 1 });
  });
});
