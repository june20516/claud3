// 이어가기 통합: 실제 HarnessSession + 가짜 실행기 + 대화 호스트 + 이어가기 흐름을 묶어 화면으로 가는 메시지 순서를 본다
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Conversation, OpenConversationResult } from "../src/app/conversation.js";
import { createAppServices, type AppServices } from "../src/app/services.js";
import { emptyHarnessConfig } from "../src/harness/config/resolve.js";
import type { RunnerEvent } from "../src/harness/events.js";
import { HarnessSession } from "../src/harness/session.js";
import { createCarryFlow, type CarryHost } from "../src/gui/main/carryFlow.js";
import { createConversationHost, type ConversationHost } from "../src/gui/main/conversationHost.js";
import { isMainToRenderer, type MainToRenderer } from "../src/gui/shared/ipc.js";
import { initialMood, readMood } from "../src/persona/mood.js";
import type { PersonaProfile } from "../src/persona/profile.js";
import { readUsage } from "../src/usageStore.js";
import { fakeModelClient } from "./fakeModelClient.js";
import { effectiveShortcuts } from "../src/gui/shared/shortcuts.js";
import { FakeRunner, type FakeRunnerSession } from "./fakeRunner.js";

const CWD = "/work/proj";

const profile = JSON.parse(
  readFileSync(new URL("./fixtures/persona-rapi.json", import.meta.url), "utf8"),
) as PersonaProfile;

const tempDirs: string[] = [];
const openedServices: AppServices[] = [];
const openedHosts: ConversationHost[] = [];

afterEach(async () => {
  // 열어 둔 호스트를 닫아 세션 기록 쓰기를 끝낸 뒤(close가 기다림) 폴더를 지운다. 닫지 않으면 마지막 턴의 기록이
  // 지우는 도중에 쓰여 rmSync가 ENOTEMPTY로 실패한다
  await Promise.all(openedHosts.splice(0).map((host) => host.close()));
  await Promise.all(openedServices.splice(0).map((services) => services.migration.done));
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeServices(): AppServices {
  const unused = (): never => {
    throw new Error("시험에서는 열지 않습니다");
  };
  const services = createAppServices({
    apiKey: async () => "sk-test",
    userConfig: {},
    onWarning: () => undefined,
    homeDir: tempDir("carry-home-"),
    configDir: tempDir("carry-config-"),
    runners: {
      chat: () => ({ id: "unused", limits: [], open: unused }),
      research: () => ({ id: "unused", limits: [], open: unused }),
    },
    modelClient: fakeModelClient({ failure: "시험에서는 부르지 않음" }).client,
  });
  openedServices.push(services);
  return services;
}

/** 실제 하네스 세션을 담은 대화. 인격 표시는 이름만 바꾼 고정 스냅숏이다 */
function conversationFor(services: AppServices, runner: FakeRunner, persona: string): Conversation {
  const session = new HarnessSession({
    runner,
    cwd: CWD,
    records: services.records,
    prompter: async () => "deny",
    hookHandlers: [],
    extraTools: () => [],
    personaAppend: "",
    resolveConfig: async () => emptyHarnessConfig(CWD),
    saveAllowRules: async () => undefined,
    persona,
    initialMode: "default",
    initialTotalUsd: 0,
    onWarning: () => undefined,
  });
  const state = initialMood(new Date("2026-12-22T00:00:00Z"));
  const snapshotProfile: PersonaProfile = { ...profile, name: persona, displayName: persona === "yuri" ? "유리" : "라피" };
  return {
    session,
    persona: {
      snapshot: () => ({ profile: snapshotProfile, state, reading: readMood(state.stress, state.dopamine) }),
      subscribe: () => () => undefined,
    },
    commandContext: { session, readUsage: () => readUsage(services.configDir) },
    beforeStart: async () => undefined,
    usageAfterTurn: () => readUsage(services.configDir),
    pendingProposal: false,
    bindGrowthAsker: () => undefined,
    close: () => session.close(),
  };
}

function turnEnd(): RunnerEvent {
  return { type: "turn_end", usage: { input: 1, cacheRead: 0, cacheWrite: 0, output: 1 }, model: "claude-test", isError: false };
}

function setup() {
  const services = makeServices();
  const runner = new FakeRunner();
  const messages: MainToRenderer[] = [];
  const post = (message: MainToRenderer): void => {
    expect(isMainToRenderer(structuredClone(message))).toBe(true);
    messages.push(message);
  };
  let requestId = 0;
  const makeHost = (persona: string): ConversationHost => {
    const created = createConversationHost({
      windowId: 1,
      cwd: CWD,
      persona,
      services,
      post,
      open: async (): Promise<OpenConversationResult> => ({ ok: true, conversation: conversationFor(services, runner, persona) }),
      attachments: { resolve: () => undefined },
      readWorkspace: async () => ({ directory: "~/proj" }),
      projectRoot: async () => CWD,
      settings: () => ({ showThinking: true, language: "ko", shortcuts: effectiveShortcuts() }),
      carryState: () => flow.state(),
      actions: {
        newConversation: async () => undefined,
        openSession: async () => undefined,
        openSessionSheet: () => undefined,
      },
      cost: { brief: async () => ({ sessionUsd: 0, today: { usd: 0 }, remaining: { usd: 0, confirmed: false } }), subscribe: () => () => undefined },
      nextRequestId: () => ++requestId,
    });
    openedHosts.push(created);
    return created;
  };
  let host = makeHost("rapi");
  const flow = createCarryFlow({
    host: () => host,
    displayNameOf: async (persona) => (persona === "yuri" ? "유리" : "라피"),
    reserve: () => ({ ok: true }),
    release: () => undefined,
    switchPersona: async (persona, carryOver) => {
      await host.close();
      host = makeHost(persona);
      await host.start(undefined, carryOver === undefined ? undefined : { carryOver });
      return host as CarryHost;
    },
    post,
    warn: (text) => post({ channel: "notice", text, level: "warn" }),
  });
  /** 화면으로 간 것 중 순서를 볼 것만 이름으로 */
  const timeline = (from: number): string[] =>
    messages.slice(from).flatMap((message) => {
      switch (message.channel) {
        case "session:event":
          return [message.event.type];
        case "carry:state":
          return [`carry:${message.state.phase}`];
        case "conversation:reset":
        case "carry:handoffDone":
          return [message.channel];
        default:
          return [];
      }
    });
  return { runner, messages, flow, timeline, host: () => host };
}

/** 실행기에 입력이 하나 더 닿을 때까지 기다린 뒤 응답을 낸다 */
async function answer(session: FakeRunnerSession, sentBefore: number, text: string): Promise<void> {
  await vi.waitFor(() => expect(session.sent.length).toBeGreaterThan(sentBefore));
  session.emit({ type: "text_delta", text }, turnEnd());
}

/** 사람의 말 한 턴으로 기록을 만든다 */
async function talk(ctx: ReturnType<typeof setup>): Promise<void> {
  await ctx.host().start();
  ctx.host().send("안녕", [], []);
  await answer(ctx.runner.last, 0, "반가워요");
  await vi.waitFor(() => expect(ctx.host().hasRecord).toBe(true));
  await vi.waitFor(() => expect(ctx.host().busy).toBe(false));
}

describe("이어가기 통합", () => {
  it("요약: 숨은 턴은 화면에 가지 않고, reset → session_start → carry_over → idle 순서다", async () => {
    const ctx = setup();
    await talk(ctx);
    const from = ctx.messages.length;
    const old = ctx.runner.last;

    const summarizing = ctx.flow.summarize();
    await answer(old, 1, "지금까지 인사를 나눴다");
    await summarizing;

    expect(ctx.timeline(from)).toEqual(["carry:summarizing", "conversation:reset", "session_start", "carry_over", "carry:idle"]);
    const carried = ctx.messages.find(
      (message) => message.channel === "session:event" && message.event.type === "carry_over",
    );
    expect(carried).toMatchObject({ event: { carryOver: { kind: "summary", text: "지금까지 인사를 나눴다" } } });
    expect(ctx.runner.sessions).toHaveLength(2);
  });

  it("인수인계: 보이는 턴 → handoffDone → reset → carry_over → 첫 마디 턴 순서다", async () => {
    const ctx = setup();
    await talk(ctx);
    const from = ctx.messages.length;
    const old = ctx.runner.last;

    const handingOff = ctx.flow.handOff("yuri");
    await answer(old, 1, "인사만 했어요");
    await vi.waitFor(() => expect(ctx.runner.sessions).toHaveLength(2));
    await answer(ctx.runner.last, 0, "이어받았어요");
    await handingOff;

    expect(ctx.timeline(from)).toEqual([
      "carry:handoff",
      "input",
      "text_delta",
      "turn_result",
      "carry:handoffDone",
      "conversation:reset",
      "session_start",
      "carry_over",
      "input",
      "text_delta",
      "turn_result",
      "carry:idle",
    ]);
    expect(ctx.host().persona).toBe("yuri");
  });
});
