import { mkdir, mkdtemp, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { withFileLock } from "../src/harness/fileLock.js";

let dir: string;
let target: string;
const lockPath = () => `${target}.lock`;

async function age(path: string, seconds: number): Promise<void> {
  const past = new Date(Date.now() - seconds * 1000);
  await utimes(path, past, past);
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "lock-"));
  target = join(dir, "data.json");
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("withFileLock", () => {
  it("task를 실행하고 잠금을 푼다", async () => {
    expect(await withFileLock(target, async () => "결과", "테스트")).toBe("결과");
    await expect(stat(lockPath())).rejects.toThrow();
  });

  it("쥔 잠금이 있으면 기다리다 실패한다", async () => {
    await mkdir(lockPath());

    await expect(withFileLock(target, async () => "x", "테스트", { waitMs: 50 })).rejects.toThrow("테스트 잠금을 얻지 못했습니다");
  });

  it("10초 넘은 잠금은 치우고 얻는다", async () => {
    await mkdir(lockPath());
    await age(lockPath(), 60);

    expect(await withFileLock(target, async () => "얻음", "테스트", { waitMs: 50 })).toBe("얻음");
  });

  it("오래 걸리는 task가 refresh하면 다른 쪽이 stale로 치우지 못한다", async () => {
    const result = await withFileLock(target, async (lock) => {
      // 오래 걸린 것처럼 잠금을 낡게 만든 뒤 갱신한다
      await age(lockPath(), 60);
      await lock.refresh();
      const other = withFileLock(target, async () => "빼앗음", "다른 쪽", { waitMs: 50 });
      await expect(other).rejects.toThrow("다른 쪽 잠금을 얻지 못했습니다");
      return "끝";
    }, "테스트");

    expect(result).toBe("끝");
  });

  it("refresh하지 않으면 낡은 잠금은 다른 쪽이 치운다 (대조)", async () => {
    await withFileLock(target, async () => {
      await age(lockPath(), 60);
      expect(await withFileLock(target, async () => "빼앗음", "다른 쪽", { waitMs: 50 })).toBe("빼앗음");
    }, "테스트");
  });

  it("해제할 때 남의 잠금은 지우지 않는다", async () => {
    await withFileLock(target, async () => {
      // 그 사이 다른 쪽이 낡은 잠금으로 보고 치운 뒤 자기 잠금을 만들었다
      await rm(lockPath(), { recursive: true, force: true });
      await mkdir(lockPath());
      await writeFile(join(lockPath(), "owner"), "다른 쪽 토큰");
    }, "테스트");

    expect(await readdir(lockPath())).toEqual(["owner"]);
  });

  it("task가 던져도 자기 잠금은 푼다", async () => {
    await expect(
      withFileLock(target, async () => {
        throw new Error("실패");
      }, "테스트"),
    ).rejects.toThrow("실패");
    await expect(stat(lockPath())).rejects.toThrow();
  });
});
