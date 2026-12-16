/** Cursor(`~/.cursor`) 가져오기 어댑터 */
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import type { ImportSource } from "../types.js";
import {
  createScannedSource,
  readRootText,
  rulebookItem,
  scanSkills,
  type OtherSourceOptions,
  type RulebookFile,
  type ScannedItem,
} from "./shared.js";

const USER_RULES_NOTE = "Cursor 앱 설정의 User rules는 파일이 아니라 가져올 수 없습니다";
const RULE_FILE_PATTERN = /\.(md|mdc)$/;

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR");
}

/** `rules`가 파일이면 그 파일, 폴더면 안의 `.md`·`.mdc`(하위 폴더 제외)를 이름순으로 이어 하나의 룰북. 파일마다 `files`에 담는다 */
async function scanRules(configDir: string): Promise<ScannedItem[]> {
  const rulesPath = join(configDir, "rules");
  let info;
  try {
    info = await stat(rulesPath);
  } catch (error) {
    if (isMissing(error)) return [];
    throw new Error(`${rulesPath}을 읽지 못했습니다: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (info.isFile()) {
    const text = await readRootText(rulesPath);
    return text === undefined ? [] : [rulebookItem("rules", text, [])];
  }
  if (!info.isDirectory()) return [];
  const names = (await readdir(rulesPath)).filter((name) => RULE_FILE_PATTERN.test(name)).sort();
  const files: RulebookFile[] = [];
  for (const name of names) {
    const path = join(rulesPath, name);
    if (!(await stat(path)).isFile()) continue;
    const text = await readRootText(path);
    if (text !== undefined) files.push({ relPath: `rules/${name}`, text });
  }
  if (files.length === 0) return [];
  return [rulebookItem("rules", files.map((file) => file.text).join("\n\n"), files)];
}

export function createCursorSource(options: OtherSourceOptions): ImportSource {
  const configDir = join(options.homeDir, ".cursor");
  return createScannedSource({
    id: "cursor",
    label: "Cursor",
    configDir,
    note: USER_RULES_NOTE,
    onWarning: options.onWarning,
    async scan() {
      return [...(await scanRules(configDir)), ...(await scanSkills(join(configDir, "skills"), "cursor"))];
    },
  });
}
