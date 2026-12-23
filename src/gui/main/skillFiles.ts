// 스킬 폴더의 글 파일 목록·읽기·버전 확인 쓰기(spec 3c-2b). Electron을 모른다.
import { readdir, realpath, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { SKILL_FILE } from "../../harness/config/skills.js";
import { isMissingFile, writeFileAtomic } from "../../harness/store/jsonFile.js";
import { contentVersion } from "../../harness/store/store.js";
import { TEXT_FILE_MAX_BYTES, type SkillFileDoc, type SkillFileList } from "../shared/ipc.js";
import { isWithin, readHead, realOrNearest } from "./fileAccess.js";

/** 파일 고르기에 보이는 최대 개수 */
export const SKILL_FILES_MAX = 200;
/** chmod로 옮길 권한 비트 */
const PERMISSION_BITS = 0o7777;

/** 폴더 아래 일반 파일의 상대 경로. 숨김 파일·폴더와 링크는 빼고, 읽지 못하는 하위 폴더는 건너뛴다 */
async function regularFiles(dir: string, prefix = ""): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(join(dir, prefix), { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const path = `${prefix}${entry.name}`;
    if (entry.isFile()) files.push(path);
    if (entry.isDirectory()) files.push(...(await regularFiles(dir, `${path}/`).catch(() => [])));
  }
  return files;
}

/** `SKILL.md`(링크여도 넣음)가 맨 앞, 나머지는 상대 경로순. 폴더를 읽지 못하면 던진다 */
export async function listSkillFiles(dir: string): Promise<SkillFileList> {
  const others = (await regularFiles(dir)).filter((file) => file !== SKILL_FILE).sort();
  const hasDocument = await stat(join(dir, SKILL_FILE)).then((info) => info.isFile(), () => false);
  const all = hasDocument ? [SKILL_FILE, ...others] : others;
  return { files: all.slice(0, SKILL_FILES_MAX), more: Math.max(0, all.length - SKILL_FILES_MAX) };
}

/** 지금 목록에 든 파일의 실제 경로. 목록에 없거나 스킬 폴더 밖(`SKILL.md` 링크는 허용)이면 undefined */
async function listedFile(dir: string, file: string): Promise<string | undefined> {
  const { files } = await listSkillFiles(dir);
  if (!files.includes(file)) return undefined;
  const real = await realpath(join(dir, file));
  return file === SKILL_FILE || isWithin(await realpath(dir), real) ? real : undefined;
}

/** UTF-8 글. 온전히 읽히지 않거나 NUL이 있으면 undefined. BOM은 저장할 때 되살리도록 글에 남긴다 */
function decodeText(bytes: Uint8Array): string | undefined {
  if (bytes.includes(0)) return undefined;
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

export async function readSkillFile(dir: string, file: string): Promise<SkillFileDoc> {
  try {
    const path = await listedFile(dir, file);
    const bytes = path === undefined ? undefined : await readHead(path, TEXT_FILE_MAX_BYTES + 1);
    if (bytes === undefined) return { error: "read" };
    if (bytes.length > TEXT_FILE_MAX_BYTES) return { error: "tooLarge" };
    const text = decodeText(bytes);
    return text === undefined ? { error: "binary" } : { text, version: contentVersion(bytes) };
  } catch {
    return { error: "read" };
  }
}

async function isMissing(path: string): Promise<boolean> {
  return stat(path).then(() => false, isMissingFile);
}

/** 사라진 파일을 다시 쓸 경로. 스킬 폴더가 없거나 하위 폴더 자리의 링크가 밖을 가리키면 던진다 */
async function restorePath(dir: string, file: string): Promise<string> {
  const root = await realpath(dir);
  const parent = await realOrNearest(dirname(join(root, file)));
  if (!isWithin(root, parent)) throw new Error(`스킬 폴더 밖 파일입니다: ${file}`);
  return join(parent, basename(file));
}

export interface WriteSkillFileParams {
  dir: string;
  file: string;
  text: string;
  baseVersion: string;
  force: boolean;
  /** 화면에 보인 적 있는 파일인지. 사라진 파일은 이때만 충돌로 알리고 다시 쓴다 */
  wasShown: boolean;
}

/** 버전이 맞을 때만(force면 늘) 쓴다. 충돌이면 "conflict", 받을 수 없는 파일이나 쓰기 실패는 던진다. 잠금은 부르는 쪽이 잡는다 */
export async function writeSkillFile(params: WriteSkillFileParams): Promise<"written" | "conflict"> {
  const { dir, file, text, baseVersion, force, wasShown } = params;
  if (wasShown && (await isMissing(join(dir, file)))) {
    if (!force) return "conflict";
    await writeFileAtomic(await restorePath(dir, file), text);
    return "written";
  }
  const path = await listedFile(dir, file);
  if (path === undefined) throw new Error(`고칠 수 없는 파일입니다: ${file}`);
  if (!force) {
    // 상한보다 큰 파일은 앞부분만 읽지만, 바탕 글은 상한 이하였으므로 버전이 다르다
    const current = await readHead(path, TEXT_FILE_MAX_BYTES + 1);
    if (current === undefined || contentVersion(current) !== baseVersion) return "conflict";
  }
  await writeFileAtomic(path, text, (await stat(path)).mode & PERMISSION_BITS);
  return "written";
}
