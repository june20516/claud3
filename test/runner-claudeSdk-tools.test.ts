import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it, vi } from "vitest";
import type { HarnessTool } from "../src/harness/tools.js";
import {
  HARNESS_SERVER_NAME,
  createHarnessMcpServer,
  displayToolName,
  sdkToolName,
} from "../src/runner/claudeSdk/tools.js";

const ECHO_SCHEMA = {
  type: "object",
  properties: { word: { type: "string", description: "되돌려 줄 낱말" } },
  required: ["word"],
  additionalProperties: false,
};

function echoTool(handler?: HarnessTool["handler"]): HarnessTool {
  return {
    name: "echo",
    description: "받은 낱말을 돌려준다",
    inputSchema: ECHO_SCHEMA,
    handler: handler ?? (async (input) => ({ text: `받음: ${JSON.stringify(input)}` })),
  };
}

async function connect(tools: HarnessTool[]): Promise<Client> {
  const config = createHarnessMcpServer(tools);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await config.instance.connect(serverTransport);
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(clientTransport);
  return client;
}

describe("도구 이름", () => {
  it("sdkToolName은 mcp__harness__ 접두어를 붙인다", () => {
    expect(sdkToolName("ask_user")).toBe("mcp__harness__ask_user");
  });

  it("displayToolName은 하네스 도구만 접두어를 뗀다", () => {
    expect(displayToolName("mcp__harness__ask_user")).toBe("ask_user");
    expect(displayToolName("mcp__persona__withdraw_profile_change")).toBe("mcp__persona__withdraw_profile_change");
    expect(displayToolName("Bash")).toBe("Bash");
  });
});

describe("createHarnessMcpServer", () => {
  it("이름이 harness인 SDK 서버 설정을 만들고, 부를 때마다 새 인스턴스를 만든다", () => {
    const first = createHarnessMcpServer([echoTool()]);
    const second = createHarnessMcpServer([echoTool()]);
    expect(first).toMatchObject({ type: "sdk", name: HARNESS_SERVER_NAME });
    expect(first.instance).not.toBe(second.instance);
  });

  it("도구 목록에 이름·설명·JSON Schema를 그대로 낸다", async () => {
    const client = await connect([echoTool()]);
    const { tools } = await client.listTools();
    expect(tools).toEqual([{ name: "echo", description: "받은 낱말을 돌려준다", inputSchema: ECHO_SCHEMA }]);
  });

  it("호출하면 처리기에 입력과 signal을 넘기고 글을 돌려준다", async () => {
    const handler = vi.fn<HarnessTool["handler"]>(async () => ({ text: "좋아요" }));
    const client = await connect([echoTool(handler)]);

    const result = await client.callTool({ name: "echo", arguments: { word: "안녕" } });

    expect(handler).toHaveBeenCalledWith({ word: "안녕" }, expect.any(AbortSignal));
    expect(result).toEqual({ content: [{ type: "text", text: "좋아요" }] });
  });

  it("처리기가 isError를 내면 isError 결과로 돌려준다", async () => {
    const client = await connect([echoTool(async () => ({ text: "형식이 틀렸어요", isError: true }))]);
    const result = await client.callTool({ name: "echo", arguments: {} });
    expect(result).toEqual({ content: [{ type: "text", text: "형식이 틀렸어요" }], isError: true });
  });

  it("처리기가 던지면 isError와 사유를 돌려준다", async () => {
    const client = await connect([
      echoTool(async () => {
        throw new Error("터짐");
      }),
    ]);
    const result = await client.callTool({ name: "echo", arguments: {} });
    expect(result).toEqual({ content: [{ type: "text", text: "도구 처리 중 오류가 났습니다: 터짐" }], isError: true });
  });

  it("모르는 도구는 isError로 알린다", async () => {
    const client = await connect([echoTool()]);
    const result = await client.callTool({ name: "nope", arguments: {} });
    expect(result).toEqual({ content: [{ type: "text", text: "모르는 도구입니다: nope" }], isError: true });
  });
});
