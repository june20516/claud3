/** `SKILL.md` 글 해석과 새 스킬 글 (I/O 없음). GUI 화면도 import한다 */

export interface SkillDocument {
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

/** `---` 사이 앞머리의 `키: 값` 줄을 읽는다. 앞머리가 없으면 전체가 본문이다. CRLF는 LF로 바꿔 읽는다 */
export function parseSkillDocument(source: string): SkillDocument {
  const text = source.replaceAll("\r\n", "\n");
  const lines = text.split("\n");
  if (lines[0]?.trim() !== "---") return { fields: {}, body: text };
  const end = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
  if (end === -1) return { fields: {}, body: text };

  const fields: Record<string, string> = {};
  for (let index = 1; index < end; index += 1) {
    const match = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(lines[index] ?? "");
    if (!match) continue;
    const key = match[1] ?? "";
    const value = match[2] ?? "";
    if (!BLOCK_SCALAR.test(value.trim())) {
      fields[key] = unquote(value);
      continue;
    }
    const parts: string[] = [];
    while (index + 1 < end && /^\s+\S/.test(lines[index + 1] ?? "")) {
      index += 1;
      parts.push((lines[index] ?? "").trim());
    }
    // 블록 안의 따옴표는 글의 일부다
    fields[key] = parts.join(" ");
  }
  return { fields, body: lines.slice(end + 1).join("\n") };
}

/** 스킬 이름: 앞머리 `name`, 없으면 폴더 이름 */
export function skillNameOf(text: string, folder: string): string {
  const { name } = parseSkillDocument(text).fields;
  return name === undefined || name === "" ? folder : name;
}

/** 새 스킬의 `SKILL.md`. 설명은 블록으로 써서 따옴표·콜론이 있어도 그대로 읽힌다(설명은 한 줄이어야 한다) */
export function newSkillDocument(name: string, description: string): string {
  return ["---", `name: ${name}`, "description: >-", `  ${description}`, "---", "", `# ${name}`, ""].join("\n");
}
