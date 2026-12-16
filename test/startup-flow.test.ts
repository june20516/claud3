import { mkdir, mkdtemp, readFile, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { projectSettingFiles } from "../src/harness/config/resolve.js";
import type { UserQuestion, UserQuestionPrompter } from "../src/harness/prompts.js";
import { createRecordStore } from "../src/harness/record/store.js";
import { createHarnessStore, type HarnessStore } from "../src/harness/store/store.js";
import type { ImportFlowDeps } from "../src/importFlow.js";
import {
  HARNESS_EMPTY_NOTICE,
  TRUST_QUESTION,
  countGlobalRules,
  globalRulesQuestion,
  runStartupFlow,
  type StartupFlowDeps,
} from "../src/startupFlow.js";
import { fakeSource, memorySettings, put, skillEntry, type FakeSource } from "./importFakes.js";

let root: string;
let configDir: string;
let project: string;
let store: HarnessStore;
let source: FakeSource;
let printed: string[];
let notified: string[];

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "startup-flow-")));
  configDir = join(root, "app");
  project = join(root, "project");
  await mkdir(project, { recursive: true });
  store = createHarnessStore({ configDir, onWarning: () => undefined });
  source = fakeSource("fake", join(root, "home", ".fake"));
  printed = [];
  notified = [];
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** 대본대로 답하는 가짜 질문 창. undefined는 취소, 대본이 다 떨어지면 던진다 */
function scriptedAsk(answers: (string | undefined)[]): { ask: UserQuestionPrompter; asked: UserQuestion[] } {
  const queue = [...answers];
  const asked: UserQuestion[] = [];
  const ask: UserQuestionPrompter = async (request) => {
    const question = request.questions[0];
    if (question === undefined) throw new Error("질문이 없습니다");
    asked.push(question);
    if (queue.length === 0) throw new Error(`대본에 없는 질문: ${question.question}`);
    const answer = queue.shift();
    return answer === undefined ? undefined : { [question.question]: answer };
  };
  return { ask, asked };
}

function io(answers: (string | undefined)[]) {
  const scripted = scriptedAsk(answers);
  return { ...scripted, io: { ask: scripted.ask, print: (text: string) => printed.push(text), signal: new AbortController().signal } };
}

function importDeps(): ImportFlowDeps {
  return {
    store,
    sources: [source],
    appSettings: memorySettings(),
    homeDir: join(root, "home"),
    model: undefined,
    records: createRecordStore({ configDir, onWarning: () => undefined }),
    configDir,
    cwd: project,
    onWarning: () => undefined,
  };
}

function deps(overrides: Partial<StartupFlowDeps> = {}): StartupFlowDeps {
  return {
    store,
    cwd: project,
    interactive: true,
    importDeps: importDeps(),
    listProjectSettingFiles: async (projectRoot) => [join(projectRoot, ".mcp.json")],
    globalRuleCount: async () => 3,
    notify: (line) => notified.push(line),
    ...overrides,
  };
}

async function addSkillToSource(name = "lint"): Promise<void> {
  const dir = join(root, "home", ".fake", "skills", name);
  await put(join(dir, "SKILL.md"), `# ${name}\n`);
  source.entries.push(await skillEntry(dir, name));
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

const questionTexts = (asked: UserQuestion[]) => asked.map((question) => question.question);

describe("runStartupFlow 첫 실행", () => {
  it("TTY면 가져오기 흐름을 먼저 열고, 그다음 신뢰·전역 적용 질문을 묻는다", async () => {
    await addSkillToSource();
    const { io: flowIo, asked } = io(["모두 가져오기", "신뢰", "적용하지 않음"]);

    await runStartupFlow(flowIo, deps());

    expect(questionTexts(asked)).toEqual([
      "가져올 설정 1개를 어떻게 할까요?",
      TRUST_QUESTION,
      globalRulesQuestion(3),
    ]);
    expect(asked[1]?.options.map((option) => option.label)).toEqual(["신뢰", "신뢰하지 않음"]);
    expect(asked[2]?.options.map((option) => option.label)).toEqual(["적용", "적용하지 않음"]);
    expect(printed).toContain("가져옴 1 · 건너뜀 0 · 실패 0");
    // 신뢰 질문 앞에 읽을 파일 목록을 보인다
    expect(printed).toContain("  .mcp.json");
    expect(printed).not.toContain(HARNESS_EMPTY_NOTICE);
    expect(await store.readProject(project)).toMatchObject({ trusted: true, applyGlobal: false });
    expect(await exists(join(configDir, "harness", "skills", "lint", "SKILL.md"))).toBe(true);
  });

  it("가져오기 질문을 닫으면(Esc) sources.json을 빈 객체로 만들고 안내를 한 번 낸다. 다음 시작은 첫 실행이 아니다", async () => {
    await addSkillToSource();
    const first = io([undefined, undefined]);

    await runStartupFlow(first.io, deps());

    expect(questionTexts(first.asked)).toEqual(["가져올 설정 1개를 어떻게 할까요?", TRUST_QUESTION]);
    expect(printed.filter((line) => line === HARNESS_EMPTY_NOTICE)).toHaveLength(1);
    expect(JSON.parse(await readFile(join(configDir, "harness", "sources.json"), "utf8"))).toEqual({ items: {} });
    // 신뢰 질문도 닫았으면 저장하지 않아 다음에 다시 묻는다
    expect(await exists(join(configDir, "projects"))).toBe(false);

    printed = [];
    const second = io(["신뢰하지 않음", "적용"]);
    await runStartupFlow(second.io, deps());
    expect(questionTexts(second.asked)).toEqual([TRUST_QUESTION, globalRulesQuestion(3)]);
    expect(printed).not.toContain(HARNESS_EMPTY_NOTICE);
    // 첫 실행이 아니면 백그라운드로 바뀐 것을 확인해 알림으로 낸다
    await vi.waitFor(() => expect(notified).toEqual(["가져올 설정 1개가 바뀌었습니다 — /import"]));
  });

  it("건너뛰어도 sources.json을 만들고 안내를 낸다", async () => {
    await addSkillToSource();
    const { io: flowIo } = io(["건너뛰기", "신뢰", "적용"]);

    await runStartupFlow(flowIo, deps());

    expect(printed.filter((line) => line === HARNESS_EMPTY_NOTICE)).toHaveLength(1);
    expect(await exists(join(configDir, "harness", "sources.json"))).toBe(true);
  });

  it("가져오기가 던져도 이유를 한 줄로 내고 sources.json을 만든 뒤 질문을 이어 간다", async () => {
    const broken: ImportFlowDeps = { ...importDeps(), sources: [] };
    broken.store = { ...store, readSources: async () => Promise.reject(new Error("깨짐")) };
    const { io: flowIo, asked } = io(["신뢰", "적용"]);

    await runStartupFlow(flowIo, deps({ importDeps: broken }));

    expect(printed).toContain("가져오기를 마치지 못했습니다: 깨짐");
    expect(await exists(join(configDir, "harness", "sources.json"))).toBe(true);
    expect(questionTexts(asked)).toEqual([TRUST_QUESTION, globalRulesQuestion(3)]);
  });

  it("abort 뒤에 늦게 끝난 가져오기는 결과 줄·비어 있음 안내를 내지 않는다", async () => {
    await addSkillToSource();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const listItems = source.listItems.bind(source);
    source.listItems = async () => {
      await gate;
      return listItems();
    };
    const controller = new AbortController();
    const flowIo = { ask: scriptedAsk([]).ask, print: (text: string) => printed.push(text), signal: controller.signal };

    await Promise.all([runStartupFlow(flowIo, deps()), Promise.resolve().then(() => controller.abort())]);
    release();
    await vi.waitFor(async () => expect(await exists(join(configDir, "harness", "sources.json"))).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(printed).toEqual([]);
  });

  it("TTY가 아니면 아무것도 묻지 않고 저장하지 않는다", async () => {
    await addSkillToSource();
    const { io: flowIo, asked } = io([]);

    await runStartupFlow(flowIo, deps({ interactive: false }));

    expect(asked).toEqual([]);
    expect(await exists(join(configDir, "harness", "sources.json"))).toBe(false);
    expect(await exists(join(configDir, "projects"))).toBe(false);
    expect(printed).toEqual([]);
  });
});

describe("runStartupFlow 처음 여는 프로젝트", () => {
  beforeEach(async () => {
    // 첫 실행이 아니게
    await store.writeSources({ items: {} });
  });

  it("읽을 프로젝트 설정 파일이 없으면 신뢰를 묻지 않고 false로 저장한다", async () => {
    const { io: flowIo, asked } = io(["적용"]);

    await runStartupFlow(flowIo, deps({ listProjectSettingFiles: async () => [] }));

    expect(questionTexts(asked)).toEqual([globalRulesQuestion(3)]);
    expect(await store.readProject(project)).toMatchObject({ trusted: false, applyGlobal: true });
  });

  it("newProjects가 apply면 전역 적용을 묻지 않는다", async () => {
    await store.writePermissions({ allow: [], ask: [], deny: [], newProjects: "apply" });
    const { io: flowIo, asked } = io(["신뢰"]);

    await runStartupFlow(flowIo, deps());

    expect(questionTexts(asked)).toEqual([TRUST_QUESTION]);
    expect(await store.readProject(project)).toMatchObject({ trusted: true, applyGlobal: null });
  });

  it("이미 답한 프로젝트는 묻지 않는다", async () => {
    await store.writeProject(project, { trusted: false, applyGlobal: true, permissions: { allow: [], ask: [], deny: [] } });
    const { io: flowIo, asked } = io([]);

    await runStartupFlow(flowIo, deps());

    expect(asked).toEqual([]);
  });

  it("TTY가 아니면 묻지 않고 저장하지 않는다(파일이 없어도 false를 쓰지 않는다)", async () => {
    const { io: flowIo, asked } = io([]);

    await runStartupFlow(flowIo, deps({ interactive: false, listProjectSettingFiles: async () => [] }));

    expect(asked).toEqual([]);
    expect(await exists(join(configDir, "projects"))).toBe(false);
  });

  it("프로젝트 설정 키는 cwd가 아니라 git 루트다", async () => {
    await mkdir(join(project, ".git"));
    const sub = join(project, "packages", "a");
    await mkdir(sub, { recursive: true });
    const seenRoots: string[] = [];
    const { io: flowIo } = io(["신뢰", "적용"]);

    await runStartupFlow(
      flowIo,
      deps({
        cwd: sub,
        listProjectSettingFiles: async (projectRoot) => {
          seenRoots.push(projectRoot);
          return [join(projectRoot, ".mcp.json")];
        },
      }),
    );

    expect(seenRoots).toEqual([project]);
    expect(await store.readProject(project)).toMatchObject({ trusted: true, applyGlobal: true });
    expect(await store.readProject(sub)).toMatchObject({ trusted: null });
  });

  it("신뢰만 정해지지 않았으면 신뢰만 묻는다", async () => {
    await store.writeProject(project, { trusted: null, applyGlobal: false, permissions: { allow: [], ask: [], deny: [] } });
    const { io: flowIo, asked } = io(["신뢰"]);

    await runStartupFlow(flowIo, deps());

    expect(questionTexts(asked)).toEqual([TRUST_QUESTION]);
    expect(await store.readProject(project)).toMatchObject({ trusted: true, applyGlobal: false });
  });

  it("전역 적용만 정해지지 않았으면 전역 적용만 묻는다", async () => {
    await store.writeProject(project, { trusted: true, applyGlobal: null, permissions: { allow: [], ask: [], deny: [] } });
    const { io: flowIo, asked } = io(["적용"]);

    await runStartupFlow(flowIo, deps());

    expect(questionTexts(asked)).toEqual([globalRulesQuestion(3)]);
  });

  it("읽기에 실패하면 질문을 마치지 못했다고, 저장에 실패하면 저장하지 못했다고 알린다", async () => {
    const reading = io([]);
    await runStartupFlow(
      reading.io,
      deps({
        listProjectSettingFiles: async () => {
          throw new Error("읽기 오류");
        },
      }),
    );
    expect(printed).toEqual(["처음 여는 프로젝트 질문을 마치지 못했습니다: 읽기 오류"]);

    printed = [];
    const saving = io(["신뢰"]);
    const failingStore: HarnessStore = {
      ...store,
      updateProject: async () => Promise.reject(new Error("쓰기 오류")),
    };
    await runStartupFlow(saving.io, deps({ store: failingStore }));
    expect(printed).toContain("프로젝트 설정을 저장하지 못했습니다: 쓰기 오류");
  });

  it("abort되면 걸려 있는 단계를 기다리지 않고 그때까지의 상태로 끝낸다", async () => {
    const controller = new AbortController();
    const flowIo = { ask: scriptedAsk([]).ask, print: (text: string) => printed.push(text), signal: controller.signal };
    const running = runStartupFlow(flowIo, deps({ listProjectSettingFiles: () => new Promise<string[]>(() => undefined) }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    controller.abort();
    await running;
    expect(await store.readProject(project)).toMatchObject({ trusted: null });
  });

  it("abort 뒤에 늦게 끝난 파일 목록은 출력하지 않는다", async () => {
    let release: (files: string[]) => void = () => undefined;
    const controller = new AbortController();
    const flowIo = { ask: scriptedAsk([]).ask, print: (text: string) => printed.push(text), signal: controller.signal };
    const running = runStartupFlow(
      flowIo,
      deps({
        listProjectSettingFiles: () =>
          new Promise<string[]>((resolve) => {
            release = resolve;
          }),
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    controller.abort();
    await running;
    release([join(project, ".mcp.json")]);
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(printed).toEqual([]);
    expect(await store.readProject(project)).toMatchObject({ trusted: null });
  });

  it("바뀐 것이 없으면 알림을 내지 않는다", async () => {
    const { io: flowIo } = io([]);
    await store.writeProject(project, { trusted: false, applyGlobal: true, permissions: { allow: [], ask: [], deny: [] } });

    await runStartupFlow(flowIo, deps());
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(notified).toEqual([]);
  });
});

describe("projectSettingFiles", () => {
  it("구성 해석이 신뢰한 프로젝트에서 읽는 파일 중 있는 것만 돌려준다", async () => {
    await put(join(project, ".mcp.json"), "{}");
    await put(join(project, ".claude", "settings.local.json"), "{}");
    await put(join(project, ".claude", "skills", "x", "SKILL.md"), "# x\n");
    // 빈 스킬 폴더는 읽을 것이 없다
    await mkdir(join(project, ".agents", "skills"), { recursive: true });

    expect(await projectSettingFiles(project)).toEqual([
      join(project, ".claude", "skills"),
      join(project, ".mcp.json"),
      join(project, ".claude", "settings.local.json"),
    ]);
  });

  it("아무것도 없으면 빈 목록", async () => {
    expect(await projectSettingFiles(project)).toEqual([]);
  });
});

describe("countGlobalRules", () => {
  it("전역 permissions.json의 allow·ask·deny 수를 더한다", async () => {
    expect(await countGlobalRules(store)).toBe(0);
    await store.writePermissions({ allow: ["Bash(ls *)", "Read"], ask: ["Edit"], deny: ["Bash(rm *)"], newProjects: "ask" });
    expect(await countGlobalRules(store)).toBe(4);
  });
});
