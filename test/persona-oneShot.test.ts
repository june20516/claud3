import type { Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, it } from "vitest";
import { OneShotQueryError, runStructuredQuery } from "../src/persona/oneShot.js";
import type { OneShotQueryFn } from "../src/persona/oneShot.js";

function message(partial: Record<string, unknown>): SDKMessage {
  return { uuid: "u", session_id: "s1", ...partial } as unknown as SDKMessage;
}

function fakeQuery(messages: SDKMessage[]): { queryFn: OneShotQueryFn; calls: { prompt: string; options: Options }[] } {
  const calls: { prompt: string; options: Options }[] = [];
  const queryFn: OneShotQueryFn = (params) => {
    calls.push(params);
    return (async function* () {
      yield* messages;
    })();
  };
  return { queryFn, calls };
}

function successResult(output: unknown, cost = 0.01): SDKMessage {
  return message({ type: "result", subtype: "success", structured_output: output, total_cost_usd: cost });
}

describe("runStructuredQuery", () => {
  it("성공 결과의 structured_output과 비용을 돌려준다", async () => {
    const { queryFn } = fakeQuery([message({ type: "assistant" }), successResult({ a: 1 }, 0.02)]);
    expect(await runStructuredQuery(queryFn, "p", {})).toEqual({ output: { a: 1 }, costUsd: 0.02 });
  });

  it("실패 결과면 subtype과 비용을 담아 던진다", async () => {
    const { queryFn } = fakeQuery([message({ type: "result", subtype: "error_max_budget_usd", total_cost_usd: 0.5 })]);
    const error = await runStructuredQuery(queryFn, "p", {}).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(OneShotQueryError);
    expect(error).toMatchObject({ subtype: "error_max_budget_usd", costUsd: 0.5 });
  });

  it("structured_output이 없으면 결과 글의 JSON을 읽는다", async () => {
    const { queryFn } = fakeQuery([
      message({ type: "result", subtype: "success", result: "답:\n```json\n{\"a\": 2}\n```", total_cost_usd: 0 }),
    ]);
    expect((await runStructuredQuery(queryFn, "p", {})).output).toEqual({ a: 2 });
  });

  it("structured_output도 JSON 글도 없으면 output은 undefined", async () => {
    const { queryFn } = fakeQuery([message({ type: "result", subtype: "success", result: "모르겠어요", total_cost_usd: 0 })]);
    expect((await runStructuredQuery(queryFn, "p", {})).output).toBeUndefined();
  });

  it("결과 메시지 없이 끝나면 던진다", async () => {
    const { queryFn } = fakeQuery([]);
    await expect(runStructuredQuery(queryFn, "p", {})).rejects.toThrow();
  });

  it("onMessage로 모든 메시지를 넘겨 준다", async () => {
    const seen: string[] = [];
    const { queryFn } = fakeQuery([message({ type: "assistant" }), successResult({})]);
    await runStructuredQuery(queryFn, "p", {}, (sdkMessage) => seen.push(sdkMessage.type));
    expect(seen).toEqual(["assistant", "result"]);
  });
});
