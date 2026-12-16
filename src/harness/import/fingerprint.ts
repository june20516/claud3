/** 가져오기 항목 지문 (spec 2 4절): 글·정렬한 JSON·폴더(상대 경로 + 내용)의 sha256 */
import { createHash } from "node:crypto";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import { isRecord } from "../guards.js";

export function fingerprintText(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** 객체 키를 정렬해 다시 만든 값(배열 순서는 그대로) */
function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (!isRecord(value)) return value;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(value).sort()) sorted[key] = sortKeys(value[key]);
  return sorted;
}

export function fingerprintJson(value: unknown): string {
  return fingerprintText(JSON.stringify(sortKeys(value)));
}

/** 폴더 안 파일들(상대 경로 `/` 구분). 링크는 따라가고, 이미 본 폴더(순환 링크)는 다시 들어가지 않는다 */
async function collectFiles(dir: string, prefix: string, seen: Set<string>, files: Map<string, string>): Promise<void> {
  const real = await realpath(dir);
  if (seen.has(real)) return;
  seen.add(real);
  const entries = await readdir(dir);
  for (const name of entries) {
    const path = join(dir, name);
    const relPath = prefix === "" ? name : `${prefix}/${name}`;
    let info;
    try {
      info = await stat(path);
    } catch {
      continue; // 깨진 링크
    }
    if (info.isDirectory()) await collectFiles(path, relPath, seen, files);
    else if (info.isFile()) files.set(relPath, path);
  }
}

/** 상대 경로순으로 경로와 내용을 이어 해시한다. 길이를 앞에 붙여 경계가 섞이지 않게 한다 */
export async function fingerprintDir(dir: string): Promise<string> {
  const files = new Map<string, string>();
  await collectFiles(dir, "", new Set(), files);
  const hash = createHash("sha256");
  for (const relPath of [...files.keys()].sort()) {
    const content = await readFile(files.get(relPath) ?? "");
    const pathBytes = Buffer.from(relPath, "utf8");
    hash.update(`${pathBytes.length}:`).update(pathBytes).update(`${content.length}:`).update(content);
  }
  return hash.digest("hex");
}
