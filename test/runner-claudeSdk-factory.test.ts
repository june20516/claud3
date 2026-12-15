import { describe, expect, it } from "vitest";
import {
  buildBaseOptions,
  buildResearchOptions,
  createChatSdkRunner,
  createResearchSdkRunner,
} from "../src/runner/claudeSdk/factory.js";

describe("buildBaseOptions", () => {
  it("settingSources와 includePartialMessages를 설정", () => {
    const options = buildBaseOptions({ apiKey: "sk-test" });
    expect(options).toMatchObject({
      settingSources: ["user", "project", "local"],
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
    expect("settingSources" in options).toBe(false);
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
