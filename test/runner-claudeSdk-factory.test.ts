import type { Options } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, it } from "vitest";
import type { RunnerOpenParams } from "../src/harness/runner.js";
import {
  buildBaseOptions,
  buildResearchOptions,
  createChatSdkRunner,
  createResearchSdkRunner,
} from "../src/runner/claudeSdk/factory.js";
import type { QueryFn } from "../src/runner/claudeSdk/runner.js";

describe("buildBaseOptions", () => {
  it("Claude Code 설정을 읽지 않고(settingSources 빈 목록) includePartialMessages를 설정", () => {
    const options = buildBaseOptions({ apiKey: "sk-test" });
    expect(options).toMatchObject({
      settingSources: [],
      includePartialMessages: true,
    });
  });

  it("env.ANTHROPIC_API_KEY에 키를 넣고 process.env의 다른 값은 유지", () => {
    process.env.CLAUD3_TEST_MARKER = "kept";
    const options = buildBaseOptions({ apiKey: "sk-test" });
    expect(options.env?.ANTHROPIC_API_KEY).toBe("sk-test");
    expect(options.env?.CLAUD3_TEST_MARKER).toBe("kept");
    delete process.env.CLAUD3_TEST_MARKER;
  });

  it("process.env 자체에는 키를 넣지 않는다", () => {
    const before = process.env.ANTHROPIC_API_KEY;
    buildBaseOptions({ apiKey: "sk-test" });
    expect(process.env.ANTHROPIC_API_KEY).toBe(before);
  });

  it("시스템 프롬프트·훅·허용 도구·MCP·모델·권한 모드·cwd는 넣지 않는다(실행기가 하네스 구성으로 정한다)", () => {
    const options = buildBaseOptions({ apiKey: "sk-test" });
    for (const key of ["systemPrompt", "hooks", "allowedTools", "mcpServers", "model", "permissionMode", "cwd"]) {
      expect(key in options).toBe(false);
    }
  });
});

describe("buildResearchOptions", () => {
  it("설정 파일을 읽지 않고 세션을 저장하지 않으며, 키는 env로만 넘긴다", () => {
    const options = buildResearchOptions({ apiKey: "sk-test" });
    expect(options.persistSession).toBe(false);
    expect(options.env?.ANTHROPIC_API_KEY).toBe("sk-test");
    expect(options.settingSources).toEqual([]);
  });
});

describe("실행기 팩토리", () => {
  it("본 대화·조사 실행기는 Claude SDK 실행기다(queryFn은 주입할 수 있다)", () => {
    const queryFn = () => {
      throw new Error("호출되지 않음");
    };
    expect(createChatSdkRunner({ apiKey: "sk-test", queryFn }).id).toBe("claude-sdk");
    expect(createResearchSdkRunner({ apiKey: "sk-test", queryFn }).id).toBe("claude-sdk");
  });
});

describe("claudeExecutablePath", () => {
  /** 실행기를 열어 queryFn에 실제로 넘어간 옵션을 잡는다. 잡은 뒤에는 던져 연결을 끝낸다. */
  function capturedOptions(create: typeof createChatSdkRunner, claudeExecutablePath?: string): Options {
    let captured: Options | undefined;
    const queryFn: QueryFn = ({ options }) => {
      captured = options;
      throw new Error("옵션만 잡는다");
    };
    const runner = create({
      apiKey: "sk-test",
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
    try {
      runner.open(params);
    } catch {
      // 연결 중 던진 것은 무시한다(옵션만 본다)
    }
    if (captured === undefined) throw new Error("queryFn이 불리지 않았습니다");
    return captured;
  }

  it("본 대화: 있으면 pathToClaudeCodeExecutable로 넘기고, 없으면 키가 없다", () => {
    expect(capturedOptions(createChatSdkRunner, "/x/claude").pathToClaudeCodeExecutable).toBe("/x/claude");
    expect("pathToClaudeCodeExecutable" in capturedOptions(createChatSdkRunner)).toBe(false);
  });

  it("조사: 있으면 pathToClaudeCodeExecutable로 넘기고, 없으면 키가 없다", () => {
    expect(capturedOptions(createResearchSdkRunner, "/x/claude").pathToClaudeCodeExecutable).toBe("/x/claude");
    expect("pathToClaudeCodeExecutable" in capturedOptions(createResearchSdkRunner)).toBe(false);
  });
});
