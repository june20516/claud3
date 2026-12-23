// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ManageWindow } from "../src/gui/renderer/manage/ManageWindow.js";
import { setLanguage, t } from "../src/gui/renderer/messages.js";
import type {
  AppApi,
  MainToRenderer,
  ManageState,
  SkillFileDoc,
  SkillList,
  SkillRow,
  TextSaveResult,
} from "../src/gui/shared/ipc.js";
import { SHORTCUT_ACTIONS, effectiveShortcuts } from "../src/gui/shared/shortcuts.js";

afterEach(() => {
  cleanup();
  setLanguage("ko");
});

function baseState(): ManageState {
  const table = effectiveShortcuts();
  return {
    section: "harness:skills",
    keys: { api: { registered: true }, admin: { registered: false } },
    general: {
      permissionMode: "default", showThinking: true, theme: "system", uiLanguage: "system",
      rulebookNames: ["AGENTS.md"], holidays: [],
    },
    prices: [],
    startingCredit: { usd: 0 },
    sync: { state: "disabled" },
    shortcuts: SHORTCUT_ACTIONS.map((spec) => ({
      action: spec.action, key: table[spec.action], defaultKey: spec.defaultKey, fixed: spec.fixed,
    })),
    importPending: 0,
  };
}

const REVIEW: SkillRow = { id: "/s/review", name: "review", description: "검토", origin: "app", enabled: true, shadowed: false };
const NOTES: SkillRow = { id: "/s/notes", name: "notes", description: "", origin: "app", enabled: false, shadowed: false };
const TDD: SkillRow = {
  id: "/v/tdd", name: "tdd", description: "테스트 먼저", origin: "plugin", plugin: "super", enabled: true, shadowed: false,
};
const DEPLOY: SkillRow = { id: "/w/a/deploy", name: "deploy", description: "배포", origin: "project", enabled: true, shadowed: true };

const PROJECTS = [{ path: "/w/a", label: "a" }, { path: "/w/b", label: "b" }];
const listOf = (skills: SkillRow[], over: Partial<Exclude<SkillList, { error: "read" }>> = {}): SkillList => ({
  projects: PROJECTS, selected: "/w/a", projectTrusted: true, skills, ...over,
});

const TEXTS: Record<string, string> = {
  "SKILL.md": "---\nname: review\ndescription: 검토\n---\n# 본문 제목",
  "guide.md": "# 안내",
  "run.sh": "echo 1",
};

type Fake = AppApi & { emit(message: MainToRenderer): void };

function fakeApi(over: Partial<AppApi>): Fake {
  const listeners = new Set<(message: MainToRenderer) => void>();
  const emit = (message: MainToRenderer) => {
    for (const listener of listeners) listener(message);
  };
  const api: Partial<Fake> = {
    on: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    ready: vi.fn(async () => emit({ channel: "manage:state", state: baseState() })),
    setManageSection: vi.fn(async () => undefined),
    setManageDirty: vi.fn(async () => undefined),
    closeManage: vi.fn(async () => undefined),
    skillList: vi.fn(async () => listOf([REVIEW, NOTES, TDD, DEPLOY])),
    skillFiles: vi.fn(async () => ({ files: Object.keys(TEXTS), more: 0 })),
    readSkillFile: vi.fn(async (_id: string, file: string): Promise<SkillFileDoc> => ({ text: TEXTS[file] ?? "", version: `v:${file}` })),
    saveSkillFile: vi.fn(async (): Promise<TextSaveResult> => ({ ok: true, version: "v2" })),
    setSkillEnabled: vi.fn(async () => true),
    createSkill: vi.fn(async () => ({ ok: true as const, id: "/s/fresh" })),
    deleteSkill: vi.fn(async () => true),
    revealSkill: vi.fn(async () => true),
    emit,
    ...over,
  };
  return api as Fake;
}

async function renderWindow(over: Partial<AppApi> = {}): Promise<Fake> {
  const api = fakeApi(over);
  render(<ManageWindow api={api} />);
  await act(async () => {});
  return api;
}

async function click(element: HTMLElement): Promise<void> {
  await act(async () => {
    fireEvent.click(element);
  });
}

const button = (name: string | RegExp): HTMLElement => screen.getByRole("button", { name });
const group = (name: string): HTMLElement => screen.getByRole("list", { name });
const openButton = (name: string): HTMLElement => button(t("skillOpen", { name }));
const toggle = (name: string): HTMLElement => screen.getByRole("switch", { name: t("skillToggle", { name }) });
const editor = (file: string): HTMLTextAreaElement => screen.getByRole("textbox", { name: t("skillEditorLabel", { file }) });
const filePicker = (): HTMLSelectElement => screen.getByRole("combobox", { name: t("skillFile") });
const leaveSheet = (): HTMLElement => screen.getByRole("alertdialog", { name: t("manageUnsaved") });

async function type(file: string, text: string): Promise<void> {
  await act(async () => {
    fireEvent.change(editor(file), { target: { value: text } });
  });
}

async function pickFile(file: string): Promise<void> {
  await act(async () => {
    fireEvent.change(filePicker(), { target: { value: file } });
  });
}

async function openSkill(name: string, over: Partial<AppApi> = {}): Promise<Fake> {
  const api = await renderWindow(over);
  await click(openButton(name));
  return api;
}

/** 끝을 밖에서 정하는 응답들 */
function deferred<T>() {
  const finishers: ((value: T) => void)[] = [];
  return {
    next: () => new Promise<T>((resolve) => finishers.push(resolve)),
    finish: (value: T) => finishers.shift()?.(value),
  };
}

describe("스킬 목록", () => {
  it("앱·플러그인·프로젝트로 묶고 설명·출처·꺼짐·가려짐을 보인다. 프로젝트 스킬은 스위치가 없다", async () => {
    await renderWindow();
    const app = within(group(t("skillGroupApp"))).getAllByRole("listitem");
    expect(app.map((row) => within(row).getByRole("switch").getAttribute("aria-checked"))).toEqual(["true", "false"]);
    expect(within(app[1]!).getByText(t("skillNoDescription"))).toBeTruthy();
    expect(within(group(t("skillGroupPlugin"))).getByText("super")).toBeTruthy();
    const project = group(t("skillGroupProject"));
    expect(within(project).getByText(t("skillShadowed"))).toBeTruthy();
    expect(within(project).queryByRole("switch")).toBeNull();
  });

  it("앱 스킬이 없으면 '스킬 없음', 플러그인 스킬이 없으면 그 묶음을 보이지 않는다", async () => {
    await renderWindow({ skillList: vi.fn(async () => listOf([DEPLOY])) });
    expect(screen.getByText(t("skillEmpty"))).toBeTruthy();
    expect(screen.queryByText(t("skillGroupPlugin"))).toBeNull();
  });

  it("신뢰하지 않은 프로젝트와 최근 프로젝트 없음을 알린다", async () => {
    await renderWindow({ skillList: vi.fn(async () => listOf([], { projectTrusted: false })) });
    expect(screen.getByText(t("skillUntrusted"))).toBeTruthy();
    cleanup();
    await renderWindow({ skillList: vi.fn(async (): Promise<SkillList> => ({ projects: [], skills: [] })) });
    expect(screen.getByText(t("rulebookNoProjects"))).toBeTruthy();
  });

  it("프로젝트를 바꾸면 그 목록을 읽고, 오는 동안 옛 프로젝트의 스킬은 숨긴다. 상세에서 돌아와도 고른 프로젝트", async () => {
    const lists = deferred<SkillList>();
    const skillList = vi.fn(async (): Promise<SkillList> => listOf([DEPLOY]));
    const api = await renderWindow({ skillList });
    skillList.mockImplementation(lists.next);
    await act(async () => {
      fireEvent.change(screen.getByRole("combobox", { name: t("rulebookProject") }), { target: { value: "/w/b" } });
    });
    expect(api.skillList).toHaveBeenLastCalledWith("/w/b");
    expect(screen.queryByText("deploy")).toBeNull();
    await act(async () => lists.finish(listOf([REVIEW], { selected: "/w/b" })));
    skillList.mockImplementation(async () => listOf([REVIEW], { selected: "/w/b" }));
    await click(openButton("review"));
    await click(button(t("skillBack")));
    expect(api.skillList).toHaveBeenLastCalledWith("/w/b");
  });

  it("목록 실패면 '목록을 읽지 못함'과 다시 시도", async () => {
    const skillList = vi.fn(async (): Promise<SkillList> => ({ error: "read" }));
    await renderWindow({ skillList });
    expect(screen.getByText(t("rulebookFilesFailed"))).toBeTruthy();
    skillList.mockImplementation(async () => listOf([REVIEW]));
    await click(button(t("rulebookRetry")));
    expect(openButton("review")).toBeTruthy();
  });
});

describe("켜기·끄기", () => {
  it("누르면 바로 바뀌고, 저장한 뒤 목록을 다시 읽는다", async () => {
    const results = deferred<boolean>();
    const api = await renderWindow({ setSkillEnabled: vi.fn(results.next) });
    await click(toggle("review"));
    expect(api.setSkillEnabled).toHaveBeenCalledWith("/s/review", false);
    expect(toggle("review").getAttribute("aria-checked")).toBe("false");
    vi.mocked(api.skillList).mockResolvedValue(listOf([{ ...REVIEW, enabled: false }]));
    await act(async () => results.finish(true));
    expect(api.skillList).toHaveBeenCalledTimes(2);
    expect(toggle("review").getAttribute("aria-checked")).toBe("false");
  });

  it("실패하면 되돌리고 그 줄에 '저장 실패'", async () => {
    await renderWindow({ setSkillEnabled: vi.fn(async () => false) });
    await click(toggle("review"));
    expect(toggle("review").getAttribute("aria-checked")).toBe("true");
    const rows = within(group(t("skillGroupApp"))).getAllByRole("listitem");
    expect(within(rows[0]!).getByText(t("manageFailed"))).toBeTruthy();
    expect(within(rows[1]!).queryByText(t("manageFailed"))).toBeNull();
  });
});

describe("스킬 상세", () => {
  it("SKILL.md부터 열고, 저장하면 그 파일로 보낸다. 앞머리 이름을 바꾸면 제목도 바뀐다", async () => {
    const api = await openSkill("review");
    expect(filePicker().value).toBe("SKILL.md");
    expect(editor("SKILL.md").value).toBe(TEXTS["SKILL.md"]);
    await type("SKILL.md", "---\nname: renamed\n---\n");
    await click(button(new RegExp(`^${t("manageSave")}`)));
    expect(api.saveSkillFile).toHaveBeenCalledWith("/s/review", "SKILL.md", "---\nname: renamed\n---\n", "v:SKILL.md", false);
    expect(screen.getByRole("heading", { name: "renamed" })).toBeTruthy();
    expect(screen.getByText(t("rulebookSaved"))).toBeTruthy();
  });

  it("미리보기는 .md 파일만, SKILL.md는 앞머리를 뺀 본문", async () => {
    await openSkill("review");
    await click(screen.getByRole("radio", { name: t("rulebookPreview") }));
    expect(screen.getByRole("heading", { name: "본문 제목" })).toBeTruthy();
    expect(screen.queryByText(/description:/)).toBeNull();
    await pickFile("run.sh");
    expect(screen.queryByRole("radio", { name: t("rulebookPreview") })).toBeNull();
  });

  it("플러그인·프로젝트 스킬은 읽기 전용: 저장·지우기 없음, ⌘S 무시", async () => {
    const api = await openSkill("tdd");
    expect(screen.getByText(t("skillReadOnly"))).toBeTruthy();
    expect(editor("SKILL.md").readOnly).toBe(true);
    expect(screen.queryByRole("button", { name: new RegExp(`^${t("manageSave")}`) })).toBeNull();
    expect(screen.queryByRole("button", { name: t("skillDelete") })).toBeNull();
    await act(async () => {
      fireEvent.keyDown(window, { key: "s", code: "KeyS", metaKey: true });
    });
    expect(api.saveSkillFile).not.toHaveBeenCalled();
  });

  it("읽지 못하면 다시 시도, 글이 아니거나 크면 이유만. 다른 파일은 고를 수 있다", async () => {
    const read = vi.fn(async (_id: string, file: string): Promise<SkillFileDoc> => {
      if (file === "SKILL.md") return { error: "read" };
      return { error: file === "run.sh" ? "binary" : "tooLarge" };
    });
    await openSkill("review", { readSkillFile: read });
    expect(screen.getByText(t("skillFileReadFailed"))).toBeTruthy();
    expect(button(t("rulebookRetry"))).toBeTruthy();
    await pickFile("run.sh");
    expect(screen.getByText(t("textBinary"))).toBeTruthy();
    expect(screen.queryByRole("button", { name: t("rulebookRetry") })).toBeNull();
    await pickFile("guide.md");
    expect(screen.getByText(t("textTooLarge"))).toBeTruthy();
  });

  it("파일 목록을 읽지 못하면 다시 시도, 다 보이지 못한 수를 알린다", async () => {
    const skillFiles = vi.fn(async (): Promise<{ files: string[]; more: number } | { error: "read" }> => ({ error: "read" }));
    await openSkill("review", { skillFiles });
    expect(screen.getByText(t("skillFileReadFailed"))).toBeTruthy();
    skillFiles.mockImplementation(async () => ({ files: ["SKILL.md"], more: 3 }));
    await click(button(t("rulebookRetry")));
    expect(screen.getByText(t("skillMoreFiles", { count: 3 }))).toBeTruthy();
  });

  it("폴더 열기는 위치만 보이게 부르고, 실패하면 '열지 못함'", async () => {
    const api = await openSkill("review", { revealSkill: vi.fn(async () => false) });
    await click(button(t("skillReveal")));
    expect(api.revealSkill).toHaveBeenCalledWith("/s/review");
    expect(screen.getByText(t("rulebookOpenFailed"))).toBeTruthy();
  });
});

describe("저장 안 한 편집", () => {
  it("다른 파일 고르기: 취소는 머물고, 버리기는 옛 글 없이 새 파일을 연다", async () => {
    const api = await openSkill("review");
    await type("SKILL.md", "고침");
    await pickFile("guide.md");
    expect(filePicker().value).toBe("SKILL.md");
    await click(within(leaveSheet()).getByRole("button", { name: t("manageCancel") }));
    expect(editor("SKILL.md").value).toBe("고침");
    await pickFile("guide.md");
    await click(within(leaveSheet()).getByRole("button", { name: t("manageDiscard") }));
    expect(filePicker().value).toBe("guide.md");
    expect(editor("guide.md").value).toBe("# 안내");
    expect(api.setManageDirty).toHaveBeenLastCalledWith(false);
    await type("guide.md", "# 새 안내");
    await click(button(new RegExp(`^${t("manageSave")}`)));
    expect(api.saveSkillFile).toHaveBeenCalledTimes(1);
    expect(api.saveSkillFile).toHaveBeenCalledWith("/s/review", "guide.md", "# 새 안내", "v:guide.md", false);
  });

  it("뒤로: 시트의 저장이 성공하면 목록으로, 충돌이면 머문다", async () => {
    const save = vi.fn(async (): Promise<TextSaveResult> => ({ ok: false, reason: "conflict" }));
    await openSkill("review", { saveSkillFile: save });
    await type("SKILL.md", "고침");
    await click(button(t("skillBack")));
    await click(within(leaveSheet()).getByRole("button", { name: t("manageSave") }));
    const conflict = screen.getByRole("alertdialog", { name: t("rulebookConflict") });
    await click(within(conflict).getByRole("button", { name: t("manageCancel") }));
    expect(editor("SKILL.md").value).toBe("고침");
    save.mockImplementation(async () => ({ ok: true, version: "v2" }));
    await click(button(t("skillBack")));
    await click(within(leaveSheet()).getByRole("button", { name: t("manageSave") }));
    expect(group(t("skillGroupApp"))).toBeTruthy();
  });

  it("고친 것이 없으면 묻지 않는다", async () => {
    await openSkill("review");
    await pickFile("run.sh");
    await click(button(t("skillBack")));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(group(t("skillGroupApp"))).toBeTruthy();
  });

  it("늦게 온 옛 파일의 읽기 응답은 지금 파일을 바꾸지 않는다", async () => {
    const slow = deferred<SkillFileDoc>();
    const read = vi.fn((_id: string, file: string): Promise<SkillFileDoc> =>
      file === "SKILL.md" ? slow.next() : Promise.resolve({ text: "# 안내", version: "g" }));
    await openSkill("review", { readSkillFile: read });
    await pickFile("guide.md");
    await act(async () => slow.finish({ text: "늦은 글", version: "s" }));
    expect(editor("guide.md").value).toBe("# 안내");
  });

  it("저장 중에 버리고 옮기면 늦은 저장 응답은 제목만 바꾸고 지금 파일의 상태는 바꾸지 않는다", async () => {
    const saves = deferred<TextSaveResult>();
    const api = await openSkill("review", { saveSkillFile: vi.fn(saves.next) });
    await type("SKILL.md", "---\nname: late\n---\n");
    await click(button(new RegExp(`^${t("manageSave")}`)));
    await pickFile("guide.md");
    await click(within(leaveSheet()).getByRole("button", { name: t("manageDiscard") }));
    await type("guide.md", "# 고친 안내");
    await act(async () => saves.finish({ ok: true, version: "늦음" }));
    expect(screen.getByRole("heading", { name: "late" })).toBeTruthy();
    expect(screen.getByText(t("rulebookUnsaved"))).toBeTruthy();
    expect(api.setManageDirty).toHaveBeenLastCalledWith(true);
    await click(button(new RegExp(`^${t("manageSave")}`)));
    expect(api.saveSkillFile).toHaveBeenLastCalledWith("/s/review", "guide.md", "# 고친 안내", "v:guide.md", false);
  });
});

describe("늦은 저장과 화면 옮기기", () => {
  it("다른 스킬 상세로 옮긴 뒤 온 저장 응답은 그 제목을 바꾸지 않는다", async () => {
    const saves = deferred<TextSaveResult>();
    await openSkill("review", { saveSkillFile: vi.fn(saves.next) });
    await type("SKILL.md", "---\nname: late\n---\n");
    await click(button(new RegExp(`^${t("manageSave")}`)));
    await click(button(t("skillBack")));
    await click(within(leaveSheet()).getByRole("button", { name: t("manageDiscard") }));
    await click(openButton("notes"));
    await act(async () => saves.finish({ ok: true, version: "늦음" }));
    expect(screen.getByRole("heading", { name: "notes" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "late" })).toBeNull();
  });
});

describe("줄바꿈", () => {
  const CRLF = "---\r\nname: review\r\n---\r\n본문\r\n";

  async function openText(text: string): Promise<Fake> {
    return openSkill("review", { readSkillFile: vi.fn(async () => ({ text, version: "v0" })) });
  }
  const save = () => click(button(new RegExp(`^${t("manageSave")}`)));

  it("모두 CRLF면 고치지 않은 동안 저장 안 됨이 아니고, 저장할 때 CRLF로 되돌린다", async () => {
    const api = await openText(CRLF);
    expect(screen.queryByText(t("rulebookUnsaved"))).toBeNull();
    const lf = CRLF.replaceAll("\r\n", "\n");
    await type("SKILL.md", `${lf}한 줄\n`);
    await type("SKILL.md", lf);
    expect(screen.queryByText(t("rulebookUnsaved"))).toBeNull();
    await type("SKILL.md", `${lf}한 줄\n`);
    await save();
    expect(api.saveSkillFile).toHaveBeenLastCalledWith("/s/review", "SKILL.md", `${CRLF}한 줄\r\n`, "v0", false);
    expect(screen.queryByText(t("rulebookUnsaved"))).toBeNull();
    expect(screen.getByText(t("rulebookSaved"))).toBeTruthy();
  });

  it("섞여 있으면 읽은 그대로 두고 편집칸의 글을 보낸다", async () => {
    const api = await openText("a\r\nb\nc");
    expect(screen.queryByText(t("rulebookUnsaved"))).toBeNull();
    await save();
    expect(api.saveSkillFile).toHaveBeenLastCalledWith("/s/review", "SKILL.md", "a\r\nb\nc", "v0", false);
    await type("SKILL.md", "a\nb\nc\nd");
    await save();
    expect(api.saveSkillFile).toHaveBeenLastCalledWith("/s/review", "SKILL.md", "a\nb\nc\nd", "v2", false);
  });
});

describe("새 스킬", () => {
  const sheet = (): HTMLElement => screen.getByRole("dialog", { name: t("skillNew") });
  const createButton = (): HTMLButtonElement => within(sheet()).getByRole("button", { name: t("skillCreate") });

  async function fill(name: string, description: string): Promise<void> {
    await act(async () => {
      fireEvent.change(within(sheet()).getByRole("textbox", { name: t("skillName") }), { target: { value: name } });
      fireEvent.change(within(sheet()).getByRole("textbox", { name: t("skillDescription") }), { target: { value: description } });
    });
  }

  it("만들면 바로 상세로 간다", async () => {
    const api = await renderWindow();
    await click(button(t("skillNew")));
    expect(createButton().disabled).toBe(true);
    await fill("fresh", "새 설명");
    await click(createButton());
    expect(api.createSkill).toHaveBeenCalledWith("fresh", "새 설명");
    expect(api.skillFiles).toHaveBeenCalledWith("/s/fresh");
    expect(screen.getByRole("heading", { name: "fresh" })).toBeTruthy();
    expect(editor("SKILL.md").readOnly).toBe(false);
  });

  it("이름 규칙이 틀리면 부르지 않고 알리고, 겹침·쓰기 실패도 시트에 알린다", async () => {
    const create = vi.fn(async () => ({ ok: false as const, reason: "exists" as "exists" | "write" }));
    await renderWindow({ createSkill: create });
    await click(button(t("skillNew")));
    await fill("Bad Name", "설명");
    await click(createButton());
    expect(create).not.toHaveBeenCalled();
    expect(within(sheet()).getByText(t("skillNameInvalid"))).toBeTruthy();
    await fill("good", " ---\n");
    await click(createButton());
    expect(create).not.toHaveBeenCalled();
    expect(within(sheet()).getByText(t("skillDescriptionInvalid"))).toBeTruthy();
    expect(within(sheet()).queryByText(t("skillNameInvalid"))).toBeNull();
    await fill("good", "설명");
    expect(within(sheet()).queryByText(t("skillDescriptionInvalid"))).toBeNull();
    expect(within(sheet()).queryByText(t("skillNameInvalid"))).toBeNull();
    await click(createButton());
    expect(within(sheet()).getByText(t("skillExists"))).toBeTruthy();
    create.mockImplementation(async () => ({ ok: false, reason: "write" }));
    await click(createButton());
    expect(within(sheet()).getByText(t("manageFailed"))).toBeTruthy();
    await click(within(sheet()).getByRole("button", { name: t("manageCancel") }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("지우기", () => {
  it("확인 뒤 휴지통으로 옮기고 목록으로. 고친 것이 있어도 저장 시트를 띄우지 않는다", async () => {
    const api = await openSkill("review");
    await type("SKILL.md", "고침");
    await click(button(t("skillDelete")));
    const confirm = screen.getByRole("alertdialog", { name: t("skillDeleteConfirm", { name: "review" }) });
    expect(api.deleteSkill).not.toHaveBeenCalled();
    await click(within(confirm).getByRole("button", { name: t("skillTrash") }));
    expect(api.deleteSkill).toHaveBeenCalledWith("/s/review");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(group(t("skillGroupApp"))).toBeTruthy();
    expect(api.setManageDirty).toHaveBeenLastCalledWith(false);
  });

  it("실패하면 상세에 '지우지 못함'이고 편집을 둔다", async () => {
    await openSkill("review", { deleteSkill: vi.fn(async () => false) });
    await type("SKILL.md", "고침");
    await click(button(t("skillDelete")));
    await click(button(t("skillTrash")));
    expect(screen.getByText(t("skillDeleteFailed"))).toBeTruthy();
    expect(editor("SKILL.md").value).toBe("고침");
  });
});
