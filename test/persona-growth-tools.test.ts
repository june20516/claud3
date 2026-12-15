import { readFileSync } from "node:fs";
import type { McpSdkServerConfigWithInstance } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, it, vi } from "vitest";
import { describeOp } from "../src/persona/growth/changes.js";
import { emptyGrowthFile } from "../src/persona/growth/ledger.js";
import type { GrowthDraft, GrowthFile } from "../src/persona/growth/ledger.js";
import { DEFAULT_GROWTH_RULES } from "../src/persona/growth/rules.js";
import { createGrowthTracker } from "../src/persona/growth/tracker.js";
import {
  GROWTH_ALLOWED_TOOLS,
  createGrowthToolDefinitions,
  createGrowthTools,
  createProposeHandler,
  createWithdrawHandler,
} from "../src/persona/growth/tools.js";
import type { GrowthTools, GrowthToolsDeps } from "../src/persona/growth/tools.js";
import { isRecord } from "../src/persona/guards.js";
import type { Experience } from "../src/persona/memory/experience.js";
import { formatMemoryDate } from "../src/persona/prompt.js";
import type { PersonaProfile } from "../src/persona/profile.js";
import type { UserQuestionAnswers, UserQuestionPrompter, UserQuestionRequest } from "../src/types.js";

const PROFILE = JSON.parse(
  readFileSync(new URL("./fixtures/persona-rapi.json", import.meta.url), "utf8"),
) as PersonaProfile;

const NOW = new Date("2026-12-20T12:00:00.000Z");

const MEMORY: Experience = {
  id: "e1",
  summary: "함께 버그를 잡았다",
  feeling: "뿌듯했다",
  importance: 3,
  at: "2026-12-11T12:00:00.000Z",
  sessionId: "s",
  moodReasons: [],
  moodDelta: { stress: 0, dopamine: 0 },
};

const SET_SUMMARY = { op: "set", path: "summary", after: "새 소개" };
const ADD_PHRASE = { op: "add", path: "catchphrases", item: "새 말버릇" };

/** 받은 요청을 기록하고 정해 둔 답을 차례로 돌려준다. */
function fakeAsker(replies: (string | undefined)[]) {
  const requests: UserQuestionRequest[] = [];
  const ask: UserQuestionPrompter = async (request) => {
    requests.push(request);
    const reply = replies.shift();
    const question = request.questions[0]?.question ?? "";
    return reply === undefined ? undefined : ({ [question]: reply } satisfies UserQuestionAnswers);
  };
  return { ask, requests };
}

function setup(
  ask: UserQuestionPrompter | undefined,
  options: { experiences?: Experience[]; saveError?: Error; initial?: GrowthFile } = {},
) {
  let file: GrowthFile = options.initial ?? emptyGrowthFile();
  let idCount = 0;
  const tracker = createGrowthTracker({
    original: PROFILE,
    initialFile: file,
    rules: DEFAULT_GROWTH_RULES,
    update: async (mutate) => {
      if (options.saveError !== undefined) throw options.saveError;
      file = mutate(file);
      return file;
    },
    syncCurrent: async (plan) => {
      const planned = plan(file);
      if (planned !== null) file = planned.next;
      return file;
    },
    model: async () => ({ change: false, note: "", ops: [], evidence: [] }),
    experiences: () => options.experiences ?? [],
    stageText: () => null,
    clock: () => NOW,
    newId: () => `id-${++idCount}`,
    onWarning: () => undefined,
  });
  const deps: GrowthToolsDeps = {
    tracker,
    original: PROFILE,
    maxOps: 3,
    experiences: () => options.experiences ?? [],
    ask: () => ask,
  };
  return { deps, tracker, disk: () => file };
}

const base = { message: "요즘 좀 달라졌어요", ops: [SET_SUMMARY], evidence: [] as string[] };

function memory(id: string, summary: string): Experience {
  return { ...MEMORY, id, summary, feeling: "" };
}

function withDraftEvidence(evidence: string[]): GrowthFile {
  const draft: GrowthDraft = { id: "d-1", createdAt: "2026-12-10T09:00:00.000Z", note: "조금 달라졌어요", ops: [], evidence };
  return { ...emptyGrowthFile(), draft };
}

describe("propose 검증", () => {
  it("무효 연산이 있으면 질문 창 없이 오류 문구를 돌려준다", async () => {
    const { ask, requests } = fakeAsker(["승인"]);
    const { deps, disk } = setup(ask);
    const result = await createProposeHandler(deps)({
      ...base,
      ops: [{ op: "set", path: "name", after: "x" }, SET_SUMMARY],
    });
    expect(result).toBe("변경을 확인하지 못했어요:\n- ops[0].path: 바꿀 수 없는 경로입니다");
    expect(requests).toHaveLength(0);
    expect(disk().changes).toEqual([]);
  });

  it("연산이 비어 있으면 바꿀 것이 없다고 알린다", async () => {
    const { ask, requests } = fakeAsker([]);
    const { deps } = setup(ask);
    const result = await createProposeHandler(deps)({ ...base, ops: [] });
    expect(result).toBe("변경을 확인하지 못했어요:\n- ops: 바꿀 것이 없습니다");
    expect(requests).toHaveLength(0);
  });

  it.each(["", "가".repeat(401)])("message 길이가 범위 밖이면 거부한다", async (message) => {
    const { ask, requests } = fakeAsker([]);
    const { deps } = setup(ask);
    const result = await createProposeHandler(deps)({ ...base, message });
    expect(result).toBe("변경을 확인하지 못했어요:\n- message: 1~400자여야 합니다");
    expect(requests).toHaveLength(0);
  });
});

describe("propose 질문 창", () => {
  it("제목·선택지·본문을 정해진 형식으로 띄운다", async () => {
    const { ask, requests } = fakeAsker(["거절"]);
    const { deps } = setup(ask, { experiences: [MEMORY] });
    await createProposeHandler(deps)({ ...base, ops: [SET_SUMMARY, ADD_PHRASE], evidence: ["e1", "없는-id"] });

    const question = requests[0]?.questions[0];
    expect(question?.header).toBe("성장");
    expect(question?.multiSelect).toBe(false);
    expect(question?.options).toEqual([
      { label: "승인", description: "다음 세션부터 반영돼요" },
      { label: "거절", description: "이번 제안을 받지 않아요" },
    ]);
    const summaryOp = { op: "set", path: "summary", before: PROFILE.summary, after: "새 소개", base: PROFILE.summary } as const;
    const phraseOp = { op: "add", path: "catchphrases", item: "새 말버릇" } as const;
    expect(question?.question).toBe(
      [
        "요즘 좀 달라졌어요",
        "",
        "바뀌는 것",
        `- ${describeOp(summaryOp)}`,
        `- ${describeOp(phraseOp)}`,
        "근거",
        `- ${formatMemoryDate(MEMORY.at)} 함께 버그를 잡았다 (뿌듯했다)`,
      ].join("\n"),
    );
    expect(question?.question).not.toContain("없는-id");
  });

  it("근거가 없으면 근거 줄이 없다", async () => {
    const { ask, requests } = fakeAsker(["거절"]);
    const { deps } = setup(ask);
    await createProposeHandler(deps)(base);
    expect(requests[0]?.questions[0]?.question).not.toContain("근거");
  });

  it("signal을 질문 창 요청에 넘긴다", async () => {
    const { ask, requests } = fakeAsker(["거절"]);
    const { deps } = setup(ask);
    const controller = new AbortController();
    await createProposeHandler(deps)(base, controller.signal);
    expect(requests[0]?.signal).toBe(controller.signal);
  });
});

describe("propose 응답", () => {
  it("승인하면 묶음을 디스크에 남긴다", async () => {
    const { ask } = fakeAsker(["승인"]);
    const { deps, disk } = setup(ask, { experiences: [MEMORY] });
    const result = await createProposeHandler(deps)({ ...base, evidence: ["e1"] });
    expect(result).toBe("승인됐어요. 다음 세션부터 반영돼요.");
    const set = disk().changes[0];
    expect(set?.message).toBe(base.message);
    expect(set?.evidence).toEqual(["e1"]);
    expect(set?.ops).toEqual([{ op: "set", path: "summary", before: PROFILE.summary, after: "새 소개", base: PROFILE.summary }]);
    expect(set?.userReply).toBeNull();
  });

  it("저장이 실패하면 이유를 알린다", async () => {
    const { ask } = fakeAsker(["승인"]);
    const { deps } = setup(ask, { saveError: new Error("디스크 가득") });
    expect(await createProposeHandler(deps)(base)).toBe("저장하지 못했어요: 디스크 가득");
  });

  it("거절하면 이력에 거절과 요약을 남긴다", async () => {
    const { ask } = fakeAsker(["거절"]);
    const { deps, disk } = setup(ask);
    const message = "가".repeat(150);
    const result = await createProposeHandler(deps)({ ...base, message, ops: [SET_SUMMARY, ADD_PHRASE] });
    expect(result).toBe("사용자가 거절했어요.");
    expect(disk().changes).toEqual([]);
    const entry = disk().history.at(-1);
    expect(entry?.kind).toBe("declined");
    const summaryOp = { op: "set", path: "summary", before: PROFILE.summary, after: "새 소개", base: PROFILE.summary } as const;
    const phraseOp = { op: "add", path: "catchphrases", item: "새 말버릇" } as const;
    expect(entry?.detail).toBe(`${"가".repeat(100)} · ${describeOp(summaryOp)} / ${describeOp(phraseOp)}`);
  });

  it("직접 쓴 글은 반영하지 않고 돌려주며, 다음 승인에 한 번만 붙는다", async () => {
    const reply = "말버릇은 좋은데 소개는 그대로 둬";
    const { ask } = fakeAsker([reply, "승인", "승인"]);
    const { deps, disk } = setup(ask);
    const propose = createProposeHandler(deps);

    expect(await propose({ ...base, ops: [SET_SUMMARY, ADD_PHRASE] })).toBe(`사용자의 답: ${reply}`);
    expect(disk().changes).toEqual([]);

    await propose({ ...base, ops: [ADD_PHRASE] });
    expect(disk().changes[0]?.userReply).toBe(reply);

    await propose({ ...base, ops: [{ op: "add", path: "catchphrases", item: "또 다른 말버릇" }] });
    expect(disk().changes[1]?.userReply).toBeNull();
  });

  it("거절하면 대기 중인 직접 쓴 글도 비운다", async () => {
    const { ask } = fakeAsker(["그냥 해 봐", "거절", "승인"]);
    const { deps, disk } = setup(ask);
    const propose = createProposeHandler(deps);
    await propose(base);
    await propose(base);
    await propose(base);
    expect(disk().changes[0]?.userReply).toBeNull();
  });

  it("답이 없거나 빈 문자열이면 답하지 않았다고 알린다", async () => {
    const { ask } = fakeAsker([undefined, ""]);
    const { deps, disk } = setup(ask);
    const propose = createProposeHandler(deps);
    expect(await propose(base)).toBe("사용자가 답하지 않았어요.");
    expect(await propose(base)).toBe("사용자가 답하지 않았어요.");
    expect(disk().changes).toEqual([]);
    expect(disk().history).toEqual([]);
  });

  it("signal이 abort되어 있으면 질문 없이 답하지 않았다고 알린다", async () => {
    const { ask, requests } = fakeAsker(["승인"]);
    const { deps, disk } = setup(ask);
    const controller = new AbortController();
    controller.abort();
    expect(await createProposeHandler(deps)(base, controller.signal)).toBe("사용자가 답하지 않았어요.");
    expect(requests).toHaveLength(0);
    expect(disk().changes).toEqual([]);
  });

  it("질문 중에 abort되면 승인 답이 와도 반영하지 않는다", async () => {
    const controller = new AbortController();
    const ask: UserQuestionPrompter = async (request) => {
      controller.abort();
      return { [request.questions[0]?.question ?? ""]: "승인" };
    };
    const { deps, disk } = setup(ask);
    expect(await createProposeHandler(deps)(base, controller.signal)).toBe("사용자가 답하지 않았어요.");
    expect(disk().changes).toEqual([]);
  });

  it("질문 창이 예외를 던지면 답하지 않았다고 알린다", async () => {
    const ask: UserQuestionPrompter = async () => {
      throw new Error("화면 오류");
    };
    const { deps, disk } = setup(ask);
    expect(await createProposeHandler(deps)(base)).toBe("사용자가 답하지 않았어요.");
    expect(disk().changes).toEqual([]);
    expect(disk().history).toEqual([]);
  });

  it("질문 창이 없으면 승인을 받을 수 없다고 알린다", async () => {
    const { deps } = setup(undefined);
    expect(await createProposeHandler(deps)(base)).toBe("지금은 승인을 받을 수 없어요.");
  });

  it("두 번째 제안은 첫 승인 뒤의 프로필로 검증된다", async () => {
    const { ask } = fakeAsker(["승인", "승인"]);
    const { deps, disk } = setup(ask);
    const propose = createProposeHandler(deps);
    await propose({ ...base, ops: [{ op: "set", path: "summary", after: "B" }] });
    // 같은 값으로 다시 바꾸면 이미 B라서 거부된다.
    const same = await propose({ ...base, ops: [{ op: "set", path: "summary", after: "B" }] });
    expect(same).toBe("변경을 확인하지 못했어요:\n- ops[0].after: 지금 값과 같습니다");
    await propose({ ...base, ops: [{ op: "set", path: "summary", after: "C" }] });
    const second = disk().changes[1]?.ops[0];
    expect(second).toMatchObject({ before: "B", after: "C", base: PROFILE.summary });
  });
});

describe("propose 근거", () => {
  const memories = [MEMORY, memory("e2", "둘째 기억"), memory("e3", "셋째 기억"), memory("e4", "넷째 기억")];

  it("근거 없이 부르면 대기 초안의 근거(모르는 id 제외, 중복 제외, 최대 3개)로 채운다", async () => {
    const { ask, requests } = fakeAsker(["승인"]);
    const initial = withDraftEvidence(["e2", "없는-id", "e2", "e1", "e3", "e4"]);
    const { deps, disk } = setup(ask, { experiences: memories, initial });
    await createProposeHandler(deps)(base);
    const question = requests[0]?.questions[0]?.question ?? "";
    expect(question.split("\n").slice(-4)).toEqual([
      "근거",
      `- ${formatMemoryDate(MEMORY.at)} 둘째 기억`,
      `- ${formatMemoryDate(MEMORY.at)} 함께 버그를 잡았다 (뿌듯했다)`,
      `- ${formatMemoryDate(MEMORY.at)} 셋째 기억`,
    ]);
    expect(disk().changes[0]?.evidence).toEqual(["e2", "e1", "e3"]);
  });

  it("인자 근거가 모두 모르는 id여도 대기 초안의 근거를 쓴다", async () => {
    const { ask } = fakeAsker(["승인"]);
    const { deps, disk } = setup(ask, { experiences: memories, initial: withDraftEvidence(["e4"]) });
    await createProposeHandler(deps)({ ...base, evidence: ["없는-id"] });
    expect(disk().changes[0]?.evidence).toEqual(["e4"]);
  });

  it("인자 근거가 유효하면 초안 근거보다 그것을 쓴다", async () => {
    const { ask } = fakeAsker(["승인"]);
    const { deps, disk } = setup(ask, { experiences: memories, initial: withDraftEvidence(["e2", "e3"]) });
    await createProposeHandler(deps)({ ...base, evidence: ["e1"] });
    expect(disk().changes[0]?.evidence).toEqual(["e1"]);
  });

  it("인자 근거도 초안도 없으면 근거가 빈 채로 저장된다", async () => {
    const { ask, requests } = fakeAsker(["승인"]);
    const { deps, disk } = setup(ask, { experiences: memories });
    await createProposeHandler(deps)(base);
    expect(requests[0]?.questions[0]?.question).not.toContain("근거");
    expect(disk().changes[0]?.evidence).toEqual([]);
  });
});

describe("withdraw", () => {
  it("접어 두고 이유를 이력에 남긴다", async () => {
    const { deps, disk } = setup(undefined);
    expect(await createWithdrawHandler(deps)({ reason: "굳이 안 바꿔도 돼요" })).toBe("접어 두었어요.");
    expect(disk().history.at(-1)).toMatchObject({ kind: "withdrawn", detail: "굳이 안 바꿔도 돼요" });
  });

  it("저장이 실패하면 이유를 알린다", async () => {
    const { deps } = setup(undefined, { saveError: new Error("쓰기 실패") });
    expect(await createWithdrawHandler(deps)({ reason: "이유" })).toBe("저장하지 못했어요: 쓰기 실패");
  });
});

describe("도구 묶음", () => {
  it("도구 이름 두 개를 허용 목록에 내고, 설명에 되돌리기 말이 없다", () => {
    const { deps } = setup(undefined);
    const definitions = createGrowthToolDefinitions(deps);
    expect(definitions.map((item) => item.name)).toEqual(["propose_profile_change", "withdraw_profile_change"]);
    for (const item of definitions) {
      expect(item.description).not.toMatch(/undo|되돌/);
    }
    expect(GROWTH_ALLOWED_TOOLS).toEqual(["mcp__persona__propose_profile_change", "mcp__persona__withdraw_profile_change"]);
  });

  it("propose 설명에 허용 경로가 들어 있다", () => {
    const { deps } = setup(undefined);
    const propose = createGrowthToolDefinitions(deps)[0];
    expect(propose?.description).toContain("catchphrases");
    expect(propose?.description).toContain("summary");
  });

  it("bindAsker 전에는 승인을 받을 수 없고, 묶은 뒤에는 질문 창이 뜬다", async () => {
    const { deps } = setup(undefined);
    const { ask: _unused, ...rest } = deps;
    const tools = createGrowthTools(rest);
    expect(tools.allowedTools).toEqual(GROWTH_ALLOWED_TOOLS);
    expect(tools.createServer().name).toBe("persona");

    const before = await callTool(tools, "propose_profile_change", base);
    expect(before).toBe("지금은 승인을 받을 수 없어요.");

    const { ask, requests } = fakeAsker(["거절"]);
    tools.bindAsker(ask);
    expect(await callTool(tools, "propose_profile_change", base)).toBe("사용자가 거절했어요.");
    expect(requests).toHaveLength(1);

    tools.bindAsker(undefined);
    expect(await callTool(tools, "propose_profile_change", base)).toBe("지금은 승인을 받을 수 없어요.");
  });

  it("createServer는 부를 때마다 새 서버를 만들고, 서버들이 같은 질문 창·직접 쓴 글 상태를 쓴다", async () => {
    const { deps, disk } = setup(undefined);
    const { ask: _unused, ...rest } = deps;
    const tools = createGrowthTools(rest);
    const first = tools.createServer();
    const second = tools.createServer();
    expect(second.instance).not.toBe(first.instance);

    const reply = "소개는 그대로 둬";
    const { ask, requests } = fakeAsker([reply, "승인"]);
    tools.bindAsker(ask);
    // 서버마다 연결해 부른다. 같은 인스턴스였다면 두 번째 연결이 실패한다.
    expect(await callServerTool(first, "propose_profile_change", base)).toBe(`사용자의 답: ${reply}`);
    expect(await callServerTool(second, "propose_profile_change", { ...base, ops: [ADD_PHRASE] })).toBe(
      "승인됐어요. 다음 세션부터 반영돼요.",
    );
    expect(requests).toHaveLength(2);
    expect(disk().changes[0]?.userReply).toBe(reply);
  });
});

type Transport = Parameters<McpSdkServerConfigWithInstance["instance"]["connect"]>[0];
type JSONRPCMessage = Parameters<Transport["send"]>[0];

/** 서버 인스턴스를 가짜 transport에 연결하고 tools/call 요청을 보내 결과 글을 받는다. */
async function callServerTool(
  server: McpSdkServerConfigWithInstance,
  name: string,
  args: Record<string, unknown>,
): Promise<string> {
  const responses: JSONRPCMessage[] = [];
  const transport: Transport = {
    start: async () => undefined,
    send: async (message) => {
      responses.push(message);
    },
    close: async () => undefined,
  };
  await server.instance.connect(transport);
  transport.onmessage?.({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
  await vi.waitFor(() => expect(responses).toHaveLength(1));
  const response = responses[0];
  if (response === undefined || !("result" in response)) throw new Error("결과 형식이 달라요");
  const content: unknown = response.result.content;
  if (!Array.isArray(content) || !isRecord(content[0]) || typeof content[0].text !== "string") {
    throw new Error("결과 형식이 달라요");
  }
  return content[0].text;
}

/** 묶음이 내놓은 정의의 처리기를 부른다(bindAsker 상태를 서버와 공유한다). */
async function callTool(tools: GrowthTools, name: string, args: Record<string, unknown>): Promise<string> {
  const definition = tools.definitions.find((item) => item.name === name);
  if (definition === undefined) throw new Error(`도구를 찾지 못했어요: ${name}`);
  const result = await definition.handler(args as never, {});
  const content = result.content[0];
  if (content?.type !== "text") throw new Error("결과 형식이 달라요");
  return content.text;
}

describe("harnessTools", () => {
  it("SDK 정의와 같은 이름·설명을 가진 HarnessTool을 돌려준다", () => {
    const tools = createGrowthTools({
      tracker: {} as never,
      original: {} as never,
      maxOps: 3,
      experiences: () => [],
    });
    const harness = tools.harnessTools();
    expect(harness.map((item) => item.name)).toEqual(tools.definitions.map((item) => item.name));
    expect(harness.map((item) => item.description)).toEqual(tools.definitions.map((item) => item.description));
    expect(harness[0]?.inputSchema.required).toEqual(["message", "ops", "evidence"]);
    expect(harness[1]?.inputSchema.required).toEqual(["reason"]);
  });

  it("형식이 틀린 입력은 오류 결과로 돌려준다", async () => {
    const tools = createGrowthTools({
      tracker: {} as never,
      original: {} as never,
      maxOps: 3,
      experiences: () => [],
    });
    const [propose, withdraw] = tools.harnessTools();
    const signal = new AbortController().signal;
    expect((await propose?.handler({ message: 1 }, signal))?.isError).toBe(true);
    expect((await withdraw?.handler({}, signal))?.isError).toBe(true);
  });

  it("withdraw 처리기가 추적기를 부른다", async () => {
    const withdraw = vi.fn(async () => ({ ok: true as const }));
    const tools = createGrowthTools({
      tracker: { withdraw } as never,
      original: {} as never,
      maxOps: 3,
      experiences: () => [],
    });
    const result = await tools.harnessTools()[1]?.handler({ reason: "지금은 아니에요" }, new AbortController().signal);
    expect(withdraw).toHaveBeenCalledWith("지금은 아니에요");
    expect(result).toEqual({ text: "접어 두었어요." });
  });
});
