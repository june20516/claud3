/** 스킬 찾기와 시스템 append의 스킬 목록 (spec 2 3절) */
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { readTextOrWarn, type Warn } from "./rulebook.js";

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

interface SkillDocument {
  /** 앞머리 키와 값 */
  fields: Record<string, string>;
  /** 앞머리를 뺀 본문 */
  body: string;
}

function unquote(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length >= 2 && (trimmed[0] === '"' || trimmed[0] === "'") && trimmed.at(-1) === trimmed[0]) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

/** YAML 블록 표시(`>`·`|`, 뒤에 `-`·`+`)면 다음 들여 쓴 줄들을 공백으로 이어 값으로 쓴다 */
const BLOCK_SCALAR = /^[>|][-+]?$/;

/** `---` 사이 앞머리의 `키: 값` 줄을 읽는다. 앞머리가 없으면 전체가 본문이다 */
export function parseSkillDocument(text: string): SkillDocument {
  const lines = text.split("\n");
  if (lines[0]?.trim() !== "---") return { fields: {}, body: text };
  const end = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
  if (end === -1) return { fields: {}, body: text };

  const fields: Record<string, string> = {};
  for (let index = 1; index < end; index += 1) {
    const match = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(lines[index] ?? "");
    if (!match) continue;
    const key = match[1] ?? "";
    let value = match[2] ?? "";
    if (BLOCK_SCALAR.test(value.trim())) {
      const parts: string[] = [];
      while (index + 1 < end && /^\s+\S/.test(lines[index + 1] ?? "")) {
        index += 1;
        parts.push((lines[index] ?? "").trim());
      }
      value = parts.join(" ");
    }
    fields[key] = unquote(value);
  }
  return { fields, body: lines.slice(end + 1).join("\n") };
}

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

/** 폴더 안 `<이름>/SKILL.md`를 찾는다. 앞 출처가 이기고 진 것은 경고한다 */
export async function discoverSkills(dirs: SkillDir[], options: DiscoverSkillsOptions = {}): Promise<SkillInfo[]> {
  const skills: SkillInfo[] = [];
  const byName = new Map<string, SkillInfo>();
  for (const { dir, origin } of dirs) {
    for (const folder of await subdirectories(dir, options.onWarning)) {
      const skillDir = join(dir, folder);
      const text = await readTextOrWarn(join(skillDir, SKILL_FILE), options.onWarning);
      if (text === undefined) continue;
      const { fields } = parseSkillDocument(text);
      const skill: SkillInfo = {
        name: fields.name !== undefined && fields.name !== "" ? fields.name : folder,
        description: fields.description ?? "",
        dir: skillDir,
        origin,
      };
      if (options.isDisabled?.(skill)) continue;
      if (byName.has(skill.name)) {
        options.onWarning?.(`스킬 "${skill.name}"가 겹쳐 ${origin} 쪽(${skillDir})은 쓰지 않습니다`);
        continue;
      }
      byName.set(skill.name, skill);
      skills.push(skill);
    }
  }
  return skills;
}

/** 시스템 append에 넣을 스킬 목록 문단. 스킬이 없으면 빈 문자열 */
export function skillsSection(skills: SkillInfo[]): string {
  if (skills.length === 0) return "";
  const lines = skills.map((skill) => `- ${skill.name} — ${skill.description}`);
  return ["## 스킬", "스킬이 할 일과 맞으면 use_skill로 불러 그 지시를 따른다.", ...lines].join("\n");
}
