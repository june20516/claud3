import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { AsyncQueue } from "../src/asyncQueue.js";
import type { HarnessEvent, RunnerEvent } from "../src/harness/events.js";
import type { HookInput } from "../src/harness/hooks.js";
import type {
  PermissionPrompter,
  PermissionRequest,
  UserQuestionPrompter,
  UserQuestionRequest,
} from "../src/harness/prompts.js";
import { emptyHarnessConfig } from "../src/harness/config/resolve.js";
import { createRecordStore } from "../src/harness/record/store.js";
import type { Runner, RunnerOpenParams, RunnerSession, UserInput } from "../src/harness/runner.js";
import type { HarnessTool } from "../src/harness/tools.js";
import {
  chooseStartupCommand,
  createChatSession,
  growthAskerFor,
  isInteractive,
  lateBoundUiPrompts,
  parseArgs,
  readVersion,
  shouldUsePlainUi,
  startMigration,
  UI_NOT_READY_MESSAGE,
  waitForMigrationBeforeExit,
} from "../src/main.js";
import { MIGRATE_FAILED_PREFIX } from "../src/harness/record/migrate.js";
import type { MemoryRecorder } from "../src/persona/memory/recorder.js";
import { initialMood } from "../src/persona/mood.js";
import type { PersonaProfile } from "../src/persona/profile.js";
import { createPersonaRuntime } from "../src/persona/runtime.js";
import { RECORD_EVERY_TURNS } from "../src/persona/tuning.js";

const packageVersion = (
  JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }
).version;

describe("shouldUsePlainUi", () => {
  it("--plain이 없고 입출력이 모두 터미널이면 Ink 화면", () => {
    expect(shouldUsePlainUi({ plain: false, stdinIsTty: true, stdoutIsTty: true })).toBe(false);
  });

  it("--plain이면 readline 화면", () => {
    expect(shouldUsePlainUi({ plain: true, stdinIsTty: true, stdoutIsTty: true })).toBe(true);
  });

  it("입력이 터미널이 아니면 readline 화면", () => {
    expect(shouldUsePlainUi({ plain: false, stdinIsTty: false, stdoutIsTty: true })).toBe(true);
  });

  it("출력이 터미널이 아니면 readline 화면", () => {
    expect(shouldUsePlainUi({ plain: false, stdinIsTty: true, stdoutIsTty: false })).toBe(true);
  });
});

describe("parseArgs", () => {
  it("--persona 이름을 읽고 --resume과 함께 쓸 수 있다", () => {
    const sessionId = "0f8fad5b-d9cb-469f-a165-70867728950e";
    expect(parseArgs(["--persona", "rapi"]).persona).toBe("rapi");
    expect(parseArgs(["--persona", "rapi", "--resume", sessionId])).toMatchObject({ persona: "rapi", resume: sessionId });
  });

  it("--persona가 없으면 persona 키가 없다", () => {
    expect("persona" in parseArgs([])).toBe(false);
  });

  it("--resume와 --model 값을 읽는다", () => {
    expect(parseArgs(["--resume", "abc", "--model", "claude-sonnet-5-5"])).toEqual({
      resume: "abc",
      model: "claude-sonnet-5-5",
      help: false,
      version: false,
      plain: false,
    });
  });

  it("인자가 없으면 help=false, version=false, plain=false만", () => {
    expect(parseArgs([])).toEqual({ help: false, version: false, plain: false });
  });

  it("--plain은 plain=true", () => {
    expect(parseArgs(["--plain"]).plain).toBe(true);
  });

  it("--help와 -h", () => {
    expect(parseArgs(["--help"]).help).toBe(true);
    expect(parseArgs(["-h"]).help).toBe(true);
  });

  it("값 없는 --resume는 세션 목록에서 고르기다", () => {
    expect(parseArgs(["--resume"])).toEqual({ pickResume: true, help: false, version: false, plain: false });
    expect(parseArgs(["--resume", "--plain"])).toEqual({ pickResume: true, help: false, version: false, plain: true });
    expect(parseArgs(["--resume", "abc"]).pickResume).toBeUndefined();
  });

  it("알 수 없는 옵션은 오류를 던진다", () => {
    expect(() => parseArgs(["--unknown"])).toThrow();
  });

  it("--version", () => {
    expect(parseArgs(["--version"]).version).toBe(true);
  });

  it("--permission-mode 값을 읽는다", () => {
    expect(parseArgs(["--permission-mode", "plan"]).permissionMode).toBe("plan");
    expect(parseArgs(["--permission-mode", "bypass"]).permissionMode).toBe("bypass");
  });

  it("잘못된 --permission-mode는 잘못된 이름 문구로 던진다", () => {
    expect(() => parseArgs(["--permission-mode", "Plan"])).toThrow(
      "알 수 없는 권한 모드: Plan (default, acceptEdits, plan, auto, bypass)",
    );
  });
});

describe("readVersion", () => {
  it("package.json의 version을 돌려준다", () => {
    expect(readVersion()).toBe(packageVersion);
  });
});

describe("claud3 --version", () => {
  it("version을 출력하고 종료 코드 0으로 끝난다", () => {
    const result = spawnSync("node_modules/.bin/tsx", ["src/main.ts", "--version"], { encoding: "utf8" });
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe(packageVersion);
  });
});

describe("claud3 --permission-mode", () => {
  it("--help는 시작 모드 순서(앱 설정 → default)를 알리고 Claude Code 설정은 말하지 않는다", () => {
    const result = spawnSync("node_modules/.bin/tsx", ["src/main.ts", "--help"], { encoding: "utf8" });
    expect(result.stdout).toContain("config.json의 permissionMode, 없으면 default");
    expect(result.stdout).not.toContain("Claude Code 설정");
  });

  it("잘못된 값이면 종료 코드 1과 잘못된 이름 문구를 stderr에 출력한다", () => {
    const result = spawnSync("node_modules/.bin/tsx", ["src/main.ts", "--permission-mode", "bogus"], {
      encoding: "utf8",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("알 수 없는 권한 모드: bogus (default, acceptEdits, plan, auto, bypass)");
  });
});

describe("chooseStartupCommand", () => {
  it("고르기와 대기 제안 조합별 시작 명령", () => {
    expect(chooseStartupCommand({ pickResume: false, pendingProposal: false, interactive: true })).toBeUndefined();
    expect(chooseStartupCommand({ pickResume: false, pendingProposal: true, interactive: true })).toBe("/relationship review");
    expect(chooseStartupCommand({ pickResume: true, pendingProposal: true, interactive: true })).toBe("/resume");
    expect(chooseStartupCommand({ pickResume: true, pendingProposal: false, interactive: true })).toBe("/resume");
  });

  it("stdin이 TTY가 아니면 대기 제안이 있어도 관계 검토를 띄우지 않는다", () => {
    expect(chooseStartupCommand({ pickResume: false, pendingProposal: true, interactive: false })).toBeUndefined();
  });

  it("--resume <id>는 고르기가 아니라서 대기 제안이 있으면 관계 검토가 뜬다", () => {
    const args = parseArgs(["--resume", "0f8fad5b-d9cb-469f-a165-70867728950e"]);
    expect(args.pickResume).toBeUndefined();
    expect(chooseStartupCommand({ pickResume: args.pickResume === true, pendingProposal: true, interactive: true })).toBe(
      "/relationship review",
    );
  });
});

describe("isInteractive", () => {
  it("stdin·stdout이 모두 TTY일 때만 참이다", () => {
    expect(isInteractive({ stdinIsTty: true, stdoutIsTty: true })).toBe(true);
    expect(isInteractive({ stdinIsTty: false, stdoutIsTty: true })).toBe(false);
    expect(isInteractive({ stdinIsTty: true, stdoutIsTty: false })).toBe(false);
  });
});

describe("growthAskerFor", () => {
  const asker: UserQuestionPrompter = async () => ({});

  it("stdin이 TTY면 화면의 질문 창을 성장 도구에 묶는다", () => {
    expect(growthAskerFor(true, asker)).toBe(asker);
  });

  it("stdin이 TTY가 아니면 묶지 않는다", () => {
    expect(growthAskerFor(false, asker)).toBeUndefined();
  });
});

const ZERO_USAGE = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
const CWD = "/work/app";

/**
 * 받은 입력마다 실제 실행기처럼 UserPromptSubmit·Stop 훅을 하네스에 묻고 턴을 끝내는 가짜 실행기.
 * 응답 글은 "답: <입력>"이다.
 */
class TurnRunner implements Runner {
  readonly id = "fake-runner";
  readonly limits = [];
  readonly opened: RunnerOpenParams[] = [];

  open(params: RunnerOpenParams): RunnerSession {
    this.opened.push(params);
    const events = new AsyncQueue<RunnerEvent>();
    const hook = (input: HookInput) => params.callbacks.hook(input.point, input);
    const common = { sessionId: params.sessionId, cwd: params.cwd, permissionMode: params.permissionMode() };
    return {
      events,
      send: (input: UserInput) => {
        void (async () => {
          await hook({ ...common, point: "UserPromptSubmit", prompt: input.text, source: input.source });
          events.push({ type: "text_delta", text: `답: ${input.text}` });
          await hook({ ...common, point: "Stop", stopHookActive: false });
          events.push({ type: "turn_end", usage: ZERO_USAGE, model: "opus", isError: false });
        })();
      },
      interrupt: async () => undefined,
      permissionModeChanged: () => undefined,
      compact: async () => undefined,
      setModel: async () => undefined,
      listModels: async () => [],
      state: () => undefined,
      transcriptPath: () => undefined,
      close: async () => events.close(),
    };
  }
}

const PROFILE = JSON.parse(
  readFileSync(new URL("./fixtures/persona-rapi.json", import.meta.url), "utf8"),
) as PersonaProfile;

function personaRuntime(recorder?: MemoryRecorder) {
  const start = new Date(2026, 11, 15, 10, 0);
  return createPersonaRuntime({
    profile: PROFILE,
    initialState: initialMood(start),
    saveMood: async () => undefined,
    signalSources: (now) => ({ now, readMemoryAvailablePercent: async () => 50, loadAverage1m: 0, cpuCount: 8 }),
    judge: async () => undefined,
    toneJudge: async () => undefined,
    clock: () => start,
    onWarning: () => undefined,
    ...(recorder === undefined ? {} : { memory: { recorder, startup: { memories: [] }, experiences: () => [] } }),
  });
}

function growthTool(name: string): HarnessTool {
  return { name, description: name, inputSchema: { type: "object" }, handler: async () => ({ text: "ok" }) };
}

describe("createChatSession", () => {
  function setup(extra: Partial<Parameters<typeof createChatSession>[0]> = {}) {
    const runner = new TurnRunner();
    const records = createRecordStore({
      configDir: mkdtempSync(join(tmpdir(), "claud3-main-")),
      onWarning: () => undefined,
    });
    const session = createChatSession({
      runner,
      records,
      cwd: CWD,
      prompter: async () => "allow",
      askUser: async () => undefined,
      resolveConfig: async () => emptyHarnessConfig(CWD),
      saveAllowRules: async () => undefined,
      initialMode: "default",
      onWarning: () => undefined,
      ...extra,
    });
    const events: HarnessEvent[] = [];
    session.onEvent((event) => events.push(event));
    return { runner, records, session, events };
  }

  it("인격이 없으면 하네스 도구만 넣고 시스템 append는 비어 있다", async () => {
    const { runner, session } = setup();
    await session.start();
    const config = runner.opened[0]?.config;
    expect(config?.systemAppend).toBe("");
    expect(config?.tools.map((tool) => tool.name)).toEqual(["ask_user", "submit_plan", "update_todos", "use_skill"]);
  });

  it("구성의 룰북 뒤에 인격 시스템 append를 붙인다", async () => {
    const persona = personaRuntime();
    const { runner, session } = setup({
      persona,
      resolveConfig: async () => ({ ...emptyHarnessConfig(CWD), rulebook: { text: "룰북", files: [] } }),
    });
    await session.start();
    expect(runner.opened[0]?.config.systemAppend).toBe(`룰북\n\n${persona.systemAppend}`);
  });

  it("인격이 있으면 시스템 append와 성장 도구(하네스 도구)가 실행기에 들어가고 기록 머리에 인격 이름이 남는다", async () => {
    const persona = personaRuntime();
    const growthTools = { harnessTools: () => [growthTool("propose_profile_change"), growthTool("withdraw_profile_change")] };
    const { runner, records, session, events } = setup({ persona, growthTools });
    await session.start();

    const config = runner.opened[0]?.config;
    expect(config?.systemAppend).toBe(persona.systemAppend);
    expect(config?.tools.map((tool) => tool.name)).toEqual([
      "ask_user",
      "submit_plan",
      "update_todos",
      "use_skill",
      "propose_profile_change",
      "withdraw_profile_change",
    ]);

    session.send("안녕");
    await vi.waitFor(() => expect(events.some((event) => event.type === "turn_result")).toBe(true));
    await session.close();
    expect((await records.open(session.sessionId, CWD))?.header.persona).toBe(PROFILE.name);
  });

  it("인격 훅 처리기가 하네스 훅 분배기로 불린다", async () => {
    const persona = personaRuntime();
    const { session, events } = setup({ persona });
    await session.start();
    session.send("안녕");
    await vi.waitFor(() => expect(events.some((event) => event.type === "turn_result")).toBe(true));
    expect(persona.snapshot().state.recentPrompts.length).toBe(1);
  });

  it(`${RECORD_EVERY_TURNS}턴마다 인격 기억 기록을 그 하네스 세션 id로 요청하고, 그 id로 하네스 기록을 읽을 수 있다`, async () => {
    const requested: string[] = [];
    const recorder = {
      register: vi.fn(),
      request: vi.fn(async (sessionId: string) => {
        requested.push(sessionId);
      }),
      catchUp: async () => undefined,
      current: () => ({ version: 1 as const, experiences: [], sessions: [] }),
    } satisfies MemoryRecorder;
    const { records, session, events } = setup({ persona: personaRuntime(recorder) });
    await session.start();

    for (let turn = 1; turn <= RECORD_EVERY_TURNS; turn++) {
      session.send(`입력 ${turn}`);
      await vi.waitFor(() => expect(events.filter((event) => event.type === "turn_result")).toHaveLength(turn));
    }
    await session.close();

    expect(recorder.register).toHaveBeenCalledWith(session.sessionId, CWD);
    expect(requested).toEqual([session.sessionId]);
    const entries = (await records.open(session.sessionId, CWD))?.entries ?? [];
    expect(entries.filter((entry) => entry.type === "user")).toHaveLength(RECORD_EVERY_TURNS);
    expect(entries.filter((entry) => entry.type === "assistant").map((entry) => entry.type === "assistant" && entry.text)).toContain(
      `답: 입력 ${RECORD_EVERY_TURNS}`,
    );
  });
});

describe("startMigration", () => {
  const OK = { migrated: 1, skipped: 0, failed: 0 };

  it("옮기기가 끝날 때까지 진행 중이고, 끝나면 아니다. 경고가 없으면 알림도 없다", async () => {
    let finish: () => void = () => undefined;
    const notices: string[] = [];
    const status = startMigration(
      () =>
        new Promise((resolve) => {
          finish = () => resolve(OK);
        }),
      (line) => notices.push(line),
    );
    expect(status.inProgress()).toBe(true);
    finish();
    await status.done;
    expect(status.inProgress()).toBe(false);
    expect(notices).toEqual([]);
  });

  it("파일마다 난 경고는 모아서 끝난 뒤 한 줄로 낸다", async () => {
    const notices: string[] = [];
    const status = startMigration(async (onWarning) => {
      onWarning(`${MIGRATE_FAILED_PREFIX} (s1): 깨짐`);
      onWarning(`${MIGRATE_FAILED_PREFIX} (s2): 깨짐`);
      onWarning("옮기기 표시 파일을 쓰지 못했어요: EACCES");
      expect(notices).toEqual([]);
      return { migrated: 0, skipped: 0, failed: 2 };
    }, (line) => notices.push(line));
    await status.done;
    expect(notices).toEqual(["이전 대화 2개를 옮기지 못했어요 · 옮기기 표시 파일을 쓰지 못했어요: EACCES"]);
  });

  it("실패 없이 경고가 여럿이면 첫 경고와 나머지 수를 보인다", async () => {
    const notices: string[] = [];
    const status = startMigration(async (onWarning) => {
      onWarning("경고 하나");
      onWarning("경고 둘");
      return OK;
    }, (line) => notices.push(line));
    await status.done;
    expect(notices).toEqual(["경고 하나 외 경고 1건"]);
  });

  it("옮기기가 던지면 알림 한 줄을 내고 끝난 것으로 본다", async () => {
    const notices: string[] = [];
    const status = startMigration(
      async () => {
        throw new Error("디스크 오류");
      },
      (line) => notices.push(line),
    );
    await status.done;
    expect(notices).toEqual(["이전 대화를 옮기지 못했어요: 디스크 오류"]);
    expect(status.inProgress()).toBe(false);
  });
});

describe("waitForMigrationBeforeExit", () => {
  it("옮기기가 진행 중이면 한 줄을 보이고 끝날 때까지 기다린다", async () => {
    let finish: () => void = () => undefined;
    let running = true;
    const done = new Promise<void>((resolve) => {
      finish = () => {
        running = false;
        resolve();
      };
    });
    const printed: string[] = [];
    let exited = false;
    const waiting = waitForMigrationBeforeExit({ inProgress: () => running, done }, (line) => printed.push(line)).then(() => {
      exited = true;
    });
    await vi.waitFor(() => expect(printed).toEqual(["이전 대화를 옮기는 중이에요. 끝나면 종료합니다"]));
    expect(exited).toBe(false);
    finish();
    await waiting;
    expect(exited).toBe(true);
  });

  it("끝났으면 아무것도 보이지 않는다", async () => {
    const printed: string[] = [];
    await waitForMigrationBeforeExit({ inProgress: () => false, done: Promise.resolve() }, (line) => printed.push(line));
    expect(printed).toEqual([]);
  });
});

describe("lateBoundUiPrompts", () => {
  it("묶기 전에 부르면 준비되지 않았다는 문구로 거절한다", async () => {
    const prompts = lateBoundUiPrompts();
    await expect(
      prompts.prompter({ toolName: "Bash", summary: "ls" }),
    ).rejects.toThrow(UI_NOT_READY_MESSAGE);
    await expect(prompts.asker({ questions: [] })).rejects.toThrow(
      UI_NOT_READY_MESSAGE,
    );
  });

  it("묶은 뒤에는 묶은 화면의 prompter·asker로 넘긴다", async () => {
    const prompter = vi.fn<PermissionPrompter>(async () => "allow");
    const asker = vi.fn<UserQuestionPrompter>(async () => ({ "질문": "답" }));
    const prompts = lateBoundUiPrompts();
    prompts.bind({ prompter, asker });
    const request: PermissionRequest = { toolName: "Bash", summary: "ls" };
    const question: UserQuestionRequest = { questions: [] };
    expect(await prompts.prompter(request)).toBe("allow");
    expect(prompter).toHaveBeenCalledWith(request);
    expect(await prompts.asker(question)).toEqual({ "질문": "답" });
    expect(asker).toHaveBeenCalledWith(question);
  });
});
