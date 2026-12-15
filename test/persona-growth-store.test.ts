import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { emptyGrowthFile, withDraftFailure, withNothing, withProjection } from "../src/persona/growth/ledger.js";
import { applyGrowthRulesOverride, DEFAULT_GROWTH_RULES } from "../src/persona/growth/rules.js";
import {
  currentProfilePath,
  globalGrowthRulesPath,
  growthPath,
  growthRulesPath,
  loadGrowth,
  loadGrowthRules,
  syncCurrentProfile,
  updateGrowth,
  writeCurrentProfile,
} from "../src/persona/growth/store.js";
import { validateProfile } from "../src/persona/profile.js";
import type { PersonaProfile } from "../src/persona/profile.js";

const fixture = JSON.parse(
  await readFile(new URL("./fixtures/persona-rapi.json", import.meta.url), "utf8"),
) as PersonaProfile;

const now = new Date("2026-12-15T03:00:00.000Z");

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

describe("growth rules", () => {
  it("기본값은 동결", () => {
    expect(DEFAULT_GROWTH_RULES).toEqual({ minWeight: 12, minDays: 7, maxOps: 3 });
    expect(Object.isFrozen(DEFAULT_GROWTH_RULES)).toBe(true);
  });

  it("범위 안의 값은 얹고, 모르는 키와 범위 밖은 issue", () => {
    const result = applyGrowthRulesOverride(DEFAULT_GROWTH_RULES, { minDays: 0, maxOps: 11, extra: 1, minWeight: 1.5 });
    expect(result.rules).toEqual({ minWeight: 12, minDays: 0, maxOps: 3 });
    expect(result.issues).toEqual([
      { path: "maxOps", message: "1~10 정수여야 합니다" },
      { path: "extra", message: "알 수 없는 항목입니다" },
      { path: "minWeight", message: "1~200 정수여야 합니다" },
    ]);
  });

  it("객체가 아니면 path가 빈 issue 하나", () => {
    expect(applyGrowthRulesOverride(DEFAULT_GROWTH_RULES, [])).toEqual({
      rules: DEFAULT_GROWTH_RULES,
      issues: [{ path: "", message: "객체가 아닙니다" }],
    });
  });
});

describe("growth store", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "claud3-growth-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("경로 이름", () => {
    expect(growthPath("yuri", dir)).toBe(join(dir, "yuri.growth.json"));
    expect(currentProfilePath("yuri", dir)).toBe(join(dir, "yuri.current.json"));
    expect(growthRulesPath("yuri", dir)).toBe(join(dir, "yuri.growth-rules.json"));
    expect(globalGrowthRulesPath(dir)).toBe(join(dir, "growth-rules.json"));
  });

  describe("loadGrowthRules", () => {
    const paths = () => ({ globalPath: globalGrowthRulesPath(dir), dir });

    it("파일이 없으면 기본값", async () => {
      expect(await loadGrowthRules("yuri", paths())).toEqual({ rules: DEFAULT_GROWTH_RULES, warnings: [] });
    });

    it("전역 위에 인격별을 얹고 틀린 항목만 경고", async () => {
      await writeFile(globalGrowthRulesPath(dir), JSON.stringify({ minDays: 3 }), "utf8");
      await writeFile(growthRulesPath("yuri", dir), JSON.stringify({ maxOps: 2, minWeight: 0 }), "utf8");
      const result = await loadGrowthRules("yuri", paths());
      expect(result.rules).toEqual({ minWeight: 12, minDays: 3, maxOps: 2 });
      expect(result.warnings).toEqual([
        `성장 규칙 항목을 무시해요 (${growthRulesPath("yuri", dir)}): minWeight — 1~200 정수여야 합니다`,
      ]);
    });

    it("전역이 JSON이 아니면 그 파일만 무시하고 인격별은 적용", async () => {
      await writeFile(globalGrowthRulesPath(dir), "{ 깨짐", "utf8");
      await writeFile(growthRulesPath("yuri", dir), JSON.stringify({ maxOps: 2 }), "utf8");
      const result = await loadGrowthRules("yuri", paths());
      expect(result.rules).toEqual({ minWeight: 12, minDays: 7, maxOps: 2 });
      expect(result.warnings).toHaveLength(1);
      expect(result.warnings[0]).toContain(`성장 규칙 파일을 무시해요 (${globalGrowthRulesPath(dir)}): JSON 형식 오류`);
    });

    it("객체가 아니면 파일 경고", async () => {
      await writeFile(globalGrowthRulesPath(dir), "[]", "utf8");
      expect((await loadGrowthRules("yuri", paths())).warnings).toEqual([
        `성장 규칙 파일을 무시해요 (${globalGrowthRulesPath(dir)}): 객체가 아닙니다`,
      ]);
    });
  });

  describe("loadGrowth", () => {
    it("없으면 missing", async () => {
      expect(await loadGrowth("yuri", dir)).toEqual({ kind: "missing" });
    });

    it("있으면 ok", async () => {
      await updateGrowth("yuri", (file) => withNothing(file, now), dir);
      const result = await loadGrowth("yuri", dir);
      expect(result.kind).toBe("ok");
    });

    it("깨졌으면 broken이고 파일은 그 자리에 그대로", async () => {
      await writeFile(growthPath("yuri", dir), "{ 깨짐", "utf8");
      expect(await loadGrowth("yuri", dir)).toEqual({ kind: "broken" });
      expect(await readFile(growthPath("yuri", dir), "utf8")).toBe("{ 깨짐");
      expect(await exists(`${growthPath("yuri", dir)}.broken`)).toBe(false);
    });

    it("읽기 자체 오류는 던진다", async () => {
      await mkdir(growthPath("yuri", dir));
      await expect(loadGrowth("yuri", dir)).rejects.toThrow();
    });
  });

  describe("updateGrowth", () => {
    it("없는 파일에 적용해 만든다", async () => {
      const next = await updateGrowth("yuri", (file) => withNothing(file, now), dir);
      expect(next.history).toEqual([{ kind: "nothing", at: now.toISOString() }]);
      expect(JSON.parse(await readFile(growthPath("yuri", dir), "utf8"))).toEqual(next);
    });

    it("같은 객체를 돌려주면 파일을 만들지 않는다", async () => {
      const result = await updateGrowth("yuri", (file) => file, dir);
      expect(result).toEqual(emptyGrowthFile());
      expect(await exists(growthPath("yuri", dir))).toBe(false);
    });

    it("깨진 파일이면 던지고 내용은 그대로", async () => {
      await writeFile(growthPath("yuri", dir), "{ 깨짐", "utf8");
      await expect(updateGrowth("yuri", (file) => withNothing(file, now), dir)).rejects.toThrow(
        "성장 파일이 깨져 저장하지 않았습니다",
      );
      expect(await readFile(growthPath("yuri", dir), "utf8")).toBe("{ 깨짐");
    });

    it("동시에 불러도 둘 다 반영된다", async () => {
      await Promise.all([
        updateGrowth("yuri", (file) => withProjection(file, { baseFingerprint: "a", revision: 0 }), dir),
        updateGrowth("yuri", (file) => withDraftFailure(file, now), dir),
      ]);
      const result = await loadGrowth("yuri", dir);
      expect(result.kind === "ok" && result.file.projection).toEqual({ baseFingerprint: "a", revision: 0 });
      expect(result.kind === "ok" && result.file.draftFailures).toBe(1);
    });
  });

  describe("syncCurrentProfile", () => {
    const meta = { baseFingerprint: "fp", revision: 2 };

    it("잠금 안에서 읽은 디스크 파일로 plan을 부르고, current와 next를 쓴다", async () => {
      await updateGrowth("rapi", (file) => ({ ...file, revision: 2 }), dir);
      let seen: number | undefined;
      const result = await syncCurrentProfile(
        "rapi",
        (file) => {
          seen = file.revision;
          return { profile: { ...fixture, summary: "rev2" }, next: withProjection(file, meta) };
        },
        dir,
      );
      expect(seen).toBe(2);
      expect(result.projection).toEqual(meta);
      const current = JSON.parse(await readFile(currentProfilePath("rapi", dir), "utf8")) as PersonaProfile;
      expect(current.summary).toBe("rev2");
      const saved = await loadGrowth("rapi", dir);
      expect(saved.kind === "ok" && saved.file.projection).toEqual(meta);
    });

    it("plan이 null이면 아무것도 쓰지 않고 디스크 파일을 돌려준다", async () => {
      const result = await syncCurrentProfile("rapi", () => null, dir);
      expect(result).toEqual(emptyGrowthFile());
      expect(await exists(currentProfilePath("rapi", dir))).toBe(false);
      expect(await exists(growthPath("rapi", dir))).toBe(false);
    });

    it("next가 같은 객체면 current만 쓰고 growth 파일은 만들지 않는다", async () => {
      await syncCurrentProfile("rapi", (file) => ({ profile: fixture, next: file }), dir);
      expect(await exists(currentProfilePath("rapi", dir))).toBe(true);
      expect(await exists(growthPath("rapi", dir))).toBe(false);
    });

    it("growth 파일이 깨졌으면 던지고 current를 쓰지 않는다", async () => {
      await writeFile(growthPath("rapi", dir), "{ 깨짐", "utf8");
      await expect(
        syncCurrentProfile("rapi", (file) => ({ profile: fixture, next: withProjection(file, meta) }), dir),
      ).rejects.toThrow("성장 파일이 깨져 저장하지 않았습니다");
      expect(await exists(currentProfilePath("rapi", dir))).toBe(false);
    });
  });

  it("writeCurrentProfile은 validateProfile을 통과하는 파일을 쓴다", async () => {
    await writeCurrentProfile("rapi", fixture, dir);
    const written: unknown = JSON.parse(await readFile(currentProfilePath("rapi", dir), "utf8"));
    expect(validateProfile(written).ok).toBe(true);
    expect(await exists(join(dir, "rapi.json"))).toBe(false);
  });
});
