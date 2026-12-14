import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { advanceSnapshot } from "../src/persona/relationship/compute.js";
import { appendLedger, emptyRelationshipFile } from "../src/persona/relationship/ledger.js";
import type { RelationshipEntry, RelationshipFile } from "../src/persona/relationship/ledger.js";
import { DEFAULT_RELATIONSHIP_RULES } from "../src/persona/relationship/rules.js";
import {
  globalRelationshipRulesPath,
  loadRelationship,
  loadRelationshipRules,
  relationshipPath,
  relationshipRulesPath,
  updateRelationship,
} from "../src/persona/relationship/store.js";
import { listPersonas } from "../src/persona/store.js";

const rules = DEFAULT_RELATIONSHIP_RULES;

function entry(id: string): RelationshipEntry {
  return { id, at: "2026-12-14T03:00:00.000Z", importance: 2, intimacy: 1, trust: 1 };
}

function add(...entries: RelationshipEntry[]): (file: RelationshipFile) => RelationshipFile {
  return (file) => advanceSnapshot(appendLedger(file, { entries }));
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

describe("relationship store", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "claud3-relationship-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("경로 이름", () => {
    expect(relationshipPath("yuri", dir)).toBe(join(dir, "yuri.relationship.json"));
    expect(relationshipRulesPath("yuri", dir)).toBe(join(dir, "yuri.relationship-rules.json"));
    expect(globalRelationshipRulesPath(dir)).toBe(join(dir, "relationship-rules.json"));
  });

  describe("loadRelationship", () => {
    it("없으면 시작값 파일이고 경고도 파일도 없다", async () => {
      expect(await loadRelationship("yuri", rules, dir)).toEqual({ file: emptyRelationshipFile(rules) });
      expect(await exists(relationshipPath("yuri", dir))).toBe(false);
    });

    it.each(["{ 깨짐", '{"version":99}'])("깨졌으면 .broken으로 옮기고 경고 (%s)", async (content) => {
      const path = relationshipPath("yuri", dir);
      await writeFile(path, content, "utf8");
      const result = await loadRelationship("yuri", rules, dir);
      expect(result).toEqual({ file: emptyRelationshipFile(rules), warning: "관계 파일이 깨져 새로 시작합니다" });
      expect(await exists(`${path}.broken`)).toBe(true);
      expect(await exists(path)).toBe(false);
    });

    it("경로가 디렉터리면 reject", async () => {
      await mkdir(relationshipPath("yuri", dir));
      await expect(loadRelationship("yuri", rules, dir)).rejects.toThrow();
    });
  });

  describe("updateRelationship", () => {
    it("mutate가 디스크 내용을 받는다", async () => {
      await updateRelationship("yuri", rules, add(entry("e1")), dir);
      let seen: RelationshipFile | undefined;
      await updateRelationship("yuri", rules, (file) => ((seen = file), file), dir);
      expect(seen?.entries.map((item) => item.id)).toEqual(["e1"]);
    });

    it("같은 객체를 돌려주면 파일이 생기지 않는다", async () => {
      await updateRelationship("yuri", rules, (file) => file, dir);
      expect(await exists(relationshipPath("yuri", dir))).toBe(false);
    });

    it("디스크가 깨졌으면 쓰지 않고 reject", async () => {
      const path = relationshipPath("yuri", dir);
      await writeFile(path, "{ 깨짐", "utf8");
      await expect(updateRelationship("yuri", rules, add(entry("e1")), dir)).rejects.toThrow(
        "관계 파일이 깨져 저장하지 않았습니다",
      );
      expect(await readFile(path, "utf8")).toBe("{ 깨짐");
      expect(await exists(`${path}.broken`)).toBe(false);
    });

    it("살아 있는 잠금이면 관계 파일 잠금 실패", async () => {
      await mkdir(`${relationshipPath("yuri", dir)}.lock`);
      await expect(updateRelationship("yuri", rules, add(entry("e1")), dir)).rejects.toThrow(
        "관계 파일 잠금을 얻지 못했습니다",
      );
    }, 10_000);

    it("두 창이 같은 경험을 동시에 넣어도 한 번만 반영된다", async () => {
      const [a, b] = await Promise.all([
        updateRelationship("yuri", rules, add(entry("e1")), dir),
        updateRelationship("yuri", rules, add(entry("e1")), dir),
      ]);
      expect(a.entries).toEqual([entry("e1")]);
      expect(b.entries).toEqual([entry("e1")]);
      const once = (await loadRelationship("yuri", rules, dir)).file;
      expect(once.entries).toEqual([entry("e1")]);
      const intimacyOnce = once.snapshot.intimacy;

      const next = await updateRelationship("yuri", rules, add(entry("e1"), entry("e2")), dir);
      expect(next.entries.map((item) => item.id)).toEqual(["e1", "e2"]);
      expect(next.snapshot.intimacy).toBeGreaterThan(intimacyOnce);
      expect(next.snapshot.appliedEntries).toBe(2);
    });
  });

  describe("loadRelationshipRules", () => {
    const globalPath = () => globalRelationshipRulesPath(dir);

    it("파일이 없으면 기본값, 경고 없음", async () => {
      expect(await loadRelationshipRules("yuri", { globalPath: globalPath(), dir })).toEqual({
        rules: DEFAULT_RELATIONSHIP_RULES,
        warnings: [],
      });
    });

    it("전역이 JSON이 아니어도 인격별은 적용된다", async () => {
      await writeFile(globalPath(), "{ 깨짐", "utf8");
      await writeFile(relationshipRulesPath("yuri", dir), JSON.stringify({ stages: [10, 30] }), "utf8");
      const result = await loadRelationshipRules("yuri", { globalPath: globalPath(), dir });
      expect(result.rules.stages).toEqual([10, 30]);
      expect(result.warnings).toHaveLength(1);
      expect(result.warnings[0]).toMatch(
        new RegExp(`^관계 규칙 파일을 무시해요 \\(${globalPath().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\): JSON 형식 오류: `),
      );
    });

    it("일부만 틀리면 그 항목만 무시한다", async () => {
      await writeFile(globalPath(), JSON.stringify({ stages: [10, 30] }), "utf8");
      const personal = relationshipRulesPath("yuri", dir);
      await writeFile(personal, JSON.stringify({ stages: [45, 20], experience: { scale: 1 } }), "utf8");
      const result = await loadRelationshipRules("yuri", { globalPath: globalPath(), dir });
      expect(result.rules.stages).toEqual([10, 30]);
      expect(result.rules.experience.scale).toBe(1);
      expect(result.warnings).toEqual([
        `관계 규칙 항목을 무시해요 (${personal}): stages — 1~100의 수 1~6개를 엄격히 오름차순으로 써야 합니다`,
      ]);
    });

    it("루트가 배열이면 파일 경고", async () => {
      const personal = relationshipRulesPath("yuri", dir);
      await writeFile(personal, "[]", "utf8");
      const result = await loadRelationshipRules("yuri", { globalPath: globalPath(), dir });
      expect(result.rules).toEqual(DEFAULT_RELATIONSHIP_RULES);
      expect(result.warnings).toEqual([`관계 규칙 파일을 무시해요 (${personal}): 객체가 아닙니다`]);
    });

    it("읽기 오류(디렉터리)면 그 파일만 무시한다", async () => {
      const personal = relationshipRulesPath("yuri", dir);
      await mkdir(personal);
      await writeFile(globalPath(), JSON.stringify({ stages: [10, 30] }), "utf8");
      const result = await loadRelationshipRules("yuri", { globalPath: globalPath(), dir });
      expect(result.rules.stages).toEqual([10, 30]);
      expect(result.warnings).toHaveLength(1);
      expect(result.warnings[0]).toMatch(new RegExp(`^관계 규칙 파일을 무시해요 \\(.+yuri\\.relationship-rules\\.json\\): .+`));
    });
  });

  it("listPersonas가 관계 파일들을 인격으로 세지 않는다", async () => {
    await writeFile(join(dir, "yuri.json"), "{}", "utf8");
    await writeFile(join(dir, "yuri.relationship.json"), "{}", "utf8");
    await writeFile(join(dir, "yuri.relationship-rules.json"), "{}", "utf8");
    expect(await listPersonas(dir)).toEqual(["yuri"]);
  });
});
