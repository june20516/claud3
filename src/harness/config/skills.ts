/** 스킬 찾기와 시스템 append의 스킬 목록 (spec 2 3절) */
import { readdir, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { readTextOrWarn, type Warn } from "./rulebook.js";
import { parseSkillDocument, skillNameOf } from "./skillDocument.js";

export interface SkillInfo {
  name: string;
  description: string;
  /** 스킬 폴더(`SKILL.md`가 있는 곳) */
  dir: string;
  /** 출처: `app`, `plugin:<이름>`, `project` */
  origin: string;
}

export interface SkillDir {
  dir: string;
  origin: string;
}

export interface DiscoverSkillsOptions {
  onWarning?: (message: string) => void;
  /** 참이면 그 스킬은 넣지 않는다(이름 충돌에서도 이기지 않는다) */
  isDisabled?: (skill: SkillInfo) => boolean;
}

export const SKILL_FILE = "SKILL.md";

/** 스킬 폴더 후보(이름순). 심볼릭 링크는 따라가 폴더일 때만 넣고, 깨진 링크는 경고한다 */
async function subdirectories(dir: string, onWarning?: Warn): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const names: string[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    if (entry.isDirectory()) {
      names.push(entry.name);
      continue;
    }
    if (!entry.isSymbolicLink()) continue;
    try {
      if ((await stat(join(dir, entry.name))).isDirectory()) names.push(entry.name);
    } catch {
      onWarning?.(`스킬 폴더 링크가 깨져 건너뜁니다: ${join(dir, entry.name)}`);
    }
  }
  return names.sort();
}

/** 스킬 폴더 하나를 읽는다. `SKILL.md`가 없거나 읽지 못하면 undefined */
export async function readSkill(dir: string, origin: string, onWarning?: Warn): Promise<SkillInfo | undefined> {
  const text = await readTextOrWarn(join(dir, SKILL_FILE), onWarning);
  if (text === undefined) return undefined;
  const description = parseSkillDocument(text).fields.description ?? "";
  return { name: skillNameOf(text, basename(dir)), description, dir, origin };
}

/** 폴더들의 `<이름>/SKILL.md`를 읽는 순서대로 모두 낸다(이름이 겹치거나 끈 것도). 관리 창 목록과 `discoverSkills`가 함께 쓴다 */
export async function* readSkills(dirs: SkillDir[], onWarning?: Warn): AsyncGenerator<SkillInfo> {
  for (const { dir, origin } of dirs) {
    for (const folder of await subdirectories(dir, onWarning)) {
      const skill = await readSkill(join(dir, folder), origin, onWarning);
      if (skill !== undefined) yield skill;
    }
  }
}

/** 대화가 쓰는 스킬을 찾는다. 끈 것은 빼고, 이름이 겹치면 앞 출처가 이기고 진 것은 경고한다 */
export async function discoverSkills(dirs: SkillDir[], options: DiscoverSkillsOptions = {}): Promise<SkillInfo[]> {
  const byName = new Map<string, SkillInfo>();
  for await (const skill of readSkills(dirs, options.onWarning)) {
    if (options.isDisabled?.(skill)) continue;
    if (byName.has(skill.name)) {
      options.onWarning?.(`스킬 "${skill.name}"가 겹쳐 ${skill.origin} 쪽(${skill.dir})은 쓰지 않습니다`);
      continue;
    }
    byName.set(skill.name, skill);
  }
  return [...byName.values()];
}

/** 시스템 append에 넣을 스킬 목록 문단. 스킬이 없으면 빈 문자열 */
export function skillsSection(skills: SkillInfo[]): string {
  if (skills.length === 0) return "";
  const lines = skills.map((skill) => `- ${skill.name} — ${skill.description}`);
  return ["## 스킬", "스킬이 할 일과 맞으면 use_skill로 불러 그 지시를 따른다.", ...lines].join("\n");
}
