import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openConversation } from "../src/app/conversation.js";
import { createAppServices, type AppServices } from "../src/app/services.js";
import type { PermissionPrompter, UserQuestionPrompter } from "../src/harness/prompts.js";
import type { Runner, RunnerOpenParams } from "../src/harness/runner.js";
import type { RunnerEvent } from "../src/harness/events.js";
import { openPersona } from "../src/persona/bootstrap.js";
import { onUsageCall, type UsageCall } from "../src/usageLog.js";
import { fakeModelClient } from "./fakeModelClient.js";

/** openConversation은 세션을 시작하지 않으므로 실행기를 열지 않는다. 열면 시험이 실패한다. */
function fakeRunner(): Runner {
  return {
    id: "fake",
    limits: [],
    open: () => {
      throw new Error("열리지 않아야 합니다");
    },
  };
}

const prompter: PermissionPrompter = async () => "deny";
const asker: UserQuestionPrompter = async () => undefined;

const tempDirs: string[] = [];
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

const openedServices: AppServices[] = [];
function makeServices(options: { persona?: string; chatRunner?: () => Runner } = {}): {
  services: AppServices;
  configDir: string;
  warnings: string[];
  model: ReturnType<typeof fakeModelClient>;
} {
  const configDir = tempDir("app-config-");
  const homeDir = tempDir("app-home-");
  const warnings: string[] = [];
  if (options.persona !== undefined) {
    mkdirSync(join(configDir, "personas"), { recursive: true });
    copyFileSync(
      new URL(`./fixtures/persona-${options.persona}.json`, import.meta.url),
      join(configDir, "personas", `${options.persona}.json`),
    );
  }
  // 인격의 백그라운드 판단이 실제 API를 부르지 않게 가짜 클라이언트를 넣는다
  const model = fakeModelClient({ failure: "시험에서는 부르지 않음" });
  const services = createAppServices({
    apiKey: "sk-test",
    userConfig: {},
    onWarning: (message) => warnings.push(message),
    homeDir,
    configDir,
    runners: { chat: options.chatRunner ?? fakeRunner, research: fakeRunner },
    modelClient: model.client,
  });
  openedServices.push(services);
  return { services, configDir, warnings, model };
}

afterEach(async () => {
  // 옮기기가 임시 폴더를 다 쓴 뒤 지운다
  await Promise.all(openedServices.splice(0).map((services) => services.migration.done));
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("openConversation", () => {
  it("인격 없이 열면 세션·명령 맥락이 같은 세션과 cwd를 쓰고 대기 제안이 없다", async () => {
    const { services } = makeServices();
    const cwd = tempDir("app-cwd-");
    const result = await openConversation(services, { cwd, prompter, asker, initialMode: "default", interactive: false });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const { conversation } = result;
    expect(conversation.commandContext.session).toBe(conversation.session);
    expect(conversation.commandContext.importFlow?.cwd).toBe(cwd);
    expect(conversation.pendingProposal).toBe(false);
    expect(conversation.persona).toBeUndefined();
    expect(conversation.session.currentPermissionMode).toBe("default");
    await conversation.close();
  });

  it("모델을 주면 세션이 그 모델을 요청한다", async () => {
    const { services } = makeServices();
    const cwd = tempDir("app-cwd-");
    const result = await openConversation(services, {
      cwd,
      prompter,
      asker,
      model: "claude-sonnet-5-5",
      initialMode: "plan",
      interactive: false,
    });
    if (!result.ok) throw new Error(result.message);
    expect(result.conversation.session.requestedModel).toBe("claude-sonnet-5-5");
    expect(result.conversation.session.currentPermissionMode).toBe("plan");
    await result.conversation.close();
  });

  it("thinkingSummary를 주면 세션이 실행기 구성에 넘기고, 주지 않으면 넘기지 않는다", async () => {
    const configs: RunnerOpenParams["config"][] = [];
    const recordingRunner = (): Runner => ({
      id: "fake",
      limits: [],
      open: (params) => {
        configs.push(params.config);
        throw new Error("구성만 확인합니다");
      },
    });
    const { services } = makeServices({ chatRunner: recordingRunner });
    const cwd = tempDir("app-cwd-");
    for (const thinkingSummary of [true, undefined]) {
      const result = await openConversation(services, {
        cwd,
        prompter,
        asker,
        initialMode: "default",
        interactive: false,
        ...(thinkingSummary === undefined ? {} : { thinkingSummary }),
      });
      if (!result.ok) throw new Error(result.message);
      await expect(result.conversation.session.start()).rejects.toThrow("구성만 확인합니다");
      await result.conversation.close();
    }
    expect(configs.map((config) => config.thinkingSummary)).toEqual([true, undefined]);
  });

  it("없는 인격 이름이면 openPersona의 실패 문구를 돌려준다", async () => {
    const { services, configDir } = makeServices();
    const cwd = tempDir("app-cwd-");
    const result = await openConversation(services, {
      cwd,
      persona: "nobody",
      prompter,
      asker,
      initialMode: "default",
      interactive: false,
    });
    const expected = await openPersona("nobody", {
      modelClient: fakeModelClient().client,
      onWarning: () => undefined,
      dir: join(configDir, "personas"),
    });
    expect(expected.ok).toBe(false);
    if (expected.ok) return;
    expect(result).toEqual({ ok: false, message: expected.message });
  });

  it("인격을 주면 그 인격 런타임과 인격 명령을 담고, 성장 질문 창을 묶을 수 있다", async () => {
    const { services } = makeServices({ persona: "rapi" });
    const cwd = tempDir("app-cwd-");
    const result = await openConversation(services, {
      cwd,
      persona: "rapi",
      prompter,
      asker,
      initialMode: "default",
      interactive: true,
    });
    if (!result.ok) throw new Error(result.message);
    const { conversation } = result;
    expect(conversation.persona?.snapshot().profile.name).toBe("rapi");
    expect(conversation.commandContext.currentPersonaName).toBe("rapi");
    expect(conversation.commandContext.relationship).toBeDefined();
    expect(conversation.commandContext.growth).toBeDefined();
    // 새 인격은 관계 0단계라 대기 제안이 없다
    expect(conversation.pendingProposal).toBe(false);
    expect(() => conversation.bindGrowthAsker(asker)).not.toThrow();
    expect(() => conversation.bindGrowthAsker(undefined)).not.toThrow();
    await conversation.close();
  });

  it("두 번 열어도 기록·하네스 저장소는 공용이고 세션은 따로다", async () => {
    const { services } = makeServices();
    const first = await openConversation(services, {
      cwd: tempDir("app-cwd-"),
      prompter,
      asker,
      initialMode: "default",
      interactive: false,
    });
    const second = await openConversation(services, {
      cwd: tempDir("app-cwd-"),
      prompter,
      asker,
      initialMode: "default",
      interactive: false,
    });
    if (!first.ok || !second.ok) throw new Error("열지 못했습니다");
    expect(first.conversation.commandContext.importFlow?.records).toBe(services.records);
    expect(second.conversation.commandContext.importFlow?.records).toBe(services.records);
    expect(first.conversation.commandContext.importFlow?.store).toBe(services.harnessStore);
    expect(second.conversation.commandContext.harnessSettings?.store).toBe(services.harnessStore);
    expect(first.conversation.session).not.toBe(second.conversation.session);
    await first.conversation.close();
    await second.conversation.close();
  });
});

describe("사용량 기록", () => {
  it("인격 호출은 이 대화의 세션 id로 기록된다", async () => {
    const { services } = makeServices({ persona: "rapi" });
    const calls: UsageCall[] = [];
    const off = onUsageCall((call) => calls.push(call));
    try {
      const result = await openConversation(services, {
        cwd: tempDir("app-cwd-"),
        persona: "rapi",
        prompter,
        asker,
        initialMode: "default",
        interactive: false,
      });
      if (!result.ok) throw new Error(result.message);
      const { conversation } = result;
      await conversation.commandContext.createConditionSheet?.("rapi", {
        ask: async () => undefined,
        print: () => undefined,
        signal: new AbortController().signal,
      });
      await vi.waitFor(() => expect(calls.some((call) => call.purpose === "conditionSheet")).toBe(true));
      const call = calls.find((item) => item.purpose === "conditionSheet");
      expect(call).toMatchObject({ kind: "persona", sessionId: conversation.session.sessionId });
      await conversation.close();
    } finally {
      off();
    }
  });

  it("인격 만들기 조사는 턴마다 personaResearch 한 줄로 기록된다", async () => {
    const researchRunner = (): Runner => ({
      id: "fake",
      limits: [],
      open: () => ({
        events: (async function* (): AsyncGenerator<RunnerEvent> {
          yield {
            type: "turn_end",
            usage: { input: 0, cacheRead: 0, cacheWrite: 0, output: 25000 },
            model: "claude-opus-5-5",
            isError: false,
          };
        })(),
        send: () => undefined,
        interrupt: async () => undefined,
        permissionModeChanged: () => undefined,
        compact: async () => undefined,
        setModel: async () => undefined,
        listModels: async () => [],
        state: () => undefined,
        transcriptPath: () => undefined,
        close: async () => undefined,
      }),
    });
    const research = createAppServices({
      apiKey: "sk-test",
      userConfig: {},
      onWarning: () => undefined,
      homeDir: tempDir("app-home-"),
      configDir: tempDir("app-config-"),
      runners: { chat: fakeRunner, research: researchRunner },
      modelClient: fakeModelClient({ failure: "부르지 않음" }).client,
    });
    openedServices.push(research);
    const calls: UsageCall[] = [];
    const off = onUsageCall((call) => calls.push(call));
    try {
      const result = await openConversation(research, {
        cwd: tempDir("app-cwd-"),
        prompter,
        asker,
        initialMode: "default",
        interactive: false,
      });
      if (!result.ok) throw new Error(result.message);
      const { conversation } = result;
      await conversation.commandContext.createPersona?.("naruto", {
        ask: async ({ questions }) =>
          questions[0]?.header === "참고 자료" ? { [questions[0].question]: "나루토" } : undefined,
        print: () => undefined,
        signal: new AbortController().signal,
      });
      await vi.waitFor(() => expect(calls.filter((call) => call.kind === "personaResearch")).toHaveLength(1));
      const call = calls.find((item) => item.kind === "personaResearch");
      expect(call?.sessionId).toBe(conversation.session.sessionId);
      expect(call?.models["claude-opus-5-5"]).toMatchObject({ output: 25000, webSearchRequests: 0 });
      expect(call?.usd).toBeCloseTo(0.5);
      await conversation.close();
    } finally {
      off();
    }
  });
});

describe("createAppServices", () => {
  it("importDeps·resolveConfig는 받은 cwd와 공용 저장소를 쓴다", async () => {
    const { services, configDir } = makeServices();
    const cwd = tempDir("app-cwd-");
    const deps = services.importDeps(cwd);
    expect(deps.cwd).toBe(cwd);
    expect(deps.store).toBe(services.harnessStore);
    expect(deps.records).toBe(services.records);
    expect(deps.model).toBeDefined();
    expect(deps.configDir).toBe(configDir);
    const resolved = await services.resolveConfig(cwd)(() => undefined);
    expect(resolved.projectRoot).toBe(cwd);
  });

  it("주입한 실행기를 돌려준다", () => {
    const { services } = makeServices();
    expect(services.chatRunner().id).toBe("fake");
    expect(services.researchRunner().id).toBe("fake");
  });

  it("옮기기를 시작하고 옮길 것이 없으면 경고 없이 끝난다", async () => {
    const { services } = makeServices();
    await services.migration.done;
    expect(services.migration.inProgress()).toBe(false);
    expect(services.notices.drain()).toEqual([]);
  });
});
