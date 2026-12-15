import { describe, expect, it } from "vitest";
import { buildBaseOptions } from "../src/config.js";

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
