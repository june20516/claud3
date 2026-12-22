import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAppServices, type AppServices } from "../src/app/services.js";
import type { Runner } from "../src/harness/runner.js";
import {
  createStartCommands,
  PERSONA_CREATE_CANCELLED,
  PERSONA_NAME_QUESTION,
  runPersonaCreate,
  standalonePersonaCreator,
  type PersonaCreator,
} from "../src/gui/main/personaCreate.js";
import { isMainToRenderer, type MainToRenderer } from "../src/gui/shared/ipc.js";
import type { PersonaCreateIo } from "../src/persona/create.js";
import type { RunnerEvent } from "../src/harness/events.js";
import { onUsageCall, type UsageCall } from "../src/usageLog.js";
import type { UserConfig } from "../src/userConfig.js";
import { fakeModelClient } from "./fakeModelClient.js";

const tempDirs: string[] = [];
const opened: AppServices[] = [];

function fakeRunner(): Runner {
  return {
    id: "fake",
    limits: [],
    open: () => {
      throw new Error("열리지 않아야 합니다");
    },
  };
}

function makeServices(research: () => Runner = fakeRunner, userConfig: UserConfig = {}): AppServices {
  const dir = (prefix: string): string => {
    const path = mkdtempSync(join(tmpdir(), prefix));
    tempDirs.push(path);
    return path;
  };
  const services = createAppServices({
    apiKey: async () => "sk-test",
    userConfig,
    onWarning: () => undefined,
    homeDir: dir("pc-home-"),
    configDir: dir("pc-config-"),
    runners: { chat: fakeRunner, research },
    modelClient: fakeModelClient({ failure: "시험에서는 부르지 않음" }).client,
  });
  opened.push(services);
  return services;
}

afterEach(async () => {
  await Promise.all(opened.splice(0).map((services) => services.migration.done));
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** 끝을 시험이 정하는 가짜 생성 흐름 */
function gatedCreator() {
  let finish = (): void => undefined;
  const gate = new Promise<void>((resolve) => (finish = resolve));
  const calls: string[] = [];
  const create: PersonaCreator = vi.fn(async (name: string, io: PersonaCreateIo) => {
    calls.push(name);
    io.print(`만드는 중: ${name}`);
    await gate;
  });
  return { create, calls, finish: () => finish() };
}

function io(answer: string | undefined) {
  const printed: string[] = [];
  const asked: string[] = [];
  const value: PersonaCreateIo = {
    ask: async ({ questions }) => {
      asked.push(...questions.map((question) => question.question));
      const first = questions[0];
      return answer === undefined || first === undefined ? undefined : { [first.question]: answer };
    },
    print: (text) => printed.push(text),
    signal: new AbortController().signal,
  };
  return { value, printed, asked };
}

describe("runPersonaCreate", () => {
  it("이름이 있으면 묻지 않고 그 이름으로 만든다", async () => {
    const { create, calls, finish } = gatedCreator();
    finish();
    const ctx = io("무시");
    await runPersonaCreate("mio", ctx.value, create);
    expect(ctx.asked).toEqual([]);
    expect(calls).toEqual(["mio"]);
  });

  it("이름이 없으면 질문으로 묻고 앞뒤 공백을 뗀 답으로 만든다", async () => {
    const { create, calls, finish } = gatedCreator();
    finish();
    const ctx = io("  mio  ");
    await runPersonaCreate("", ctx.value, create);
    expect(ctx.asked).toEqual([PERSONA_NAME_QUESTION]);
    expect(calls).toEqual(["mio"]);
  });

  it("이름 질문을 닫으면 취소 문구를 내고 만들지 않는다", async () => {
    const { create } = gatedCreator();
    const ctx = io(undefined);
    await runPersonaCreate("", ctx.value, create);
    expect(create).not.toHaveBeenCalled();
    expect(ctx.printed).toEqual([PERSONA_CREATE_CANCELLED]);
  });

  it("생성 흐름이 끝난 뒤에 resolve한다", async () => {
    const { create, finish } = gatedCreator();
    let done = false;
    const running = runPersonaCreate("mio", io(undefined).value, create).then(() => {
      done = true;
    });
    await vi.waitFor(() => expect(create).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(done).toBe(false);
    finish();
    await running;
    expect(done).toBe(true);
  });
});

describe("standalonePersonaCreator", () => {
  it("대화 없이 공용 기능으로 인격 만들기 흐름을 돌린다(잘못된 이름은 사용법만 내고 API를 부르지 않음)", async () => {
    const services = makeServices();
    const ctx = io(undefined);
    await standalonePersonaCreator(services)("Bad Name", ctx.value);
    expect(ctx.printed.join("\n")).toContain("사용법: /persona-create");
  });
});

describe("standalonePersonaCreator 사용량 기록", () => {
  /** 조사 턴 하나(Opus 5.5 출력 25000토큰)만 내는 실행기 */
  function oneTurnRunner(): Runner {
    return {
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
    };
  }

  function askWith(reference: string): PersonaCreateIo["ask"] {
    return async ({ questions }) => {
      const question = questions[0];
      if (question === undefined) return undefined;
      if (question.header.endsWith("실패")) return undefined;
      if (question.header === "참고 자료") return { [question.question]: reference };
      return { [question.question]: question.options[0]?.label ?? "x" };
    };
  }

  async function runAndCollect(services: AppServices, reference: string): Promise<UsageCall[]> {
    const calls: UsageCall[] = [];
    const off = onUsageCall((call) => calls.push(call));
    try {
      await standalonePersonaCreator(services)("naruto", {
        ask: askWith(reference),
        print: () => undefined,
        signal: AbortSignal.timeout(5000),
      });
      await vi.waitFor(() => expect(calls.length).toBeGreaterThan(0));
    } finally {
      off();
    }
    return calls;
  }

  it("조사 턴이 끝나면 sessionId 없는 personaResearch 한 줄을 기록한다", async () => {
    const calls = await runAndCollect(makeServices(oneTurnRunner), "나루토");
    const research = calls.filter((call) => call.kind === "personaResearch");
    expect(research).toHaveLength(1);
    expect(research[0]?.sessionId).toBeUndefined();
    expect(research[0]?.usd).toBeCloseTo(0.5);
    expect(research[0]?.modelUsd).toEqual({ "claude-opus-5-5": research[0]?.usd });
  });

  it("조사 금액은 앱 설정의 가격표(services.priceTable)로 계산한다", async () => {
    const prices = { "claude-opus-5-5": { input: 4, output: 40, cacheRead: 0.2, cacheWrite: 5 } };
    const calls = await runAndCollect(makeServices(oneTurnRunner, { prices }), "나루토");
    const research = calls.filter((call) => call.kind === "personaResearch");
    expect(research[0]?.usd).toBeCloseTo(1);
  });

  it("생성 호출은 sessionId 없는 persona·personaGenerate로 기록한다", async () => {
    const calls = await runAndCollect(makeServices(), "없음");
    const generate = calls.filter((call) => call.purpose === "personaGenerate");
    expect(generate.length).toBeGreaterThan(0);
    expect(generate[0]).toMatchObject({ kind: "persona" });
    expect(generate[0]?.sessionId).toBeUndefined();
  });
});

function startSetup(options: { services?: AppServices | undefined; create?: PersonaCreator } = {}) {
  const messages: MainToRenderer[] = [];
  const onCreated = vi.fn(async () => undefined);
  const services = "services" in options ? options.services : makeServices();
  const commands = createStartCommands({
    post: (message) => {
      expect(isMainToRenderer(structuredClone(message))).toBe(true);
      messages.push(message);
    },
    services: () => services,
    onCreated,
    ...(options.create === undefined ? {} : { createPersona: options.create }),
  });
  const of = <C extends MainToRenderer["channel"]>(channel: C): Extract<MainToRenderer, { channel: C }>[] =>
    messages.filter((message): message is Extract<MainToRenderer, { channel: C }> => message.channel === channel);
  return { commands, messages, onCreated, of };
}

describe("createStartCommands", () => {
  it("/persona-create: 이름 질문을 카드(source command)로 보내고, 답하면 만들며, 흐름과 onCreated가 끝난 뒤 resolve한다", async () => {
    const { create, calls, finish } = gatedCreator();
    const ctx = startSetup({ create });
    let done = false;
    const running = ctx.commands.runCommand("/persona-create").then(() => {
      done = true;
    });
    await vi.waitFor(() => expect(ctx.of("question:request")).toHaveLength(1));
    const card = ctx.of("question:request")[0];
    expect(card?.request.source).toBe("command");
    expect(card?.request.questions[0]?.question).toBe(PERSONA_NAME_QUESTION);
    ctx.commands.answerQuestion(card?.id ?? -1, { [PERSONA_NAME_QUESTION]: "mio" });
    await vi.waitFor(() => expect(calls).toEqual(["mio"]));
    expect(ctx.of("command:print").map((message) => message.text)).toContain("만드는 중: mio");
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(done).toBe(false);
    expect(ctx.onCreated).not.toHaveBeenCalled();
    finish();
    await running;
    expect(ctx.onCreated).toHaveBeenCalledTimes(1);
  });

  it("진행 중에 다시 부르면 새로 돌리지 않고 같은 흐름이 끝날 때 함께 끝난다", async () => {
    const { create, finish } = gatedCreator();
    const ctx = startSetup({ create });
    const first = ctx.commands.runCommand("/persona-create mio");
    const second = ctx.commands.runCommand("/persona-create mio");
    await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    finish();
    await Promise.all([first, second]);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("ready()는 기다리던 질문을 다시 보내고, close()는 질문을 undefined로 끝낸다", async () => {
    const { create } = gatedCreator();
    const ctx = startSetup({ create });
    const running = ctx.commands.runCommand("/persona-create");
    await vi.waitFor(() => expect(ctx.of("question:request")).toHaveLength(1));
    ctx.commands.ready();
    expect(ctx.of("question:request")).toHaveLength(2);
    expect(ctx.of("question:request")[1]?.id).toBe(ctx.of("question:request")[0]?.id);
    ctx.commands.close();
    await running;
    expect(create).not.toHaveBeenCalled();
  });

  it("공용 기능이 아직 없으면 알림만 보내고 만들지 않는다", async () => {
    const { create } = gatedCreator();
    const ctx = startSetup({ services: undefined, create });
    await ctx.commands.runCommand("/persona-create mio");
    expect(create).not.toHaveBeenCalled();
    expect(ctx.of("notice")).toHaveLength(1);
  });

  it("인격 만들기가 아닌 명령은 돌리지 않는다", async () => {
    const { create } = gatedCreator();
    const ctx = startSetup({ create });
    await ctx.commands.runCommand("/cost");
    expect(create).not.toHaveBeenCalled();
    expect(ctx.onCreated).not.toHaveBeenCalled();
  });
});
