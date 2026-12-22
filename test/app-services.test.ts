import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAppServices, type AppServices, type AppServicesOptions } from "../src/app/services.js";
import { createAnthropicModelClient } from "../src/harness/model/anthropic.js";
import type { ModelClient } from "../src/harness/model/client.js";
import { DEFAULT_PRICE_TABLE, type ModelPrice } from "../src/harness/pricing.js";
import type { Runner } from "../src/harness/runner.js";
import { createChatSdkRunner, createResearchSdkRunner } from "../src/runner/claudeSdk/factory.js";
import { onUsageCall, type UsageCall } from "../src/usageLog.js";
import type { UserConfig } from "../src/userConfig.js";

// 공용 기능이 기본 모델 클라이언트·실행기에 무엇을 넘기는지만 본다(실제 API·SDK는 부르지 않음)
vi.mock("../src/harness/model/anthropic.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/harness/model/anthropic.js")>();
  return {
    ...original,
    createAnthropicModelClient: vi.fn((): ModelClient => ({ structured: async () => ({ value: {}, usage: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 }, costUsd: 0 }) })),
  };
});
vi.mock("../src/runner/claudeSdk/factory.js", () => {
  const runner = (): Runner => ({ id: "fake", limits: [], open: () => { throw new Error("열지 않음"); } });
  return { createChatSdkRunner: vi.fn(runner), createResearchSdkRunner: vi.fn(runner) };
});

const tempDirs: string[] = [];
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

const opened: AppServices[] = [];
function makeServices(overrides: Partial<AppServicesOptions> = {}): { services: AppServices; warnings: string[] } {
  const warnings: string[] = [];
  const services = createAppServices({
    apiKey: async () => "sk-test",
    userConfig: {},
    onWarning: (message) => warnings.push(message),
    homeDir: tempDir("svc-home-"),
    configDir: tempDir("svc-config-"),
    ...overrides,
  });
  opened.push(services);
  return { services, warnings };
}

/** 다시 읽을 때마다 바뀐 설정을 돌려주는 읽기 */
function configSequence(...configs: UserConfig[]): { read: () => Promise<{ config: UserConfig; warnings: string[] }>; count: () => number } {
  let calls = 0;
  return {
    read: async () => {
      const config = configs[Math.min(calls, configs.length - 1)] ?? {};
      calls += 1;
      return { config, warnings: [] };
    },
    count: () => calls,
  };
}

const PRICE: ModelPrice = { input: 7, output: 9, cacheRead: 0.5, cacheWrite: 1 };

beforeEach(() => {
  vi.mocked(createAnthropicModelClient).mockClear();
  vi.mocked(createChatSdkRunner).mockClear();
  vi.mocked(createResearchSdkRunner).mockClear();
});

afterEach(async () => {
  await Promise.all(opened.splice(0).map((services) => services.migration.done));
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("keys", () => {
  it("api()는 키체인을 한 번만 읽고, invalidate('api') 뒤에는 다시 읽는다", async () => {
    let key = "k1";
    const read = vi.fn(async () => key);
    const { services } = makeServices({ apiKey: read });
    expect(await services.keys.api()).toBe("k1");
    expect(await services.keys.api()).toBe("k1");
    expect(read).toHaveBeenCalledTimes(1);
    key = "k2";
    services.keys.invalidate("admin");
    expect(await services.keys.api()).toBe("k1");
    services.keys.invalidate("api");
    expect(await services.keys.api()).toBe("k2");
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("읽기가 실패하면 기억하지 않고 다음 호출에서 다시 읽는다", async () => {
    let fail = true;
    const read = vi.fn(async () => {
      if (fail) throw new Error("키 없음");
      return "k";
    });
    const { services } = makeServices({ apiKey: read });
    await expect(services.keys.api()).rejects.toThrow("키 없음");
    fail = false;
    expect(await services.keys.api()).toBe("k");
  });

  it("기본 모델 클라이언트와 실행기는 keys.api로 키를 읽는다", async () => {
    let key = "k1";
    const { services } = makeServices({ apiKey: async () => key });
    services.chatRunner();
    services.researchRunner();
    const modelDeps = vi.mocked(createAnthropicModelClient).mock.calls[0]?.[0];
    const chatParams = vi.mocked(createChatSdkRunner).mock.calls[0]?.[0];
    const researchParams = vi.mocked(createResearchSdkRunner).mock.calls[0]?.[0];
    expect(await modelDeps?.apiKey()).toBe("k1");
    key = "k2";
    services.keys.invalidate("api");
    expect(await chatParams?.apiKey()).toBe("k2");
    expect(await researchParams?.apiKey()).toBe("k2");
  });
});

describe("앱 설정 다시 읽기", () => {
  it("userConfig()는 reloadUserConfig 뒤 새 값이고, 읽기 경고는 onWarning으로 낸다", async () => {
    const { services, warnings } = makeServices({
      userConfig: { showThinking: true },
      readUserConfig: async () => ({ config: { showThinking: false }, warnings: ["잘못된 값"] }),
    });
    expect(services.userConfig()).toEqual({ showThinking: true });
    await services.reloadUserConfig();
    expect(services.userConfig()).toEqual({ showThinking: false });
    expect(warnings).toEqual(["잘못된 값"]);
  });

  it("같은 읽기 경고는 다시 읽어도 한 번만 낸다", async () => {
    const { services, warnings } = makeServices({
      readUserConfig: async () => ({ config: {}, warnings: ["잘못된 값"] }),
    });
    await services.reloadUserConfig();
    await services.reloadUserConfig();
    expect(warnings).toEqual(["잘못된 값"]);
  });

  it("파일이 깨졌으면 들고 있던 설정을 그대로 둔다", async () => {
    const { services, warnings } = makeServices({
      userConfig: { showThinking: false, guiTheme: "dark" },
      readUserConfig: async () => ({ config: {}, warnings: ["깨짐"], broken: true }),
    });
    await services.reloadUserConfig();
    expect(services.userConfig()).toEqual({ showThinking: false, guiTheme: "dark" });
    expect(warnings).toEqual(["깨짐"]);
  });

  it("priceTable은 기본 가격표에서 시작해 reloadUserConfig 뒤 새 단가를 쓴다", async () => {
    const config = configSequence({ prices: { "claude-opus-5-5": PRICE } });
    const { services } = makeServices({ readUserConfig: config.read });
    expect(services.priceTable()).toEqual(DEFAULT_PRICE_TABLE);
    await services.reloadUserConfig();
    expect(services.priceTable()["claude-opus-5-5"]).toEqual(PRICE);
    expect(services.priceTable()["claude-haiku-5-5"]).toEqual(DEFAULT_PRICE_TABLE["claude-haiku-5-5"]);
  });

  it("resolveConfig는 부를 때마다 그때의 rulebookNames를 쓴다(먼저 받아 둔 함수도)", async () => {
    const cwd = tempDir("svc-cwd-");
    writeFileSync(join(cwd, "RULES.md"), "다시 읽은 규칙");
    const config = configSequence({ rulebookNames: ["RULES.md"] });
    const { services } = makeServices({ readUserConfig: config.read });
    const resolve = services.resolveConfig(cwd);
    expect((await resolve(() => undefined)).rulebook.text).not.toContain("다시 읽은 규칙");
    await services.reloadUserConfig();
    expect((await resolve(() => undefined)).rulebook.text).toContain("다시 읽은 규칙");
  });

  it("기본 모델 클라이언트와 기록 래퍼는 그때의 가격표를 쓴다", async () => {
    const inner: ModelClient = {
      structured: async () => ({ value: {}, usage: { input: 1_000_000, cacheRead: 0, cacheWrite: 0, output: 0 }, costUsd: 0 }),
    };
    const config = configSequence({ prices: { "custom-x": PRICE } });
    const { services } = makeServices({ readUserConfig: config.read, modelClient: inner });
    await services.reloadUserConfig();
    const calls: UsageCall[] = [];
    const off = onUsageCall((call) => calls.push(call));
    try {
      await services.modelClientFor(() => "s1").structured({
        model: "custom-x",
        prompt: "p",
        schema: {},
        maxTokens: 10,
        purpose: "toneJudge",
      });
      await vi.waitFor(() => expect(calls).toHaveLength(1));
    } finally {
      off();
    }
    expect(calls[0]?.usd).toBe(7);

    // 주입이 없을 때 만드는 Anthropic 클라이언트에도 같은 가격표를 넘긴다
    const { services: real } = makeServices({ readUserConfig: config.read });
    await real.reloadUserConfig();
    const modelDeps = vi.mocked(createAnthropicModelClient).mock.calls.at(-1)?.[0];
    expect(modelDeps?.priceTable?.()["custom-x"]).toEqual(PRICE);
  });
});
