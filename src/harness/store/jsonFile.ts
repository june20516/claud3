import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname } from "node:path";

export interface Validated<T> {
  value: T;
  warnings: string[];
}

/** 읽기 결과. `failure`가 있으면 파일이 있는데 읽거나 검증하지 못해 `empty`로 대신한 것이다. */
export interface JsonReadResult<T> extends Validated<T> {
  failure?: string;
}

export function isMissingFile(error: unknown): boolean {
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
): Promise<JsonReadResult<T>> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (isMissingFile(error)) return { value: empty, warnings: [] };
    return failed(path, empty, reasonOf(error));
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return failed(path, empty, reasonOf(error));
  }
  const result = validate(parsed);
  if (!result) return failed(path, empty, "모양이 맞지 않습니다");
  return result;
}

function failed<T>(path: string, empty: T, reason: string): JsonReadResult<T> {
  return { value: empty, warnings: [unreadable(path, reason)], failure: reason };
}

function unreadable(path: string, reason: string): string {
  return `${basename(path)}을 읽지 못해 비어 있는 것으로 봅니다: ${reason}`;
}

/** `<path>.tmp-<임의 8자>`에 쓴 뒤 rename한다. 실패하면 tmp를 지우고 던진다. `mode`는 새 파일의 권한 비트(없으면 기본값) */
export async function writeFileAtomic(path: string, content: string | Uint8Array, mode?: number): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${randomBytes(4).toString("hex")}`;
  try {
    await writeFile(tmp, content, "utf8");
    // rename하면 원래 파일의 권한이 사라지므로 부르는 쪽이 지킬 값을 넘긴다(umask와 상관없게 chmod로)
    if (mode !== undefined) await chmod(tmp, mode);
    await rename(tmp, path);
  } catch (error) {
    await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}
