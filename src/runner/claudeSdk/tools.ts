/** 하네스 도구를 SDK in-process MCP 서버 `harness`로 포장한다. */
import { createSdkMcpServer } from "@anthropic-ai/claude-agent-sdk";
import type { McpSdkServerConfigWithInstance } from "@anthropic-ai/claude-agent-sdk";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import type { HarnessTool, HarnessToolResult } from "../../harness/tools.js";

export const HARNESS_SERVER_NAME = "harness";
const HARNESS_TOOL_PREFIX = `mcp__${HARNESS_SERVER_NAME}__`;

/** 하네스 도구 이름 → SDK가 모델에게 보이는 이름 */
export function sdkToolName(name: string): string {
  return `${HARNESS_TOOL_PREFIX}${name}`;
}

/** SDK 도구 이름 → 하네스에 내는 이름. 하네스 도구만 접두어를 떼고 다른 도구 이름은 그대로 둔다. */
export function displayToolName(sdkName: string): string {
  return sdkName.startsWith(HARNESS_TOOL_PREFIX) ? sdkName.slice(HARNESS_TOOL_PREFIX.length) : sdkName;
}

function toCallToolResult(result: HarnessToolResult): CallToolResult {
  return {
    content: [{ type: "text", text: result.text }],
    ...(result.isError === true ? { isError: true } : {}),
  };
}

async function runTool(tool: HarnessTool, input: unknown, signal: AbortSignal): Promise<HarnessToolResult> {
  try {
    return await tool.handler(input, signal);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { text: `도구 처리 중 오류가 났습니다: ${reason}`, isError: true };
  }
}

/**
 * 하네스 도구를 담은 SDK MCP 서버를 만든다.
 * SDK는 연결마다 서버 인스턴스를 transport에 묶으므로 연결(시작·재연결·resume)마다 새로 불러야 한다.
 *
 * SDK의 `tool()`은 zod shape만 받지만 하네스 도구는 JSON Schema를 갖는다. 그래서 도구 없이 만든
 * 서버(`tools: []`면 tools capability만 켜진다)의 저수준 MCP `Server`에 목록·호출 처리기를 직접 등록해
 * JSON Schema를 변환 없이 그대로 모델에게 보인다.
 */
export function createHarnessMcpServer(tools: readonly HarnessTool[]): McpSdkServerConfigWithInstance {
  const config = createSdkMcpServer({ name: HARNESS_SERVER_NAME, tools: [] });
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  const server = config.instance.server;

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: tools.map(
      (tool): Tool => ({
        name: tool.name,
        description: tool.description,
        inputSchema: { ...tool.inputSchema, type: "object" },
      }),
    ),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    const tool = byName.get(request.params.name);
    if (tool === undefined) {
      return toCallToolResult({ text: `모르는 도구입니다: ${request.params.name}`, isError: true });
    }
    return toCallToolResult(await runTool(tool, request.params.arguments ?? {}, extra.signal));
  });

  return config;
}
