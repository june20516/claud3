// 관리 창 › 하네스 › 스킬(spec 3c-2b)의 main 쪽 처리: 목록, 켜기·끄기, 파일 읽기·저장, 만들기, 지우기.
// Electron을 모른다(Finder에서 보이기·휴지통은 주입).
import { mkdir, rm, stat } from "node:fs/promises";
import { basename, join } from "node:path";

import { skillDirsOf, skillDisabledBy, vendoredPlugins } from "../../harness/config/resolve.js";
import { findProjectRoot } from "../../harness/config/rulebook.js";
import { newSkillDocument, skillNameOf } from "../../harness/config/skillDocument.js";
import { withSkillDeleted, withSkillEnabled, withSkillRenamed } from "../../harness/config/skillRecords.js";
import { SKILL_FILE, readSkill, readSkills, type SkillInfo } from "../../harness/config/skills.js";
import { fingerprintJson } from "../../harness/import/fingerprint.js";
import { withFileLock } from "../../harness/fileLock.js";
import { writeFileAtomic } from "../../harness/store/jsonFile.js";
import { contentVersion, type HarnessStore } from "../../harness/store/store.js";
import type { SourcesFile } from "../../harness/store/types.js";
import {
  TEXT_FILE_MAX_BYTES,
  isSkillDescription,
  isSkillName,
  normalizeSkillDescription,
  type SkillCreateResult,
  type SkillFileDoc,
  type SkillFileList,
  type SkillList,
  type SkillRow,
  type TextSaveResult,
} from "../shared/ipc.js";
import { listSkillFiles, readSkillFile, writeSkillFile } from "./skillFiles.js";

export interface SkillsPageDeps {
  store: Pick<HarnessStore, "paths" | "readSources" | "updateSources" | "readProject">;
  /** 최근 프로젝트 경로(최근순) */
  recentProjects(): Promise<string[]>;
  /** Finder에서 위치만 보인다(열지 않음) */
  showItemInFolder(path: string): void;
  /** 휴지통으로 옮긴다. 실패하면 던진다 */
  trashItem(path: string): Promise<void>;
  onWarning(text: string): void;
}

/** 스킬 id는 폴더 절대 경로 */
export interface SkillsPage {
  list(projectPath?: string): Promise<SkillList>;
  files(id: string): Promise<SkillFileList | { error: "read" }>;
  readFile(id: string, file: string): Promise<SkillFileDoc>;
  saveFile(id: string, file: string, text: string, baseVersion: string, force: boolean): Promise<TextSaveResult>;
  setEnabled(id: string, enabled: boolean): Promise<boolean>;
  create(name: string, description: string): Promise<SkillCreateResult>;
  remove(id: string): Promise<boolean>;
  reveal(id: string): Promise<boolean>;
}

const PLUGIN_ORIGIN = "plugin:";

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isAlreadyExists(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "EEXIST";
}

function rowOf(skill: SkillInfo, enabled: boolean, shadowed: boolean): SkillRow {
  const row = { id: skill.dir, name: skill.name, description: skill.description, enabled, shadowed };
  if (skill.origin.startsWith(PLUGIN_ORIGIN)) {
    return { ...row, origin: "plugin", plugin: skill.origin.slice(PLUGIN_ORIGIN.length) };
  }
  return { ...row, origin: skill.origin === "app" ? "app" : "project" };
}

export function createSkillsPage(deps: SkillsPageDeps): SkillsPage {
  const { store } = deps;
  /** 가장 최근 목록에 든 스킬(만들기로 생긴 것은 더함). 다른 호출은 이 안의 id만 받는다 */
  let known = new Map<string, SkillInfo>();
  /** 목록 요청 순번. 늦게 끝난 옛 요청이 허용 목록을 바꾸지 않게 한다 */
  let listRequest = 0;
  /** 스킬마다 화면에 보인 파일. 그 뒤 사라진 파일을 충돌로 알리려고 기억한다 */
  const shownFiles = new Map<string, Set<string>>();

  /** 스킬 파일 쓰기는 하나의 잠금으로 줄 세운다. 스킬 폴더 안에는 잠금 파일을 만들지 않는다 */
  const locked = <T>(task: () => Promise<T>): Promise<T> => withFileLock(store.paths.skillsDir, task, "스킬 폴더");

  /** 기록이 바뀔 때만 쓴다. 바꿀 것이 없는데 `sources.json`을 만들면 첫 실행 가져오기 질문이 사라진다 */
  async function changeRecords(change: (file: SourcesFile) => SourcesFile): Promise<void> {
    const before = await store.readSources();
    if (fingerprintJson(change(before)) === fingerprintJson(before)) return;
    await store.updateSources(change);
  }

  /** `except` 폴더를 뺀 앱 스킬들의 이름 */
  async function appSkillNames(except?: string): Promise<string[]> {
    const names: string[] = [];
    for await (const skill of readSkills([{ dir: store.paths.skillsDir, origin: "app" }])) {
      if (skill.dir !== except) names.push(skill.name);
    }
    return names;
  }

  /** 디스크의 지금 이름. 읽지 못하면 목록에서 본 이름 */
  async function currentName(skill: SkillInfo): Promise<string> {
    return (await readSkill(skill.dir, skill.origin))?.name ?? skill.name;
  }

  function appSkill(id: string): SkillInfo | undefined {
    const skill = known.get(id);
    return skill?.origin === "app" ? skill : undefined;
  }

  async function list(projectPath?: string): Promise<SkillList> {
    const request = ++listRequest;
    try {
      const recent = await deps.recentProjects();
      const selected = projectPath !== undefined && recent.includes(projectPath) ? projectPath : recent[0];
      const projectRoot = selected === undefined ? undefined : await findProjectRoot(selected);
      const trusted = projectRoot !== undefined && (await store.readProject(projectRoot)).trusted === true;
      const records = Object.values((await store.readSources()).items);
      const plugins = await vendoredPlugins(store, records, deps.onWarning);
      const isDisabled = skillDisabledBy(records);

      const found = new Map<string, SkillInfo>();
      const skills: SkillRow[] = [];
      const usedNames = new Set<string>();
      const dirs = skillDirsOf(store.paths.skillsDir, plugins, trusted ? projectRoot : undefined);
      for await (const skill of readSkills(dirs, deps.onWarning)) {
        const enabled = !isDisabled(skill);
        found.set(skill.dir, skill);
        skills.push(rowOf(skill, enabled, enabled && usedNames.has(skill.name)));
        if (enabled) usedNames.add(skill.name);
      }
      if (request === listRequest) known = found;
      return {
        projects: recent.map((path) => ({ path, label: basename(path) || path })),
        ...(selected === undefined ? {} : { selected, projectTrusted: trusted }),
        skills,
      };
    } catch {
      return { error: "read" };
    }
  }

  async function files(id: string): Promise<SkillFileList | { error: "read" }> {
    if (!known.has(id)) return { error: "read" };
    try {
      const listed = await listSkillFiles(id);
      shownFiles.set(id, new Set([...(shownFiles.get(id) ?? []), ...listed.files]));
      return listed;
    } catch {
      return { error: "read" };
    }
  }

  async function readFile(id: string, file: string): Promise<SkillFileDoc> {
    return known.has(id) ? readSkillFile(id, file) : { error: "read" };
  }

  /** 이름이 바뀌었으면 끄기를 새 이름으로 옮긴다. 파일은 이미 저장했으므로 실패는 경고만 한다 */
  async function moveDisabled(skill: SkillInfo, from: string, to: string): Promise<void> {
    if (from === to) return;
    try {
      const others = await appSkillNames(skill.dir);
      await changeRecords((records) => withSkillRenamed(records, from, to, others));
    } catch (error) {
      deps.onWarning(`스킬 "${to}"의 꺼짐 표시를 옮기지 못했습니다: ${errorText(error)}`);
    }
  }

  async function saveFile(
    id: string,
    file: string,
    text: string,
    baseVersion: string,
    force: boolean,
  ): Promise<TextSaveResult> {
    const skill = appSkill(id);
    if (skill === undefined) return { ok: false, reason: "write" };
    if (Buffer.byteLength(text, "utf8") > TEXT_FILE_MAX_BYTES) return { ok: false, reason: "tooLarge" };
    try {
      return await locked(async (): Promise<TextSaveResult> => {
        const before = await currentName(skill);
        const wasShown = shownFiles.get(id)?.has(file) ?? false;
        const result = await writeSkillFile({ dir: id, file, text, baseVersion, force, wasShown });
        if (result === "conflict") return { ok: false, reason: "conflict" };
        if (file === SKILL_FILE) await moveDisabled(skill, before, skillNameOf(text, basename(id)));
        return { ok: true, version: contentVersion(text) };
      });
    } catch (error) {
      deps.onWarning(`스킬 파일을 저장하지 못했습니다: ${errorText(error)}`);
      return { ok: false, reason: "write" };
    }
  }

  async function setEnabled(id: string, enabled: boolean): Promise<boolean> {
    const skill = known.get(id);
    if (skill === undefined || skill.origin === "project") return false;
    try {
      const target = { origin: skill.origin, name: await currentName(skill) };
      await changeRecords((records) => withSkillEnabled(records, target, enabled));
      return true;
    } catch (error) {
      deps.onWarning(`스킬 "${skill.name}"을 ${enabled ? "켜지" : "끄지"} 못했습니다: ${errorText(error)}`);
      return false;
    }
  }

  /** 새 폴더에 `SKILL.md`를 쓴다. 폴더가 이미 있으면 false, 쓰지 못하면 방금 만든 폴더를 지우고 던진다 */
  async function writeNewSkill(dir: string, text: string): Promise<boolean> {
    try {
      await mkdir(dir);
    } catch (error) {
      if (isAlreadyExists(error)) return false;
      throw error;
    }
    try {
      await writeFileAtomic(join(dir, SKILL_FILE), text);
      return true;
    } catch (error) {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
  }

  async function create(name: string, rawDescription: string): Promise<SkillCreateResult> {
    const description = normalizeSkillDescription(rawDescription);
    if (!isSkillName(name) || !isSkillDescription(description)) return { ok: false, reason: "invalid" };
    const dir = join(store.paths.skillsDir, name);
    try {
      return await locked(async (): Promise<SkillCreateResult> => {
        if ((await appSkillNames()).includes(name)) return { ok: false, reason: "exists" };
        await mkdir(store.paths.skillsDir, { recursive: true });
        if (!(await writeNewSkill(dir, newSkillDocument(name, description)))) return { ok: false, reason: "exists" };
        // 만들기 전에 시작한 목록 요청이 새 스킬 없는 목록으로 바꾸지 않게 한다
        listRequest += 1;
        known.set(dir, { name, description, dir, origin: "app" });
        await changeRecords((records) => withSkillEnabled(records, { origin: "app", name }, true)).catch((error: unknown) =>
          deps.onWarning(`스킬 "${name}"에 남은 꺼짐 표시를 지우지 못했습니다: ${errorText(error)}`),
        );
        return { ok: true, id: dir };
      });
    } catch (error) {
      deps.onWarning(`스킬을 만들지 못했습니다: ${errorText(error)}`);
      return { ok: false, reason: "write" };
    }
  }

  async function remove(id: string): Promise<boolean> {
    const skill = appSkill(id);
    if (skill === undefined) return false;
    try {
      await locked(async () => {
        const deleted = { folder: basename(id), name: await currentName(skill) };
        await deps.trashItem(id);
        known.delete(id);
        shownFiles.delete(id);
        try {
          const others = await appSkillNames();
          await changeRecords((records) => withSkillDeleted(records, deleted, others));
        } catch (error) {
          deps.onWarning(`지운 스킬 "${deleted.name}"의 기록을 정리하지 못했습니다: ${errorText(error)}`);
        }
      });
      return true;
    } catch (error) {
      deps.onWarning(`스킬 "${skill.name}"을 지우지 못했습니다: ${errorText(error)}`);
      return false;
    }
  }

  async function reveal(id: string): Promise<boolean> {
    if (!known.has(id)) return false;
    const exists = await stat(id).then(() => true, () => false);
    if (exists) deps.showItemInFolder(id);
    return exists;
  }

  return { list, files, readFile, saveFile, setEnabled, create, remove, reveal };
}
