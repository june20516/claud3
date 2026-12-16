import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HELP_TEXT, MIGRATING_MESSAGE, parseInput, runCommand, startSession } from "../src/commands.js";
import { NO_PERSONA_MESSAGE } from "../src/persona/condition/report.js";
import type { PersonaCreateIo } from "../src/persona/create.js";
import type { CommandContext, ParsedInput } from "../src/commands.js";
import type { PermissionMode } from "../src/harness/events.js";
import type { ModelOption } from "../src/harness/runner.js";
import type { SessionListItem } from "../src/sessionList.js";
import { createRecordStore } from "../src/harness/record/store.js";
import { createHarnessStore } from "../src/harness/store/store.js";
import { createOnceWarning } from "../src/harness/session.js";
import type { ImportFlowDeps } from "../src/importFlow.js";

type CommandInput = Extract<ParsedInput, { kind: "command" }>;

function command(name: CommandInput["name"], argument = ""): CommandInput {
  return { kind: "command", name, argument };
}

const MODELS: ModelOption[] = [
  { id: "claude-a", label: "A", description: "첫째" },
  { id: "claude-b", label: "B", description: "둘째" },
  { id: "claude-c", label: "C" },
];

const VALID_ID = "123e4567-e89b-12d3-a456-426614174000";

function createContext(overrides: Partial<CommandContext["session"]> = {}) {
  const printed: string[] = [];
  const session = {
    isBusy: false,
    totalCostUsd: 1.23456,
    currentModel: "claude-a" as string | undefined,
    requestedModel: undefined as string | undefined,
    sessionId: "sess-1",
    setModel: vi.fn(async (_model: string) => {}),
    listModels: vi.fn(async () => MODELS),
    replace: vi.fn(async (_resume?: string) => true),
    hasRecord: true,
    currentPermissionMode: "default" as PermissionMode,
    setPermissionMode: vi.fn(async (_mode: PermissionMode) => {}),
    send: vi.fn((_text: string) => {}),
    compact: vi.fn(async (_instruction?: string) => {}),
    ...overrides,
  } satisfies CommandContext["session"];
  const context: CommandContext = {
    session,
    readUsage: async () => ({ startingCreditUsd: 100, spentUsd: 12.34567 }),
    print: (text) => printed.push(text),
  };
  return { context, session, printed };
}

describe("parseInput", () => {
  it("/cost는 command로 판정한다", () => {
    expect(parseInput("/cost")).toEqual({ kind: "command", name: "cost", argument: "" });
  });

  it("앞뒤 공백을 제거하고 인자를 분리한다", () => {
    expect(parseInput(" /model  claude-x ")).toEqual({ kind: "command", name: "model", argument: "claude-x" });
  });

  it("인자 없는 /model은 빈 인자다", () => {
    expect(parseInput("/model")).toEqual({ kind: "command", name: "model", argument: "" });
  });

  it("알 수 없거나 플러그인 슬래시는 prompt다", () => {
    expect(parseInput("/suberpower:brainstorming")).toEqual({ kind: "prompt", text: "/suberpower:brainstorming" });
    expect(parseInput("/unknown")).toEqual({ kind: "prompt", text: "/unknown" });
  });

  it("명령 이름은 대소문자를 구분한다", () => {
    expect(parseInput("/COST").kind).toBe("prompt");
  });

  it("/mode는 command로 판정한다", () => {
    expect(parseInput("/mode")).toEqual({ kind: "command", name: "mode", argument: "" });
    expect(parseInput("/mode plan")).toEqual({ kind: "command", name: "mode", argument: "plan" });
  });

  it("일반 문장은 prompt다", () => {
    expect(parseInput("hello")).toEqual({ kind: "prompt", text: "hello" });
  });
});

describe("runCommand", () => {
  it("/cost는 세션·누적·남은 크레딧을 출력한다", async () => {
    const { context, printed } = createContext();
    await runCommand(command("cost"), context);
    expect(printed).toEqual(["세션 $1.2346 · 전체 누적 $12.3457 · 남은 크레딧 추정 $87.65 (정확한 값은 Console)"]);
  });

  it("/clear는 새 대화를 시작한다", async () => {
    const { context, session, printed } = createContext();
    await runCommand(command("clear"), context);
    expect(session.replace).toHaveBeenCalledWith();
    expect(printed).toEqual(["새 대화를 시작했습니다 (이전 세션: sess-1)"]);
  });

  it("기록이 없는 세션(입력 없음)에서 /clear는 이전 세션을 표기하지 않는다", async () => {
    const { context, printed } = createContext({ hasRecord: false });
    await runCommand(command("clear"), context);
    expect(printed).toEqual(["새 대화를 시작했습니다"]);
  });

  it("/model x는 모델을 바꾼다", async () => {
    const { context, session, printed } = createContext();
    await runCommand(command("model", "x"), context);
    expect(session.setModel).toHaveBeenCalledWith("x");
    expect(printed).toEqual(["모델을 x(으)로 바꿨습니다"]);
  });

  it("/model은 현재 모델과 목록을 출력하고 현재 모델에 *를 붙인다", async () => {
    const { context, printed } = createContext();
    await runCommand(command("model"), context);
    expect(printed).toEqual([
      [
        "현재 모델: claude-a",
        "* claude-a  A — 첫째",
        "  claude-b  B — 둘째",
        "  claude-c  C",
        "바꾸려면: /model <ID>",
      ].join("\n"),
    ]);
  });

  it("보고된 모델이 목록의 별칭과 달라도 요청한 모델에 *를 붙인다", async () => {
    const { context, printed } = createContext({ currentModel: "claude-b-20261201", requestedModel: "claude-b" });
    await runCommand(command("model"), context);
    expect(printed[0]?.split("\n").slice(0, 3)).toEqual(["현재 모델: claude-b-20261201", "  claude-a  A — 첫째", "* claude-b  B — 둘째"]);
  });

  it("현재 모델이 없으면 기본값으로 표시한다", async () => {
    const { context, printed } = createContext({ currentModel: undefined });
    await runCommand(command("model"), context);
    expect(printed[0]?.split("\n")[0]).toBe("현재 모델: 기본값");
  });

  it("listModels가 실패하면 안내 문구만 출력한다", async () => {
    const { context, printed } = createContext({
      listModels: vi.fn(async () => {
        throw new Error("연결 없음");
      }),
    });
    await runCommand(command("model"), context);
    expect(printed).toEqual([
      ["현재 모델: claude-a", "모델 목록을 가져오지 못했습니다: 연결 없음", "바꾸려면: /model <ID>"].join("\n"),
    ]);
  });

  it("busy여도 인자 없는 /model은 목록을 출력한다", async () => {
    const { context, printed } = createContext({ isBusy: true });
    await runCommand(command("model"), context);
    expect(printed[0]).toContain("현재 모델: claude-a");
  });

  it("/resume <없는 id>는 옮기지 못하면(replace가 false) 이동 문구를 내지 않는다", async () => {
    const { context, printed } = createContext({ replace: vi.fn(async (_resume?: string) => false) });
    await runCommand(command("resume", VALID_ID), context);
    expect(printed).toEqual([]);
  });

  it("기록이 없는 세션에서 /resume id는 이전 세션을 표기하지 않는다", async () => {
    const { context, printed } = createContext({ hasRecord: false });
    await runCommand(command("resume", VALID_ID), context);
    expect(printed).toEqual([`세션 ${VALID_ID}(으)로 이동했습니다`]);
  });

  it("/resume id는 세션으로 이동하고 이전 세션을 표기한다", async () => {
    const { context, session, printed } = createContext();
    await runCommand(command("resume", VALID_ID), context);
    expect(session.replace).toHaveBeenCalledWith(VALID_ID);
    expect(printed).toEqual([`세션 ${VALID_ID}(으)로 이동했습니다 (이전 세션: sess-1)`]);
  });

  it("/resume id는 옮기기가 진행 중이면 옮기는 중 줄을 보이고 끝난 뒤에 연다", async () => {
    const { context, session, printed } = createContext();
    let finish: () => void = () => undefined;
    let running = true;
    const done = new Promise<void>((resolve) => {
      finish = () => {
        running = false;
        resolve();
      };
    });
    const resuming = runCommand(command("resume", VALID_ID), { ...context, migration: { inProgress: () => running, done } });

    await vi.waitFor(() => expect(printed).toEqual([MIGRATING_MESSAGE]));
    expect(session.replace).not.toHaveBeenCalled();
    finish();
    await resuming;
    expect(session.replace).toHaveBeenCalledWith(VALID_ID);
  });

  it("/resume 인자가 세션 ID 형식이 아니면 replace를 부르지 않는다", async () => {
    const { context, session, printed } = createContext();
    await runCommand(command("resume", "abc"), context);
    expect(session.replace).not.toHaveBeenCalled();
    expect(printed).toEqual(["세션 ID 형식이 아닙니다: abc"]);
  });

  describe("인자 없는 /resume", () => {
    const items: SessionListItem[] = [
      { sessionId: VALID_ID, title: "최근 작업", lastModified: 300 },
      { sessionId: "sess-1", title: "지금 세션", lastModified: 200 },
      { sessionId: "old", title: "예전 작업", lastModified: 100 },
    ];

    function pickerContext(pick: (list: SessionListItem[]) => Promise<string | undefined>, overrides = {}) {
      const created = createContext(overrides);
      const listSessions = vi.fn(async () => items);
      const pickSession = vi.fn(pick);
      const context: CommandContext = { ...created.context, listSessions, pickSession };
      return { ...created, context, listSessions, pickSession };
    }

    it("지금 세션을 뺀 목록에서 고른 세션으로 이동한다", async () => {
      const { context, session, printed, pickSession } = pickerContext(async () => VALID_ID);

      await runCommand(command("resume"), context);

      expect(pickSession).toHaveBeenCalledWith([items[0], items[2]]);
      expect(session.replace).toHaveBeenCalledWith(VALID_ID);
      expect(printed).toEqual([`세션 ${VALID_ID}(으)로 이동했습니다 (이전 세션: sess-1)`]);
    });

    it("고르지 않고 취소하면 이동하지 않는다", async () => {
      const { context, session, printed } = pickerContext(async () => undefined);

      await runCommand(command("resume"), context);

      expect(session.replace).not.toHaveBeenCalled();
      expect(printed).toEqual(["세션 선택을 취소했습니다"]);
    });

    it("열 세션이 없으면 안내한다", async () => {
      const { context, printed, pickSession } = pickerContext(async () => undefined);
      const emptyContext: CommandContext = { ...context, listSessions: async () => [items[1]!] };

      await runCommand(command("resume"), emptyContext);

      expect(pickSession).not.toHaveBeenCalled();
      expect(printed).toEqual(["이어서 열 세션이 없습니다"]);
    });

    it("목록을 읽지 못하면 오류를 출력한다", async () => {
      const { context, printed } = pickerContext(async () => undefined);
      const failing: CommandContext = {
        ...context,
        listSessions: async () => {
          throw new Error("디렉터리 없음");
        },
      };

      await runCommand(command("resume"), failing);

      expect(printed).toEqual(["세션 목록을 가져오지 못했습니다: 디렉터리 없음"]);
    });

    it("busy면 목록을 읽지 않고 안내만 출력한다", async () => {
      const { context, printed, listSessions } = pickerContext(async () => VALID_ID, { isBusy: true });

      await runCommand(command("resume"), context);

      expect(listSessions).not.toHaveBeenCalled();
      expect(printed).toEqual(["턴이 끝난 뒤 다시 입력해 주세요"]);
    });

    it("화면이 목록 선택을 지원하지 않으면 사용법을 출력한다", async () => {
      const { context, printed } = createContext();
      await runCommand(command("resume"), context);
      expect(printed).toEqual(["사용법: /resume <session-id>  (현재 세션: sess-1)"]);
    });

    it("이전 대화 옮기기가 끝나지 않았으면 목록 위에 옮기는 중 줄을 보이고 이미 옮긴 것만 고른다", async () => {
      const { context, printed, pickSession } = pickerContext(async () => undefined);
      const migrating: CommandContext = { ...context, migration: { inProgress: () => true, done: Promise.resolve() } };

      await runCommand(command("resume"), migrating);

      expect(printed[0]).toBe("이전 대화를 옮기는 중이에요");
      expect(pickSession).toHaveBeenCalledWith([items[0], items[2]]);
    });

    it("옮기기가 끝났으면 옮기는 중 줄이 없다", async () => {
      const { context, printed } = pickerContext(async () => undefined);
      const done: CommandContext = { ...context, migration: { inProgress: () => false, done: Promise.resolve() } };

      await runCommand(command("resume"), done);

      expect(printed).toEqual(["세션 선택을 취소했습니다"]);
    });
  });

  it("busy 중 /model x·/clear·/resume id는 안내만 출력한다", async () => {
    const { context, session, printed } = createContext({ isBusy: true });
    await runCommand(command("model", "x"), context);
    await runCommand(command("clear"), context);
    await runCommand(command("resume", VALID_ID), context);
    expect(session.setModel).not.toHaveBeenCalled();
    expect(session.replace).not.toHaveBeenCalled();
    expect(printed).toEqual(Array(3).fill("턴이 끝난 뒤 다시 입력해 주세요"));
  });

  it("setModel이 실패하면 에러 메시지를 출력한다", async () => {
    const { context, printed } = createContext({
      setModel: vi.fn(async () => {
        throw new Error("세션이 시작되지 않았습니다");
      }),
    });
    await runCommand(command("model", "x"), context);
    expect(printed).toEqual(["세션이 시작되지 않았습니다"]);
  });

  it("/mode는 현재 모드와 선택지를 출력한다", async () => {
    const { context, printed } = createContext({ currentPermissionMode: "plan" });
    await runCommand(command("mode"), context);
    expect(printed).toEqual([
      [
        "현재 모드: plan",
        "  default      위험한 도구는 매번 묻기",
        "  acceptEdits  파일 편집은 묻지 않고 허용",
        "* plan         계획만 세우고 도구 실행 안 함",
        "  auto         분류기가 판단, 애매하면 묻기",
        "  bypass       거절·묻기 규칙과 훅만 지키고 나머지는 묻지 않고 허용",
        "바꾸려면: /mode <이름> · Shift+Tab",
      ].join("\n"),
    ]);
  });

  it("/mode <이름>은 setPermissionMode를 호출하고 직접 출력하지 않는다", async () => {
    const { context, session, printed } = createContext();
    await runCommand(command("mode", "plan"), context);
    expect(session.setPermissionMode).toHaveBeenCalledWith("plan");
    expect(printed).toEqual([]);
  });

  it("/mode <이름>은 실행 중(busy)에도 동작한다", async () => {
    const { context, session } = createContext({ isBusy: true });
    await runCommand(command("mode", "acceptEdits"), context);
    expect(session.setPermissionMode).toHaveBeenCalledWith("acceptEdits");
  });

  it("/mode <현재 모드>는 호출 없이 안내한다", async () => {
    const { context, session, printed } = createContext({ currentPermissionMode: "plan" });
    await runCommand(command("mode", "plan"), context);
    expect(session.setPermissionMode).not.toHaveBeenCalled();
    expect(printed).toEqual(["이미 plan 모드입니다"]);
  });

  it("/mode 잘못된 이름은 호출 없이 안내한다", async () => {
    const { context, session, printed } = createContext();
    await runCommand(command("mode", "Plan"), context);
    expect(session.setPermissionMode).not.toHaveBeenCalled();
    expect(printed).toEqual(["알 수 없는 권한 모드: Plan (default, acceptEdits, plan, auto, bypass)"]);
  });

  it("HELP_TEXT에 권한 모드 안내가 있다", () => {
    for (const line of [
      "  /mode            현재 권한 모드와 선택지",
      "  /mode <이름>     권한 모드 바꾸기 (default, acceptEdits, plan, auto, bypass)",
      "  Shift+Tab        권한 모드 순환 (default → acceptEdits → plan → auto)",
      "  계획 승인(plan 모드): y 승인 · e 승인+편집 자동 허용 · n 계속 계획",
      "  claud3 --permission-mode <이름>  권한 모드 지정해 시작",
    ]) {
      expect(HELP_TEXT.split("\n")).toContain(line);
    }
  });

  it("HELP_TEXT 실행 옵션에 --plain 안내가 있다", () => {
    expect(HELP_TEXT.split("\n")).toContain("  claud3 --plain           readline 화면으로 시작");
  });

  it("/help에 개발판·안정판 안내가 실행 옵션 뒤에 있다", () => {
    expect(HELP_TEXT).toContain("개발판·안정판");
    expect(HELP_TEXT.indexOf("실행 옵션")).toBeLessThan(HELP_TEXT.indexOf("개발판·안정판"));
  });

  it("/help는 HELP_TEXT를 그대로 출력한다", async () => {
    const { context, printed } = createContext();
    await runCommand(command("help"), context);
    expect(printed).toEqual([HELP_TEXT]);
    expect(HELP_TEXT).toContain("/model <ID>");
    expect(HELP_TEXT).toContain("/resume <ID>");
    expect(HELP_TEXT).toContain("Esc");
    expect(HELP_TEXT).toContain("줄 끝에 \\ 를 붙이고");
  });
});

describe("/persona-create", () => {
  function personaContext(overrides: Partial<CommandContext> = {}, busy = false) {
    const created = createContext({ isBusy: busy });
    const createPersona = vi.fn(async (_name: string, _io: PersonaCreateIo) => {});
    const askQuestions = vi.fn(async () => undefined);
    const context: CommandContext = { ...created.context, createPersona, askQuestions, ...overrides };
    return { ...created, context, createPersona, askQuestions };
  }

  it("도움말은 Esc 취소가 Ink 화면에서만 된다고 안내한다", () => {
    expect(HELP_TEXT).toContain("조사 중 Esc로 취소(Ink 화면)");
  });

  it("명령으로 판정한다", () => {
    expect(parseInput("/persona-create rapi")).toEqual({ kind: "command", name: "persona-create", argument: "rapi" });
  });

  it("이름이 없으면 사용법", async () => {
    const { context, printed, createPersona } = personaContext();
    await runCommand({ kind: "command", name: "persona-create", argument: "" }, context);
    expect(printed).toEqual(["사용법: /persona-create <이름>"]);
    expect(createPersona).not.toHaveBeenCalled();
  });

  it("턴이 실행 중이면 시작하지 않는다", async () => {
    const { context, printed, createPersona } = personaContext({}, true);
    await runCommand({ kind: "command", name: "persona-create", argument: "rapi" }, context);
    expect(printed).toEqual(["턴이 끝난 뒤 다시 입력해 주세요"]);
    expect(createPersona).not.toHaveBeenCalled();
  });

  it("화면이 질문을 지원하지 않으면 안내한다", async () => {
    const { context, printed } = personaContext({ askQuestions: undefined });
    await runCommand({ kind: "command", name: "persona-create", argument: "rapi" }, context);
    expect(printed).toEqual(["이 화면에서는 인격 만들기를 쓸 수 없습니다"]);
  });

  it("이름과 질문·출력·중단 신호를 넘겨 인격 만들기를 실행한다", async () => {
    const controller = new AbortController();
    const { context, createPersona, askQuestions } = personaContext({ commandSignal: controller.signal });
    await runCommand({ kind: "command", name: "persona-create", argument: "rapi" }, context);
    expect(createPersona).toHaveBeenCalledTimes(1);
    const [name, io] = createPersona.mock.calls[0]!;
    expect(name).toBe("rapi");
    expect(io.ask).toBe(askQuestions);
    expect(io.signal).toBe(controller.signal);
  });
});

describe("/compact", () => {
  it("/compact는 command로 판정하고 지시를 인자로 받는다", () => {
    expect(parseInput("/compact")).toEqual({ kind: "command", name: "compact", argument: "" });
    expect(parseInput("/compact 테스트 결과 위주로")).toEqual({
      kind: "command",
      name: "compact",
      argument: "테스트 결과 위주로",
    });
  });

  it("인자 없으면 지시 없이 session.compact를 부르고 명령 문자열을 보내지 않는다", async () => {
    const { context, session, printed } = createContext();
    await runCommand(command("compact"), context);
    expect(session.compact).toHaveBeenCalledWith(undefined);
    expect(session.send).not.toHaveBeenCalled();
    expect(printed).toEqual([]);
  });

  it("/compact 지시는 session.compact(\"지시\")를 부른다", async () => {
    const { context, session } = createContext();
    await runCommand(command("compact", "테스트 결과 위주로"), context);
    expect(session.compact).toHaveBeenCalledWith("테스트 결과 위주로");
  });

  it("턴 진행 중이면 압축하지 않고 안내한다", async () => {
    const { context, session, printed } = createContext({ isBusy: true });
    await runCommand(command("compact"), context);
    expect(session.compact).not.toHaveBeenCalled();
    expect(printed).toEqual(["턴이 끝난 뒤 다시 입력해 주세요"]);
  });

  it("압축을 시작하지 못하면 이유를 출력한다", async () => {
    const { context, printed } = createContext({
      compact: vi.fn(async () => {
        throw new Error("세션이 시작되지 않았습니다");
      }),
    });
    await runCommand(command("compact"), context);
    expect(printed).toEqual(["세션이 시작되지 않았습니다"]);
  });

  it("도움말에 /compact가 있다", () => {
    expect(HELP_TEXT).toContain("/compact");
  });
});

describe("/condition", () => {
  it("명령으로 판정하고 도움말에 두 명령이 있다", () => {
    expect(parseInput("/condition")).toEqual({ kind: "command", name: "condition", argument: "" });
    expect(parseInput("/condition-create yuri")).toEqual({ kind: "command", name: "condition-create", argument: "yuri" });
    expect(HELP_TEXT).toContain("  /condition       오늘 인격 컨디션 (인격을 켰을 때)");
    expect(HELP_TEXT).toContain("  /condition-create [이름]  인격 컨디션 시트 만들기");
  });

  it("showCondition이 있으면 기다렸다가 그 문자열을 출력한다", async () => {
    const { context, printed } = createContext();
    await runCommand(command("condition"), { ...context, showCondition: async () => "오늘 컨디션\n  보통" });
    expect(printed).toEqual(["오늘 컨디션\n  보통"]);
  });

  it("showCondition이 없으면 인격 없음 안내를 출력한다", async () => {
    const { context, printed } = createContext();
    await runCommand(command("condition"), context);
    expect(printed).toEqual(["인격을 켜고(--persona) 실행했을 때만 쓸 수 있어요."]);
  });
});

describe("/condition-create", () => {
  function conditionContext(overrides: Partial<CommandContext> = {}, busy = false) {
    const created = createContext({ isBusy: busy });
    const createConditionSheet = vi.fn(async (_name: string, _io: PersonaCreateIo) => {});
    const askQuestions = vi.fn(async () => undefined);
    const context: CommandContext = { ...created.context, createConditionSheet, askQuestions, ...overrides };
    return { ...created, context, createConditionSheet, askQuestions };
  }

  it("인자가 없으면 지금 켜진 인격으로 만든다", async () => {
    const controller = new AbortController();
    const { context, createConditionSheet, askQuestions } = conditionContext({
      currentPersonaName: "yuri",
      commandSignal: controller.signal,
    });
    await runCommand(command("condition-create"), context);
    const [name, io] = createConditionSheet.mock.calls[0]!;
    expect(name).toBe("yuri");
    expect(io.ask).toBe(askQuestions);
    expect(io.signal).toBe(controller.signal);
  });

  it("인자가 있으면 그 이름을 쓴다", async () => {
    const { context, createConditionSheet } = conditionContext({ currentPersonaName: "yuri" });
    await runCommand({ kind: "command", name: "condition-create", argument: "rapi" }, context);
    expect(createConditionSheet.mock.calls[0]![0]).toBe("rapi");
  });

  it("이름도 켜진 인격도 없으면 사용법", async () => {
    const { context, printed, createConditionSheet } = conditionContext();
    await runCommand(command("condition-create"), context);
    expect(printed).toEqual(["사용법: /condition-create [이름] (인격을 켜고 실행했다면 생략 가능)"]);
    expect(createConditionSheet).not.toHaveBeenCalled();
  });

  it.each([
    ["askQuestions가 없는 화면", { askQuestions: undefined }],
    ["createConditionSheet가 없는 실행", { createConditionSheet: undefined }],
  ])("%s이면 쓸 수 없다고 안내한다", async (_label, missing) => {
    const { context, printed, createConditionSheet } = conditionContext({ currentPersonaName: "yuri", ...missing });
    await runCommand(command("condition-create"), context);
    expect(printed).toEqual(["이 화면에서는 컨디션 시트 만들기를 쓸 수 없습니다"]);
    expect(createConditionSheet).not.toHaveBeenCalled();
  });

  it("턴이 실행 중이면 시작하지 않는다", async () => {
    const { context, printed, createConditionSheet } = conditionContext({ currentPersonaName: "yuri" }, true);
    await runCommand(command("condition-create"), context);
    expect(printed).toEqual(["턴이 끝난 뒤 다시 입력해 주세요"]);
    expect(createConditionSheet).not.toHaveBeenCalled();
  });
});

describe("/relationship", () => {
  function relationshipContext(overrides: Partial<CommandContext> = {}, busy = false) {
    const created = createContext({ isBusy: busy });
    const relationship = {
      report: vi.fn(() => "관계 보고"),
      review: vi.fn(async (_io: PersonaCreateIo) => {}),
      recompute: vi.fn(async (_io: PersonaCreateIo) => {}),
    };
    const askQuestions = vi.fn(async () => undefined);
    const context: CommandContext = { ...created.context, relationship, askQuestions, ...overrides };
    return { ...created, context, relationship, askQuestions };
  }

  it("parseInput은 relationship 명령으로 읽고 HELP_TEXT에 세 줄이 있다", () => {
    expect(parseInput("/relationship review")).toEqual({ kind: "command", name: "relationship", argument: "review" });
    expect(HELP_TEXT).toContain("  /relationship    인격과의 관계 수치·단계 (인격을 켰을 때)");
    expect(HELP_TEXT).toContain("  /relationship review     대기 중인 관계 단계 제안 보기");
    expect(HELP_TEXT).toContain("  /relationship recompute  관계를 지금 규칙으로 처음부터 다시 계산");
    expect(HELP_TEXT.indexOf("/relationship    ")).toBeGreaterThan(HELP_TEXT.indexOf("/condition-create"));
  });

  it("인자가 없으면 report()를 출력한다", async () => {
    const { context, printed } = relationshipContext();
    await runCommand(command("relationship"), context);
    expect(printed).toEqual(["관계 보고"]);
  });

  it("인격이 없으면 인격 없음 안내를 출력한다", async () => {
    for (const argument of ["", "review", "recompute"]) {
      const { context, printed } = relationshipContext({ relationship: undefined });
      await runCommand(command("relationship", argument), context);
      expect(printed).toEqual(["인격을 켜고(--persona) 실행했을 때만 쓸 수 있어요."]);
    }
  });

  it("review는 ask·print·signal을 넘겨 부른다", async () => {
    const controller = new AbortController();
    const { context, relationship, askQuestions } = relationshipContext({ commandSignal: controller.signal });
    await runCommand(command("relationship", "  review "), context);
    expect(relationship.review).toHaveBeenCalledWith({ ask: askQuestions, print: context.print, signal: controller.signal });
  });

  it("recompute도 같다", async () => {
    const controller = new AbortController();
    const { context, relationship, askQuestions } = relationshipContext({ commandSignal: controller.signal });
    await runCommand(command("relationship", "recompute"), context);
    const io = relationship.recompute.mock.calls[0]![0];
    expect(io.ask).toBe(askQuestions);
    expect(io.print).toBe(context.print);
    expect(io.signal).toBe(controller.signal);
  });

  it.each(["review", "recompute"])("%s는 턴이 실행 중이면 시작하지 않는다", async (argument) => {
    const { context, printed, relationship } = relationshipContext({}, true);
    await runCommand(command("relationship", argument), context);
    expect(printed).toEqual(["턴이 끝난 뒤 다시 입력해 주세요"]);
    expect(relationship.review).not.toHaveBeenCalled();
    expect(relationship.recompute).not.toHaveBeenCalled();
  });

  it.each(["review", "recompute"])("%s는 askQuestions가 없으면 쓸 수 없다고 안내한다", async (argument) => {
    const { context, printed, relationship } = relationshipContext({ askQuestions: undefined });
    await runCommand(command("relationship", argument), context);
    expect(printed).toEqual(["이 화면에서는 관계 질문을 쓸 수 없습니다"]);
    expect(relationship.review).not.toHaveBeenCalled();
    expect(relationship.recompute).not.toHaveBeenCalled();
  });

  it("알 수 없는 인자는 사용법", async () => {
    const { context, printed } = relationshipContext();
    await runCommand(command("relationship", "foo"), context);
    expect(printed).toEqual(["사용법: /relationship [review|recompute]"]);
  });
});

describe("/growth", () => {
  function growthContext(overrides: Partial<CommandContext> = {}, busy = false) {
    const created = createContext({ isBusy: busy });
    const growth = {
      report: vi.fn(() => "성장 보고"),
      undo: vi.fn(async (_id: string, _io: PersonaCreateIo) => {}),
    };
    const askQuestions = vi.fn(async () => undefined);
    const context: CommandContext = { ...created.context, growth, askQuestions, ...overrides };
    return { ...created, context, growth, askQuestions };
  }

  it("parseInput은 growth 명령으로 읽고 HELP_TEXT에 한 줄이 있되 undo는 없다", () => {
    expect(parseInput("/growth")).toEqual({ kind: "command", name: "growth", argument: "" });
    expect(HELP_TEXT).toContain("  /growth         인격이 자라 온 기록 (인격을 켰을 때)");
    expect(HELP_TEXT).not.toContain("undo");
  });

  it("인자 없으면 report를 출력한다", async () => {
    const { context, printed } = growthContext();
    await runCommand(command("growth"), context);
    expect(printed).toEqual(["성장 보고"]);
  });

  it("인격이 없으면 안내한다", async () => {
    const { context, printed } = growthContext({ growth: undefined });
    await runCommand(command("growth"), context);
    expect(printed).toEqual([NO_PERSONA_MESSAGE]);
  });

  it("그 밖의 인자와 id 없는 undo는 사용법만 보이고 undo를 드러내지 않는다", async () => {
    for (const argument of ["아무거나", "undo", "undo   ", "undo g-1 foo"]) {
      const { context, printed, growth } = growthContext();
      await runCommand(command("growth", argument), context);
      expect(printed).toEqual(["사용법: /growth"]);
      expect(growth.undo).not.toHaveBeenCalled();
    }
  });

  it("undo <id>는 id와 io를 넘긴다", async () => {
    const controller = new AbortController();
    const { context, growth, askQuestions } = growthContext({ commandSignal: controller.signal });
    await runCommand(command("growth", "undo g-1"), context);
    expect(growth.undo).toHaveBeenCalledWith("g-1", { ask: askQuestions, print: context.print, signal: controller.signal });
  });

  it("턴 중이면 undo하지 않는다", async () => {
    const { context, printed, growth } = growthContext({}, true);
    await runCommand(command("growth", "undo g-1"), context);
    expect(printed).toEqual(["턴이 끝난 뒤 다시 입력해 주세요"]);
    expect(growth.undo).not.toHaveBeenCalled();
  });

  it("질문 창이 없으면 undo하지 않는다", async () => {
    const { context, printed, growth } = growthContext({ askQuestions: undefined });
    await runCommand(command("growth", "undo g-1"), context);
    expect(printed).toHaveLength(1);
    expect(growth.undo).not.toHaveBeenCalled();
  });
});

describe("startSession", () => {
  function fakeSession() {
    return { start: vi.fn(async (_resume?: string) => undefined) };
  }

  it("옮기기가 끝났거나 resume이 없으면 바로 시작한다", async () => {
    const session = fakeSession();
    const printed: string[] = [];
    await startSession(session, undefined, { migration: { inProgress: () => true, done: new Promise(() => undefined) }, print: (t) => printed.push(t) });
    expect(session.start).toHaveBeenCalledWith(undefined);
    await startSession(session, "abc", { print: (t) => printed.push(t) });
    expect(session.start).toHaveBeenLastCalledWith("abc");
    expect(printed).toEqual([]);
  });

  it("--resume id는 옮기기가 진행 중이면 옮기는 중 줄을 보이고 끝난 뒤 시작한다", async () => {
    const session = fakeSession();
    const printed: string[] = [];
    let finish: () => void = () => undefined;
    const done = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const starting = startSession(session, "abc", { migration: { inProgress: () => true, done }, print: (t) => printed.push(t) });
    await vi.waitFor(() => expect(printed).toEqual([MIGRATING_MESSAGE]));
    expect(session.start).not.toHaveBeenCalled();
    finish();
    await starting;
    expect(session.start).toHaveBeenCalledWith("abc");
  });

  it("beforeStart가 끝난 뒤 onReady를 부르고 세션을 시작한다", async () => {
    const session = fakeSession();
    const order: string[] = [];
    let finish: () => void = () => undefined;
    const beforeStart = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = () => {
            order.push("beforeStart 끝");
            resolve();
          };
        }),
    );
    session.start.mockImplementation(async () => {
      order.push("start");
    });

    const starting = startSession(session, undefined, {
      print: () => undefined,
      beforeStart,
      onReady: () => order.push("onReady"),
    });
    await vi.waitFor(() => expect(beforeStart).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(session.start).not.toHaveBeenCalled();
    finish();
    await starting;

    expect(order).toEqual(["beforeStart 끝", "start", "onReady"]);
  });

  it("beforeStart가 던지면 이유를 한 줄로 내고 그대로 시작한다", async () => {
    const session = fakeSession();
    const printed: string[] = [];
    const onReady = vi.fn();

    await startSession(session, undefined, {
      print: (t) => printed.push(t),
      beforeStart: async () => {
        throw new Error("깨짐");
      },
      onReady,
    });

    expect(printed).toEqual(["시작 질문을 마치지 못했습니다: 깨짐"]);
    expect(session.start).toHaveBeenCalledWith(undefined);
    expect(onReady).toHaveBeenCalledOnce();
  });

  it("beforeStart가 없어도 onReady를 부른다", async () => {
    const session = fakeSession();
    const onReady = vi.fn();
    await startSession(session, undefined, { print: () => undefined, onReady });
    expect(onReady).toHaveBeenCalledOnce();
  });
});

describe("/import", () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "commands-import-"));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  function importDeps(): ImportFlowDeps {
    const configDir = join(root, "app");
    return {
      store: createHarnessStore({ configDir, onWarning: () => undefined }),
      sources: [],
      appSettings: { readPermissionMode: async () => undefined, writePermissionMode: async () => undefined },
      homeDir: join(root, "home"),
      model: undefined,
      records: createRecordStore({ configDir, onWarning: () => undefined }),
      configDir,
      cwd: "/work/app",
      onWarning: () => undefined,
    };
  }

  function importContext(overrides: Partial<CommandContext> = {}) {
    const created = createContext();
    const askQuestions = vi.fn(async () => undefined);
    const context: CommandContext = { ...created.context, askQuestions, importFlow: importDeps(), ...overrides };
    return { ...created, context, askQuestions };
  }

  it("parseInput은 import 명령으로 읽고 HELP_TEXT에 두 줄이 있다", () => {
    expect(parseInput("/import sessions")).toEqual({ kind: "command", name: "import", argument: "sessions" });
    expect(HELP_TEXT).toContain("  /import          Claude Code 등 다른 도구의 설정 가져오기");
    expect(HELP_TEXT).toContain("  /import sessions 이 프로젝트의 Claude Code 대화 들여오기");
  });

  it("/import는 가져오기 흐름을 연다", async () => {
    const { context, printed } = importContext();
    await runCommand(command("import"), context);
    expect(printed).toEqual(["가져올 새 설정이 없습니다"]);
  });

  it("/import sessions는 세션 들여오기 흐름을 연다", async () => {
    const { context, printed } = importContext();
    await runCommand(command("import", "sessions"), context);
    expect(printed).toEqual(["들여올 CLI 세션이 없습니다"]);
  });

  it("모르는 인자면 사용법, 턴 중이면 바쁨 문구, 흐름이 없으면 쓸 수 없다고 알린다", async () => {
    const usage = importContext();
    await runCommand(command("import", "foo"), usage.context);
    expect(usage.printed).toEqual(["사용법: /import [sessions]"]);

    const busy = importContext();
    busy.context.session = { ...busy.context.session, isBusy: true };
    await runCommand(command("import"), busy.context);
    expect(busy.printed).toEqual(["턴이 끝난 뒤 다시 입력해 주세요"]);

    const missing = importContext({ importFlow: undefined });
    await runCommand(command("import"), missing.context);
    expect(missing.printed).toEqual(["이 화면에서는 가져오기를 쓸 수 없습니다"]);
  });

  it("흐름이 던지면 이유를 한 줄로 낸다", async () => {
    const deps = importDeps();
    const broken: ImportFlowDeps = { ...deps, store: { ...deps.store, readSources: async () => Promise.reject(new Error("깨짐")) } };
    const { context, printed } = importContext({ importFlow: broken });
    await runCommand(command("import"), context);
    expect(printed).toEqual(["가져오기를 마치지 못했습니다: 깨짐"]);
  });
});

describe("/permissions·/trust", () => {
  const APPLY_NOTE = "다음 연결부터 적용됩니다. 지금 대화에 적용하려면 /clear";
  let root: string;
  let projectRoot: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "commands-permissions-"));
    projectRoot = join(root, "work");
    await mkdir(join(projectRoot, ".git"), { recursive: true });
    await mkdir(join(projectRoot, ".claude"), { recursive: true });
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  function setup(overrides: Partial<CommandContext> = {}) {
    const store = createHarnessStore({ configDir: join(root, "app"), onWarning: () => undefined });
    const created = createContext();
    const context: CommandContext = {
      ...created.context,
      harnessSettings: { store, cwd: projectRoot, homeDir: join(root, "home"), onWarning: () => undefined },
      ...overrides,
    };
    return { ...created, context, store };
  }

  async function writeRepoSettings(file: string, permissions: Record<string, string[]>): Promise<void> {
    await writeFile(join(projectRoot, ".claude", file), JSON.stringify({ permissions }));
  }

  it("parseInput은 두 명령으로 읽고 HELP_TEXT에 있다", () => {
    expect(parseInput("/permissions rm 2")).toEqual({ kind: "command", name: "permissions", argument: "rm 2" });
    expect(parseInput("/trust on")).toEqual({ kind: "command", name: "trust", argument: "on" });
    expect(HELP_TEXT).toContain("/permissions");
    expect(HELP_TEXT).toContain("/trust");
  });

  it("규칙이 없으면 없다고 알리고 새 프로젝트 값을 보인다", async () => {
    const { context, printed } = setup();
    await runCommand(command("permissions"), context);
    expect(printed).toEqual(["적용 중인 규칙이 없습니다\n저장소 규칙은 신뢰하지 않아 읽지 않습니다 (/trust on)\n새 프로젝트: ask"]);
  });

  it("출처 머리 아래 번호 목록을 보이고 해석 못한 규칙은 표시한다", async () => {
    const { context, printed, store } = setup();
    await store.writePermissions({ allow: ["Bash(npm test *)"], ask: [], deny: ["Read(.env)"], newProjects: "apply" });
    await store.writeProject(projectRoot, {
      trusted: true,
      applyGlobal: null,
      permissions: { allow: [], ask: ["WebFetch(domain:x.com)"], deny: [] },
    });
    await writeRepoSettings("settings.json", { allow: ["Edit(src/**)"] });
    await writeRepoSettings("settings.local.json", { deny: ["Bash(rm"] });
    await runCommand(command("permissions"), context);
    expect(printed).toEqual([
      [
        "전역",
        "1. allow Bash(npm test *)",
        "2. deny Read(.env)",
        "이 프로젝트",
        "3. ask WebFetch(domain:x.com)",
        "저장소",
        "4. allow Edit(src/**)",
        "5. deny Bash(rm (해석 못함)",
        "새 프로젝트: apply",
      ].join("\n"),
    ]);
  });

  it("전역을 끈 프로젝트는 머리가 전역(적용 안 함)이다", async () => {
    const { context, printed, store } = setup();
    await store.writePermissions({ allow: ["Bash(ls *)"], ask: [], deny: [], newProjects: "ask" });
    await store.writeProject(projectRoot, { trusted: false, applyGlobal: false, permissions: { allow: [], ask: [], deny: [] } });
    await runCommand(command("permissions"), context);
    expect(printed[0]?.split("\n").slice(0, 2)).toEqual(["전역(적용 안 함)", "1. allow Bash(ls *)"]);
  });

  it("세션과 함께 쓰는 구성 경고 거르기로 같은 경고를 두 번째 /permissions에서는 내지 않는다 (R99)", async () => {
    const warnings: string[] = [];
    const created = setup();
    const context: CommandContext = {
      ...created.context,
      harnessSettings: {
        store: created.store,
        cwd: projectRoot,
        homeDir: join(root, "home"),
        onWarning: createOnceWarning((message) => warnings.push(message)),
      },
    };
    await created.store.writeProject(projectRoot, { trusted: true, applyGlobal: null, permissions: { allow: [], ask: [], deny: [] } });
    await writeFile(join(projectRoot, ".claude", "settings.json"), "{ 깨진 JSON");
    await runCommand(command("permissions"), context);
    const first = [...warnings];
    expect(first.some((warning) => warning.includes("settings.json"))).toBe(true);
    await runCommand(command("permissions"), context);
    expect(warnings).toEqual(first);
  });

  it("신뢰하지 않으면 저장소 규칙을 읽지 않고 안내한다", async () => {
    const { context, printed } = setup();
    await writeRepoSettings("settings.json", { allow: ["Edit(src/**)"] });
    await runCommand(command("permissions"), context);
    expect(printed[0]).not.toContain("Edit(src/**)");
    expect(printed[0]).toContain("저장소 규칙은 신뢰하지 않아 읽지 않습니다 (/trust on)");
  });

  it("rm은 번호의 전역 규칙을 전역 파일에서 지운다", async () => {
    const { context, printed, store } = setup();
    await store.writePermissions({ allow: ["Bash(a *)"], ask: [], deny: ["Read(.env)"], newProjects: "ask" });
    await runCommand(command("permissions", "rm 2"), context);
    expect(printed).toEqual([`지웠습니다: deny Read(.env)\n${APPLY_NOTE}`]);
    expect((await store.readPermissions()).deny).toEqual([]);
    expect((await store.readPermissions()).allow).toEqual(["Bash(a *)"]);
  });

  it("rm은 프로젝트 규칙을 프로젝트 설정에서 지운다", async () => {
    const { context, printed, store } = setup();
    await store.writePermissions({ allow: ["Bash(a *)"], ask: [], deny: [], newProjects: "ask" });
    await store.writeProject(projectRoot, {
      trusted: null,
      applyGlobal: null,
      permissions: { allow: ["Bash(b *)"], ask: [], deny: [] },
    });
    await runCommand(command("permissions", "rm 2"), context);
    expect(printed).toEqual([`지웠습니다: allow Bash(b *)\n${APPLY_NOTE}`]);
    expect((await store.readProject(projectRoot)).permissions.allow).toEqual([]);
    expect((await store.readPermissions()).allow).toEqual(["Bash(a *)"]);
  });

  it("rm은 저장소 규칙을 지우지 않고 안내한다", async () => {
    const { context, printed, store } = setup();
    await store.writeProject(projectRoot, { trusted: true, applyGlobal: null, permissions: { allow: [], ask: [], deny: [] } });
    await writeRepoSettings("settings.json", { allow: ["Edit(src/**)"] });
    await runCommand(command("permissions", "rm 1"), context);
    expect(printed).toEqual(["저장소 규칙은 여기서 지울 수 없습니다. 그 프로젝트의 .claude/settings 파일에서 지워 주세요"]);
  });

  it("rm의 잘못된 번호와 인자는 문구를 낸다", async () => {
    const { context, printed, store } = setup();
    await store.writePermissions({ allow: ["Bash(a *)"], ask: [], deny: [], newProjects: "ask" });
    await runCommand(command("permissions", "rm 9"), context);
    await runCommand(command("permissions", "rm"), context);
    await runCommand(command("permissions", "rm abc"), context);
    expect(printed).toEqual([
      "1~1번 중에서 골라 주세요",
      "사용법: /permissions [rm <번호> | global on|off | new-projects ask|apply]",
      "사용법: /permissions [rm <번호> | global on|off | new-projects ask|apply]",
    ]);
  });

  it("global on·off는 이 프로젝트의 applyGlobal을 쓴다", async () => {
    const { context, printed, store } = setup();
    await runCommand(command("permissions", "global off"), context);
    expect((await store.readProject(projectRoot)).applyGlobal).toBe(false);
    await runCommand(command("permissions", "global on"), context);
    expect((await store.readProject(projectRoot)).applyGlobal).toBe(true);
    expect(printed).toEqual([
      `이 프로젝트에 전역 규칙을 적용하지 않습니다\n${APPLY_NOTE}`,
      `이 프로젝트에 전역 규칙을 적용합니다\n${APPLY_NOTE}`,
    ]);
  });

  it("new-projects는 전역 파일에 쓴다", async () => {
    const { context, printed, store } = setup();
    await runCommand(command("permissions", "new-projects apply"), context);
    expect((await store.readPermissions()).newProjects).toBe("apply");
    expect(printed).toEqual([`새 프로젝트는 전역 규칙을 묻지 않고 적용합니다\n${APPLY_NOTE}`]);
  });

  it("그 밖의 인자는 사용법을 보인다", async () => {
    const { context, printed } = setup();
    await runCommand(command("permissions", "global maybe"), context);
    await runCommand(command("permissions", "new-projects x"), context);
    await runCommand(command("permissions", "foo"), context);
    expect(printed).toHaveLength(3);
    for (const line of printed) expect(line).toContain("사용법: /permissions");
  });

  it("저장소 쓰기가 실패하면 이유를 담아 끝난다", async () => {
    const { context, printed, store } = setup();
    // 파일이 깨져 있으면 덮어쓰지 않고 던진다
    await mkdir(dirname(store.paths.permissions), { recursive: true });
    await writeFile(store.paths.permissions, "{ 깨짐");
    await runCommand(command("permissions", "new-projects apply"), context);
    expect(printed).toHaveLength(1);
    expect(printed[0]).toContain("저장하지 못했습니다");
    expect(printed[0]).toContain("permissions.json");
  });

  it("/trust는 지금 값과 읽는 파일을 보인다", async () => {
    const { context, printed, store } = setup();
    await writeRepoSettings("settings.json", {});
    await runCommand(command("trust"), context);
    await store.writeProject(projectRoot, { trusted: true, applyGlobal: null, permissions: { allow: [], ask: [], deny: [] } });
    await runCommand(command("trust"), context);
    expect(printed).toEqual([
      "신뢰: 아직 정하지 않음 (지금은 신뢰하지 않음으로 동작)\n읽는 파일:\n  .claude/settings.json",
      "신뢰: 예\n읽는 파일:\n  .claude/settings.json",
    ]);
  });

  it("/trust는 읽을 파일이 없으면 없다고 한다", async () => {
    const { context, printed } = setup();
    await runCommand(command("trust"), context);
    expect(printed).toEqual(["신뢰: 아직 정하지 않음 (지금은 신뢰하지 않음으로 동작)\n읽는 파일: 없음"]);
  });

  it("/trust on·off는 trusted를 쓰고 다른 인자는 사용법을 보인다", async () => {
    const { context, printed, store } = setup();
    await runCommand(command("trust", "on"), context);
    expect((await store.readProject(projectRoot)).trusted).toBe(true);
    await runCommand(command("trust", "off"), context);
    expect((await store.readProject(projectRoot)).trusted).toBe(false);
    await runCommand(command("trust", "maybe"), context);
    expect(printed).toEqual([
      `이 프로젝트를 신뢰합니다\n${APPLY_NOTE}`,
      `이 프로젝트를 신뢰하지 않습니다\n${APPLY_NOTE}`,
      "사용법: /trust [on|off]",
    ]);
  });

  it("맥락이 없으면 쓸 수 없다고 한다", async () => {
    const { context, printed } = setup({ harnessSettings: undefined });
    await runCommand(command("permissions"), context);
    await runCommand(command("trust"), context);
    expect(printed).toEqual(["이 화면에서는 권한·신뢰 설정을 쓸 수 없습니다", "이 화면에서는 권한·신뢰 설정을 쓸 수 없습니다"]);
  });
});
