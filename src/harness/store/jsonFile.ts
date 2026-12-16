import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname } from "node:path";

export interface Validated<T> {
  value: T;
  warnings: string[];
}

function isMissingFile(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * JSON 파일을 읽어 검증한다. 파일이 없으면 `empty`, 깨졌거나 검증이 실패하면 `empty`와 경고를 돌려준다.
 * 파일은 그 자리에 둔다(손으로 고치게). `validate`가 undefined를 돌려주면 검증 실패다.
 */
export async function readJsonFile<T>(
  path: string,
  validate: (value: unknown) => Validated<T> | undefined,
  empty: T,
): Promise<Validated<T>> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (isMissingFile(error)) return { value: empty, warnings: [] };
    return { value: empty, warnings: [unreadable(path, reasonOf(error))] };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return { value: empty, warnings: [unreadable(path, reasonOf(error))] };
  }
  const result = validate(parsed);
  if (!result) return { value: empty, warnings: [unreadable(path, "모양이 맞지 않습니다")] };
  return result;
}

function unreadable(path: string, reason: string): string {
  return `${basename(path)}을 읽지 못해 비어 있는 것으로 봅니다: ${reason}`;
}

/** `<path>.tmp-<임의 8자>`에 쓴 뒤 rename한다. 실패하면 tmp를 지우고 던진다. */
export async function writeFileAtomic(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${randomBytes(4).toString("hex")}`;
  try {
    await writeFile(tmp, text, "utf8");
    await rename(tmp, path);
  } catch (error) {
    await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}
