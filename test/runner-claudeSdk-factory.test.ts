import type { Options } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, it, vi } from "vitest";
import type { RunnerOpenParams } from "../src/harness/runner.js";
import {
  buildBaseOptions,
  buildResearchOptions,
  createChatSdkRunner,
  createResearchSdkRunner,
  envWithKey,
} from "../src/runner/claudeSdk/factory.js";
import type { QueryFn } from "../src/runner/claudeSdk/runner.js";

describe("buildBaseOptions", () => {
  it("Claude Code 설정을 읽지 않고(settingSources 빈 목록) includePartialMessages를 설정", () => {
    const options = buildBaseOptions({});
    expect(options).toMatchObject({
      settingSources: [],
      includePartialMessages: true,
    });
  });

  it("시스템 프롬프트·훅·허용 도구·MCP·모델·권한 모드·cwd·env는 넣지 않는다(실행기가 연결마다 정한다)", () => {
    const options = buildBaseOptions({});
    for (const key of ["systemPrompt", "hooks", "allowedTools", "mcpServers", "model", "permissionMode", "cwd", "env"]) {
      expect(key in options).toBe(false);
    }
  });
});

describe("envWithKey", () => {
  it("ANTHROPIC_API_KEY에 키를 넣고 process.env의 다른 값은 유지하며 process.env 자체는 바꾸지 않는다", () => {
    process.env.CLAUD3_TEST_MARKER = "kept";
    const before = process.env.ANTHROPIC_API_KEY;
    const env = envWithKey("sk-test");
    expect(env.ANTHROPIC_API_KEY).toBe("sk-test");
    expect(env.CLAUD3_TEST_MARKER).toBe("kept");
    expect(process.env.ANTHROPIC_API_KEY).toBe(before);
    delete process.env.CLAUD3_TEST_MARKER;
  });
});

describe("buildResearchOptions", () => {
  it("설정 파일을 읽지 않고 세션을 저장하지 않는다(키는 연결마다 env로)", () => {
    const options = buildResearchOptions({});
    expect(options.persistSession).toBe(false);
    expect("env" in options).toBe(false);
    expect(options.settingSources).toEqual([]);
  });
});

describe("실행기 팩토리", () => {
  it("본 대화·조사 실행기는 Claude SDK 실행기다(queryFn은 주입할 수 있다)", () => {
    const queryFn = () => {
      throw new Error("호출되지 않음");
    };
    expect(createChatSdkRunner({ apiKey: async () => "sk-test", queryFn }).id).toBe("claude-sdk");
    expect(createResearchSdkRunner({ apiKey: async () => "sk-test", queryFn }).id).toBe("claude-sdk");
  });
});

describe("claudeExecutablePath", () => {
  /** 실행기를 열어 queryFn에 실제로 넘어간 옵션을 잡는다. 잡은 뒤에는 던져 연결을 끝낸다. */
  async function capturedOptions(
    create: typeof createChatSdkRunner,
    claudeExecutablePath?: string,
    apiKey: () => Promise<string> = async () => "sk-test",
  ): Promise<Options> {
    let captured: Options | undefined;
    const queryFn: QueryFn = ({ options }) => {
      captured = options;
      throw new Error("옵션만 잡는다");
    };
    const runner = create({
      apiKey,
      queryFn,
      ...(claudeExecutablePath === undefined ? {} : { claudeExecutablePath }),
    });
    const params: RunnerOpenParams = {
      sessionId: "h-1",
      cwd: "/work",
      config: { systemAppend: "", tools: [], mcpServers: {}, disabledBuiltinTools: [] },
      permissionMode: () => "default",
      callbacks: { canUseTool: async () => ({ behavior: "allow" }), hook: async () => ({}) },
    };
    const session = runner.open(params);
    // 연결 실패로 끝나는 이벤트를 비운다(옵션만 본다)
    void (async () => {
      for await (const _event of session.events);
    })();
    await vi.waitFor(() => expect(captured).toBeDefined());
    if (captured === undefined) throw new Error("queryFn이 불리지 않았습니다");
    return captured;
  }

  it("연결할 때 키 함수를 불러 env.ANTHROPIC_API_KEY로 넘긴다", async () => {
    expect((await capturedOptions(createChatSdkRunner, undefined, async () => "sk-chat")).env?.ANTHROPIC_API_KEY).toBe("sk-chat");
    expect((await capturedOptions(createResearchSdkRunner, undefined, async () => "sk-res")).env?.ANTHROPIC_API_KEY).toBe("sk-res");
  });

  it("본 대화: 있으면 pathToClaudeCodeExecutable로 넘기고, 없으면 키가 없다", async () => {
    expect((await capturedOptions(createChatSdkRunner, "/x/claude")).pathToClaudeCodeExecutable).toBe("/x/claude");
    expect("pathToClaudeCodeExecutable" in (await capturedOptions(createChatSdkRunner))).toBe(false);
  });

  it("조사: 있으면 pathToClaudeCodeExecutable로 넘기고, 없으면 키가 없다", async () => {
    expect((await capturedOptions(createResearchSdkRunner, "/x/claude")).pathToClaudeCodeExecutable).toBe("/x/claude");
    expect("pathToClaudeCodeExecutable" in (await capturedOptions(createResearchSdkRunner))).toBe(false);
  });
});
