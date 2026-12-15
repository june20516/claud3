import { readFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { configDir } from "../../usageStore.js";
import { withFileLock } from "../../harness/fileLock.js";
import { isMissingFile, personasDir, writeJsonAtomically } from "../store.js";
import { emptyRelationshipFile, parseRelationshipFile } from "./ledger.js";
import type { RelationshipFile } from "./ledger.js";
import { applyRulesOverride, DEFAULT_RELATIONSHIP_RULES } from "./rules.js";
import type { RelationshipRules } from "./rules.js";

const RELATIONSHIP_SUFFIX = ".relationship.json";
const RULES_SUFFIX = ".relationship-rules.json";
const GLOBAL_RULES_FILE = "relationship-rules.json";
const BROKEN_WARNING = "관계 파일이 깨져 새로 시작합니다";
const BROKEN_NOT_SAVED = "관계 파일이 깨져 저장하지 않았습니다";

export function relationshipPath(name: string, dir: string = personasDir()): string {
  return join(dir, `${name}${RELATIONSHIP_SUFFIX}`);
}

export function relationshipRulesPath(name: string, dir: string = personasDir()): string {
  return join(dir, `${name}${RULES_SUFFIX}`);
}

export function globalRelationshipRulesPath(dir: string = configDir()): string {
  return join(dir, GLOBAL_RULES_FILE);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 파일이 없으면 undefined. JSON·형식이 깨졌으면 "broken". 그 밖의 읽기 오류는 던진다. */
async function readRelationshipFile(filePath: string): Promise<RelationshipFile | "broken" | undefined> {
  let raw: string;
  try {
    raw = await readFile(filePath, "utf8");
  } catch (error) {
    if (isMissingFile(error)) {
      return undefined;
    }
    throw error;
  }
  try {
    return parseRelationshipFile(JSON.parse(raw)) ?? "broken";
  } catch {
    return "broken";
  }
}

/** 없으면 시작값 파일, 깨졌으면 .broken으로 옮기고 경고와 함께 시작값 파일. */
export async function loadRelationship(
  name: string,
  rules: RelationshipRules,
  dir: string = personasDir(),
): Promise<{ file: RelationshipFile; warning?: string }> {
  const filePath = relationshipPath(name, dir);
  const file = await readRelationshipFile(filePath);
  if (file === undefined) {
    return { file: emptyRelationshipFile(rules) };
  }
  if (file === "broken") {
    await rename(filePath, `${filePath}.broken`);
    return { file: emptyRelationshipFile(rules), warning: BROKEN_WARNING };
  }
  return { file };
}

/**
 * 잠근 채로 디스크를 다시 읽어 mutate를 적용하고 쓴다. 같은 인격을 두 창에서 열어도 서로의 기록을 지우지 않는다.
 * mutate가 같은 객체를 돌려주면 쓰지 않는다. 디스크가 깨졌으면 쓰지 않고 던진다(옮기는 것은 다음 시작 때 loadRelationship).
 */
export async function updateRelationship(
  name: string,
  rules: RelationshipRules,
  mutate: (file: RelationshipFile) => RelationshipFile,
  dir: string = personasDir(),
): Promise<RelationshipFile> {
  const filePath = relationshipPath(name, dir);
  return withFileLock(
    filePath,
    async () => {
      const onDisk = await readRelationshipFile(filePath);
      if (onDisk === "broken") {
        throw new Error(BROKEN_NOT_SAVED);
      }
      const current = onDisk ?? emptyRelationshipFile(rules);
      const next = mutate(current);
      if (next !== current) {
        await writeJsonAtomically(filePath, next);
      }
      return next;
    },
    "관계 파일",
  );
}

type RulesOverride = { rules: RelationshipRules; warnings: string[] };

/** 규칙 파일 하나를 base 위에 얹는다. 파일이 없으면 그대로, 파일 단위 문제는 파일 경고, 항목 문제는 항목 경고. */
async function applyRulesFile(base: RelationshipRules, filePath: string): Promise<RulesOverride> {
  const ignoreFile = (reason: string): RulesOverride => ({
    rules: base,
    warnings: [`관계 규칙 파일을 무시해요 (${filePath}): ${reason}`],
  });
  let raw: string;
  try {
    raw = await readFile(filePath, "utf8");
  } catch (error) {
    return isMissingFile(error) ? { rules: base, warnings: [] } : ignoreFile(errorMessage(error));
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    return ignoreFile(`JSON 형식 오류: ${errorMessage(error)}`);
  }
  const { rules, issues } = applyRulesOverride(base, parsed);
  if (issues.some((issue) => issue.path === "")) {
    return ignoreFile("객체가 아닙니다");
  }
  return {
    rules,
    warnings: issues.map((issue) => `관계 규칙 항목을 무시해요 (${filePath}): ${issue.path} — ${issue.message}`),
  };
}

/** 기본값 ← 전역 ← 인격별 순으로 얹은 규칙. 틀린 파일·항목은 무시하고 경고로 알린다. */
export async function loadRelationshipRules(
  name: string,
  paths: { globalPath: string; dir: string },
): Promise<{ rules: RelationshipRules; warnings: string[] }> {
  const global = await applyRulesFile(DEFAULT_RELATIONSHIP_RULES, paths.globalPath);
  const personal = await applyRulesFile(global.rules, relationshipRulesPath(name, paths.dir));
  return { rules: personal.rules, warnings: [...global.warnings, ...personal.warnings] };
}
