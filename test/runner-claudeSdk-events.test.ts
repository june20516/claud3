import { readFileSync } from "node:fs";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, it } from "vitest";
import type { RunnerEvent } from "../src/harness/events.js";
import { TOOL_RESULT_MAX_CHARS } from "../src/harness/record/types.js";
import { createEventMapper } from "../src/runner/claudeSdk/events.js";

function loadFixture(name: string): SDKMessage[] {
  return JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8")) as SDKMessage[];
}

// 테스트용으로 필요한 필드만 채운 SDK 메시지를 만든다.
function sdkMessage(partial: Record<string, unknown>): SDKMessage {
  return { uuid: "u", session_id: "s1", parent_tool_use_id: null, ...partial } as unknown as SDKMessage;
}

function initMessage(model = "m"): SDKMessage {
  return sdkMessage({ type: "system", subtype: "init", model, apiKeySource: "ANTHROPIC_API_KEY" });
}

function resultMessage(extra: Record<string, unknown> = {}): SDKMessage {
  return sdkMessage({ type: "result", subtype: "success", is_error: false, result: "ok", total_cost_usd: 0.01, ...extra });
}

function mapAll(messages: SDKMessage[]): RunnerEvent[] {
  const mapper = createEventMapper();
  return messages.flatMap((message) => mapper.map(message));
}

function withoutUsage(events: RunnerEvent[]): RunnerEvent[] {
  return events.filter((event) => event.type !== "token_usage");
}

const ZERO_USAGE = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };

describe("createEventMapper", () => {
  it("fixture turn1: text_delta 합이 'one', turn_end 1개(fixture의 usage·modelUsage·init 모델)", () => {
    const events = mapAll(loadFixture("probe-turn1.json"));

    const text = events.flatMap((event) => (event.type === "text_delta" ? [event.text] : [])).join("");
    expect(text).toBe("one");

    expect(events.filter((event) => event.type === "turn_end")).toEqual([
      {
        type: "turn_end",
        usage: { input: 2, cacheRead: 11354, cacheWrite: 17217, output: 3 },
        model: "claude-haiku-5-5",
        isError: false,
        usageByModel: {
          "claude-haiku-5-5": { input: 2, cacheRead: 11354, cacheWrite: 17217, output: 3, webSearchRequests: 0 },
        },
      },
    ]);
  });

  it("init 자체는 이벤트를 내지 않는다", () => {
    expect(mapAll([initMessage()])).toEqual([]);
  });

  it("모르는 메시지 종류와 모르는 system subtype은 이벤트를 내지 않는다", () => {
    expect(mapAll([sdkMessage({ type: "something_new" }), sdkMessage({ type: "system", subtype: "something_new" })])).toEqual([]);
  });

  it("최상위 글은 stream_event에서만 낸다(최상위 assistant 메시지의 text는 무시)", () => {
    const events = mapAll([
      sdkMessage({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "hi" } } }),
      sdkMessage({ type: "assistant", message: { content: [{ type: "text", text: "hi" }] } }),
    ]);
    expect(withoutUsage(events)).toEqual([{ type: "text_delta", text: "hi" }]);
  });

  it("thinking delta → thinking_delta", () => {
    const events = mapAll([
      sdkMessage({
        type: "stream_event",
        event: { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "음" } },
      }),
    ]);
    expect(withoutUsage(events)).toEqual([{ type: "thinking_delta", text: "음" }]);
  });

  it("parent_tool_use_id가 있는 stream_event의 글에는 agentId가 붙는다", () => {
    const events = mapAll([
      sdkMessage({
        type: "stream_event",
        parent_tool_use_id: "agent-1",
        event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "x" } },
      }),
    ]);
    expect(withoutUsage(events)).toEqual([{ type: "text_delta", text: "x", agentId: "agent-1" }]);
  });

  describe("token_usage", () => {
    const streamEvent = (event: Record<string, unknown>) => sdkMessage({ type: "stream_event", event });
    const messageStart = (input: number, cacheRead = 0, cacheCreation = 0) =>
      streamEvent({
        type: "message_start",
        message: {
          usage: {
            input_tokens: input,
            cache_read_input_tokens: cacheRead,
            cache_creation_input_tokens: cacheCreation,
            output_tokens: 1,
          },
        },
      });
    const textDelta = (text: string) =>
      streamEvent({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } });
    const messageDelta = (output: number) => streamEvent({ type: "message_delta", delta: {}, usage: { output_tokens: output } });
    const usages = (events: RunnerEvent[]) => events.filter((event) => event.type === "token_usage");

    it("message_start의 입력 토큰을 캐시 읽기·쓰기와 나눠 알린다", () => {
      expect(usages(mapAll([messageStart(100, 2000, 300)]))).toEqual([
        { type: "token_usage", input: 100, cacheRead: 2000, cacheWrite: 300, output: 0 },
      ]);
    });

    it("응답 조각이 오는 동안 받은 토큰을 글자 수로 추정해 늘리고, message_delta가 오면 정확한 값으로 바꾼다", () => {
      const events = mapAll([messageStart(10), textDelta("a".repeat(8)), textDelta("b".repeat(4)), messageDelta(5)]);
      expect(usages(events).map((event) => event.output)).toEqual([0, 2, 3, 5]);
    });

    it("도구 입력·생각 조각도 받은 토큰으로 센다", () => {
      const events = mapAll([
        messageStart(10),
        streamEvent({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: "x".repeat(8) } }),
        streamEvent({ type: "content_block_delta", index: 1, delta: { type: "thinking_delta", thinking: "y".repeat(4) } }),
      ]);
      expect(usages(events).map((event) => event.output)).toEqual([0, 2, 3]);
    });

    it("한 턴의 여러 API 호출은 더하고, 턴이 끝나면 0부터 다시 센다", () => {
      const events = mapAll([
        messageStart(100, 10),
        messageDelta(20),
        messageStart(150, 5, 1),
        messageDelta(30),
        resultMessage(),
        messageStart(70),
      ]);
      expect(usages(events)).toEqual([
        { type: "token_usage", input: 100, cacheRead: 10, cacheWrite: 0, output: 0 },
        { type: "token_usage", input: 100, cacheRead: 10, cacheWrite: 0, output: 20 },
        { type: "token_usage", input: 250, cacheRead: 15, cacheWrite: 1, output: 20 },
        { type: "token_usage", input: 250, cacheRead: 15, cacheWrite: 1, output: 50 },
        { type: "token_usage", input: 70, cacheRead: 0, cacheWrite: 0, output: 0 },
      ]);
    });

    it("result에 usage가 없으면 turn_end는 그 턴에 센 값을 쓴다", () => {
      const events = mapAll([messageStart(100, 10, 2), messageDelta(20), resultMessage()]);
      expect(events.at(-1)).toMatchObject({ type: "turn_end", usage: { input: 100, cacheRead: 10, cacheWrite: 2, output: 20 } });
    });
  });

  it("assistant의 tool_use → tool_start(name, summary, input)", () => {
    const events = mapAll([
      sdkMessage({
        type: "assistant",
        message: { content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "ls -la" } }] },
      }),
    ]);
    expect(events).toEqual([{ type: "tool_start", toolUseId: "t1", name: "Bash", summary: "ls -la", input: { command: "ls -la" } }]);
  });

  it("하네스 도구 이름은 mcp__harness__ 접두어를 떼고, 다른 MCP 도구 이름은 그대로 둔다", () => {
    const questions = [{ question: "무엇부터?" }];
    const events = mapAll([
      sdkMessage({
        type: "assistant",
        message: {
          content: [
            { type: "tool_use", id: "t1", name: "mcp__harness__ask_user", input: { questions } },
            { type: "tool_use", id: "t2", name: "mcp__persona__withdraw_profile_change", input: { reason: "r" } },
          ],
        },
      }),
    ]);
    expect(events).toMatchObject([
      { type: "tool_start", toolUseId: "t1", name: "ask_user", summary: "무엇부터?" },
      { type: "tool_start", toolUseId: "t2", name: "mcp__persona__withdraw_profile_change" },
    ]);
  });

  it("tool_end의 resultText는 결과 글(text 블록을 이은 것) 앞 TOOL_RESULT_MAX_CHARS자다", () => {
    const long = `${"가".repeat(TOOL_RESULT_MAX_CHARS)}끝`;
    const events = mapAll([
      sdkMessage({
        type: "user",
        message: {
          role: "user",
          content: [
            { type: "tool_result", tool_use_id: "t1", content: long },
            {
              type: "tool_result",
              tool_use_id: "t2",
              content: [
                { type: "text", text: "첫째\n둘째" },
                { type: "image", source: {} },
                { type: "text", text: "셋째" },
              ],
            },
          ],
        },
      }),
    ]);
    expect(events[0]).toMatchObject({ type: "tool_end", resultText: "가".repeat(TOOL_RESULT_MAX_CHARS) });
    expect(events[1]).toMatchObject({ type: "tool_end", summary: "첫째", resultText: "첫째\n둘째\n셋째" });
  });

  it("user의 tool_result → tool_end(isError, 내용 첫 줄 80자)", () => {
    const events = mapAll([
      sdkMessage({
        type: "user",
        message: {
          role: "user",
          content: [
            { type: "tool_result", tool_use_id: "t1", is_error: true, content: `${"e".repeat(100)}\nsecond line` },
            { type: "tool_result", tool_use_id: "t2", content: [{ type: "text", text: "done\nmore" }] },
          ],
        },
      }),
    ]);
    expect(events).toEqual([
      {
        type: "tool_end",
        toolUseId: "t1",
        isError: true,
        summary: `${"e".repeat(79)}…`,
        resultText: `${"e".repeat(100)}\nsecond line`,
      },
      { type: "tool_end", toolUseId: "t2", isError: false, summary: "done", resultText: "done\nmore" },
    ]);
  });

  describe("서브에이전트", () => {
    const agentCall = sdkMessage({
      type: "assistant",
      message: {
        content: [
          { type: "tool_use", id: "a1", name: "Agent", input: { description: "파일 읽기", subagent_type: "Explore", prompt: "p" } },
        ],
      },
    });
    const childAssistant = sdkMessage({
      type: "assistant",
      parent_tool_use_id: "a1",
      message: {
        content: [
          { type: "thinking", thinking: "생각" },
          { type: "text", text: "읽어 볼게요" },
          { type: "tool_use", id: "r1", name: "Read", input: { file_path: "/a.ts" } },
        ],
      },
    });
    const childResult = sdkMessage({
      type: "user",
      parent_tool_use_id: "a1",
      message: { role: "user", content: [{ type: "tool_result", tool_use_id: "r1", content: "내용" }] },
    });
    const agentResult = sdkMessage({
      type: "user",
      message: { role: "user", content: [{ type: "tool_result", tool_use_id: "a1", content: "보고" }] },
    });

    it("Agent 도구 호출은 agent_start, 그 결과는 agent_end", () => {
      expect(mapAll([agentCall, agentResult])).toEqual([
        { type: "agent_start", agentId: "a1", description: "파일 읽기", agentType: "Explore" },
        { type: "agent_end", agentId: "a1", isError: false },
      ]);
    });

    it("자식 assistant의 생각·글·도구 사용과 자식 user의 도구 결과에 agentId가 붙는다", () => {
      expect(mapAll([agentCall, childAssistant, childResult]).slice(1)).toEqual([
        { type: "thinking_delta", text: "생각", agentId: "a1" },
        { type: "text_delta", text: "읽어 볼게요", agentId: "a1" },
        { type: "tool_start", toolUseId: "r1", name: "Read", summary: "/a.ts", input: { file_path: "/a.ts" }, agentId: "a1" },
        { type: "tool_end", toolUseId: "r1", isError: false, summary: "내용", resultText: "내용", agentId: "a1" },
      ]);
    });

    it("agentOf: 서브에이전트가 부른 도구의 소속을 알려 준다", () => {
      const mapper = createEventMapper();
      mapper.map(agentCall);
      mapper.map(childAssistant);
      expect(mapper.agentOf("r1")).toBe("a1");
      expect(mapper.agentOf("a1")).toBeUndefined();
    });

    it("도구 결과가 오면 그 도구의 소속을 지운다", () => {
      const mapper = createEventMapper();
      mapper.map(agentCall);
      mapper.map(childAssistant);
      mapper.map(childResult);
      expect(mapper.agentOf("r1")).toBeUndefined();
    });

    it("서브에이전트가 부른 Agent의 agent_start에는 부모 agentId가 붙고, 끝나면 소속을 지운다", () => {
      const nestedCall = sdkMessage({
        type: "assistant",
        parent_tool_use_id: "a1",
        message: { content: [{ type: "tool_use", id: "a2", name: "Agent", input: { description: "더", subagent_type: "x" } }] },
      });
      const nestedResult = sdkMessage({
        type: "user",
        parent_tool_use_id: "a1",
        message: { role: "user", content: [{ type: "tool_result", tool_use_id: "a2", content: "끝" }] },
      });
      const mapper = createEventMapper();
      mapper.map(agentCall);
      expect(mapper.map(nestedCall)).toEqual([
        { type: "agent_start", agentId: "a2", description: "더", agentType: "x", parentAgentId: "a1" },
      ]);
      expect(mapper.agentOf("a2")).toBe("a1");
      expect(mapper.map(nestedResult)).toEqual([{ type: "agent_end", agentId: "a2", isError: false }]);
      expect(mapper.agentOf("a2")).toBeUndefined();
    });

    it("실패한 Agent 결과는 agent_end isError", () => {
      const failed = sdkMessage({
        type: "user",
        message: { role: "user", content: [{ type: "tool_result", tool_use_id: "a1", is_error: true, content: "x" }] },
      });
      expect(mapAll([agentCall, failed]).at(-1)).toEqual({ type: "agent_end", agentId: "a1", isError: true });
    });
  });

  describe("turn_end", () => {
    it("비용 없이 usage·model만 낸다. 모델은 init에서 읽는다", () => {
      const usage = { input_tokens: 5, cache_read_input_tokens: 6, cache_creation_input_tokens: 7, output_tokens: 8 };
      expect(mapAll([initMessage("opus"), resultMessage({ usage })])).toEqual([
        { type: "turn_end", usage: { input: 5, cacheRead: 6, cacheWrite: 7, output: 8 }, model: "opus", isError: false },
      ]);
    });

    it("init을 받기 전이면 모델은 빈 문자열", () => {
      expect(mapAll([resultMessage()])).toEqual([{ type: "turn_end", usage: ZERO_USAGE, model: "", isError: false }]);
    });

    it("success인데 is_error면 errorMessage = result", () => {
      const events = mapAll([resultMessage({ is_error: true, result: "API Error: credit balance is too low" })]);
      expect(events[0]).toMatchObject({ type: "turn_end", isError: true, errorMessage: "API Error: credit balance is too low" });
    });

    it("subtype이 오류면 errors를 줄바꿈으로 합치고, 없으면 subtype", () => {
      const events = mapAll([
        resultMessage({ subtype: "error_during_execution", is_error: true, errors: ["a", "b"] }),
        resultMessage({ subtype: "error_max_turns", is_error: true, errors: [] }),
      ]);
      expect(events[0]).toMatchObject({ isError: true, errorMessage: "a\nb" });
      expect(events[1]).toMatchObject({ isError: true, errorMessage: "error_max_turns" });
    });
  });
});

function modelUsage(input: number, output: number, extra: Record<string, number | string> = {}) {
  return {
    inputTokens: input,
    outputTokens: output,
    cacheReadInputTokens: 0,
    cacheCreationInputTokens: 0,
    webSearchRequests: 0,
    costUSD: 0,
    contextWindow: 200000,
    maxOutputTokens: 32000,
    ...extra,
  };
}

describe("turn_end의 모델별 사용량 (result.modelUsage, query 안 누적)", () => {
  it("새 연결의 첫 턴은 modelUsage 전체가 이번 턴 몫이다. 서브에이전트 모델도 들어간다", () => {
    const mapper = createEventMapper();
    const events = mapper.map(
      resultMessage({
        modelUsage: {
          "claude-opus-5-5": modelUsage(100, 10, { webSearchRequests: 2 }),
          "claude-haiku-5-5": modelUsage(50, 5, { cacheReadInputTokens: 7, cacheCreationInputTokens: 3 }),
        },
      }),
    );
    expect(events[0]).toMatchObject({
      type: "turn_end",
      usageByModel: {
        "claude-opus-5-5": { input: 100, output: 10, cacheRead: 0, cacheWrite: 0, webSearchRequests: 2 },
        "claude-haiku-5-5": { input: 50, output: 5, cacheRead: 7, cacheWrite: 3, webSearchRequests: 0 },
      },
    });
    expect(mapper.modelUsageTotals()).toEqual({
      "claude-opus-5-5": { input: 100, output: 10, cacheRead: 0, cacheWrite: 0, webSearchRequests: 2 },
      "claude-haiku-5-5": { input: 50, output: 5, cacheRead: 7, cacheWrite: 3, webSearchRequests: 0 },
    });
  });

  it("두 번째 턴은 직전 누적값과의 차이만 내고, 늘지 않은 모델은 뺀다", () => {
    const mapper = createEventMapper();
    mapper.map(resultMessage({ modelUsage: { opus: modelUsage(100, 10), haiku: modelUsage(50, 5) } }));
    const events = mapper.map(resultMessage({ modelUsage: { opus: modelUsage(130, 14), haiku: modelUsage(50, 5) } }));
    expect(events[0]).toMatchObject({
      type: "turn_end",
      usageByModel: { opus: { input: 30, output: 4, cacheRead: 0, cacheWrite: 0, webSearchRequests: 0 } },
    });
  });

  it("canonicalModel이 있으면 그 이름으로 모으고 같은 이름은 더한다", () => {
    const events = mapAll([
      resultMessage({
        modelUsage: {
          "opus-alias": modelUsage(1, 1, { canonicalModel: "claude-opus-5-5" }),
          "claude-opus-5-5": modelUsage(2, 2),
        },
      }),
    ]);
    expect(events[0]).toMatchObject({
      usageByModel: { "claude-opus-5-5": { input: 3, output: 3, cacheRead: 0, cacheWrite: 0, webSearchRequests: 0 } },
    });
  });

  it("기준이 없으면(이어가기의 첫 result는 저장된 누적값이 실려 옴) usageByModel 없이 usage로 대체하고, 그다음 턴부터 차이를 낸다", () => {
    const mapper = createEventMapper({ modelUsageBaseline: undefined });
    const usage = { input_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 1 };
    const first = mapper.map(resultMessage({ usage, modelUsage: { opus: modelUsage(1000, 100) } }));
    expect(first[0]).toMatchObject({ type: "turn_end", usage: { input: 5, output: 1 } });
    expect(first[0]).not.toHaveProperty("usageByModel");
    const second = mapper.map(resultMessage({ usage, modelUsage: { opus: modelUsage(1010, 102) } }));
    expect(second[0]).toMatchObject({ usageByModel: { opus: { input: 10, output: 2 } } });
  });

  it("넘겨받은 기준이 있으면 첫 result부터 차이를 낸다", () => {
    const baseline = { opus: { input: 1000, output: 100, cacheRead: 0, cacheWrite: 0, webSearchRequests: 0 } };
    const mapper = createEventMapper({ modelUsageBaseline: baseline });
    const events = mapper.map(resultMessage({ modelUsage: { opus: modelUsage(1004, 101) } }));
    expect(events[0]).toMatchObject({ usageByModel: { opus: { input: 4, output: 1 } } });
  });

  it("누적값이 기준보다 줄면(오류 result의 0 등) usage로 대체하고 기준은 그대로 둔다", () => {
    const mapper = createEventMapper();
    mapper.map(resultMessage({ modelUsage: { opus: modelUsage(100, 10) } }));
    const zeroed = mapper.map(resultMessage({ modelUsage: {} }));
    expect(zeroed[0]).not.toHaveProperty("usageByModel");
    const next = mapper.map(resultMessage({ modelUsage: { opus: modelUsage(120, 12) } }));
    expect(next[0]).toMatchObject({ usageByModel: { opus: { input: 20, output: 2 } } });
  });

  it("modelUsage가 없으면 usageByModel을 내지 않는다", () => {
    expect(mapAll([resultMessage()])[0]).not.toHaveProperty("usageByModel");
  });
});

describe("compact 이벤트", () => {
  const status = (extra: Record<string, unknown>) => sdkMessage({ type: "system", subtype: "status", ...extra });

  it("status compacting → compact_start", () => {
    expect(mapAll([status({ status: "compacting" })])).toEqual([{ type: "compact_start" }]);
  });

  it("compact_boundary → compact_done(trigger, 전·후 토큰)", () => {
    const boundary = sdkMessage({
      type: "system",
      subtype: "compact_boundary",
      compact_metadata: { trigger: "manual", pre_tokens: 152_300, post_tokens: 18_100 },
    });
    expect(mapAll([boundary])).toEqual([
      { type: "compact_done", trigger: "manual", preTokens: 152_300, postTokens: 18_100 },
    ]);
  });

  it("post_tokens가 없으면 compact_done에 postTokens를 넣지 않는다", () => {
    const boundary = sdkMessage({
      type: "system",
      subtype: "compact_boundary",
      compact_metadata: { trigger: "auto", pre_tokens: 190_000 },
    });
    expect(mapAll([boundary])).toEqual([{ type: "compact_done", trigger: "auto", preTokens: 190_000 }]);
  });

  it("compact_result failed → compact_failed(오류 문구)", () => {
    expect(mapAll([status({ status: null, compact_result: "failed", compact_error: "too few messages" })])).toEqual([
      { type: "compact_failed", message: "too few messages" },
    ]);
  });

  it("오류 문구 없이 실패하면 기본 문구", () => {
    expect(mapAll([status({ status: null, compact_result: "failed" })])).toEqual([
      { type: "compact_failed", message: "알 수 없는 오류" },
    ]);
  });

  it("성공 결과나 그 밖의 status는 이벤트를 내지 않는다(완료는 compact_boundary로 알린다)", () => {
    expect(mapAll([status({ status: null, compact_result: "success" }), status({ status: "requesting" })])).toEqual([]);
  });
});
