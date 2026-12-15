import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { configDir } from "../../usageStore.js";
import { withFileLock } from "../../harness/fileLock.js";
import type { PersonaProfile } from "../profile.js";
import { isMissingFile, personasDir, writeJsonAtomically } from "../store.js";
import { emptyGrowthFile, parseGrowthFile } from "./ledger.js";
import type { GrowthFile } from "./ledger.js";
import { applyGrowthRulesOverride, DEFAULT_GROWTH_RULES } from "./rules.js";
import type { GrowthRules } from "./rules.js";

const GROWTH_SUFFIX = ".growth.json";
const CURRENT_SUFFIX = ".current.json";
const RULES_SUFFIX = ".growth-rules.json";
const GLOBAL_RULES_FILE = "growth-rules.json";
const BROKEN_NOT_SAVED = "성장 파일이 깨져 저장하지 않았습니다";

export function growthPath(name: string, dir: string = personasDir()): string {
  return join(dir, `${name}${GROWTH_SUFFIX}`);
}

export function currentProfilePath(name: string, dir: string = personasDir()): string {
  return join(dir, `${name}${CURRENT_SUFFIX}`);
}

export function growthRulesPath(name: string, dir: string = personasDir()): string {
  return join(dir, `${name}${RULES_SUFFIX}`);
}

export function globalGrowthRulesPath(dir: string = configDir()): string {
  return join(dir, GLOBAL_RULES_FILE);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 파일이 없으면 undefined. JSON·형식이 깨졌으면 "broken". 그 밖의 읽기 오류는 던진다. */
async function readGrowthFile(filePath: string): Promise<GrowthFile | "broken" | undefined> {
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
    return parseGrowthFile(JSON.parse(raw)) ?? "broken";
  } catch {
    return "broken";
  }
}

/** 깨진 파일은 옮기거나 지우지 않고 그 자리에 둔다(사용자가 직접 확인할 수 있게). */
export async function loadGrowth(
  name: string,
  dir: string = personasDir(),
): Promise<{ kind: "missing" } | { kind: "ok"; file: GrowthFile } | { kind: "broken" }> {
  const file = await readGrowthFile(growthPath(name, dir));
  if (file === undefined) return { kind: "missing" };
  if (file === "broken") return { kind: "broken" };
  return { kind: "ok", file };
}

/**
 * 잠근 채로 디스크를 다시 읽어 mutate를 적용하고 쓴다. 같은 인격을 두 창에서 열어도 서로의 기록을 지우지 않는다.
 * mutate가 같은 객체를 돌려주면 쓰지 않는다. 디스크가 깨졌으면 쓰지 않고 던진다.
 */
export async function updateGrowth(
  name: string,
  mutate: (file: GrowthFile) => GrowthFile,
  dir: string = personasDir(),
): Promise<GrowthFile> {
  const filePath = growthPath(name, dir);
  return withFileLock(
    filePath,
    async () => {
      const onDisk = await readGrowthFile(filePath);
      if (onDisk === "broken") {
        throw new Error(BROKEN_NOT_SAVED);
      }
      const current = onDisk ?? emptyGrowthFile();
      const next = mutate(current);
      if (next !== current) {
        await writeJsonAtomically(filePath, next);
      }
      return next;
    },
    "성장 파일",
  );
}

/** 디스크 growth 파일을 보고 current에 쓸 프로필과 메타를 남긴 파일을 정한다. 쓸 것이 없으면 null. */
export type CurrentPlan = (file: GrowthFile) => { profile: PersonaProfile; next: GrowthFile } | null;

/**
 * growth 잠금 안에서 디스크를 다시 읽어 plan을 부르고, current를 쓴 뒤 next를 growth에 쓴다.
 * 두 창이 이어 승인해도 늦게 온 창이 낡은 투사로 current를 덮지 않게, 투사와 메타 기록을 같은 잠금에서 디스크 revision 기준으로 한다.
 * next가 같은 객체면 growth 파일은 쓰지 않는다(없던 파일을 만들지 않음). 디스크가 깨졌으면 아무것도 쓰지 않고 던진다.
 */
export async function syncCurrentProfile(
  name: string,
  plan: CurrentPlan,
  dir: string = personasDir(),
): Promise<GrowthFile> {
  const filePath = growthPath(name, dir);
  return withFileLock(
    filePath,
    async () => {
      const onDisk = await readGrowthFile(filePath);
      if (onDisk === "broken") {
        throw new Error(BROKEN_NOT_SAVED);
      }
      const current = onDisk ?? emptyGrowthFile();
      const result = plan(current);
      if (result === null) return current;
      await writeCurrentProfile(name, result.profile, dir);
      if (result.next !== current) {
        await writeJsonAtomically(filePath, result.next);
      }
      return result.next;
    },
    "성장 파일",
  );
}

/** 성장을 반영한 프로필을 `<이름>.current.json`에 쓴다. 원본 `<이름>.json`은 건드리지 않는다. */
export async function writeCurrentProfile(
  name: string,
  profile: PersonaProfile,
  dir: string = personasDir(),
): Promise<void> {
  await writeJsonAtomically(currentProfilePath(name, dir), profile);
}

type RulesOverride = { rules: GrowthRules; warnings: string[] };

/** 규칙 파일 하나를 base 위에 얹는다. 파일이 없으면 그대로, 파일 단위 문제는 파일 경고, 항목 문제는 항목 경고. */
async function applyRulesFile(base: GrowthRules, filePath: string): Promise<RulesOverride> {
  const ignoreFile = (reason: string): RulesOverride => ({
    rules: base,
    warnings: [`성장 규칙 파일을 무시해요 (${filePath}): ${reason}`],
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
  const { rules, issues } = applyGrowthRulesOverride(base, parsed);
  // applyGrowthRulesOverride는 객체가 아닌 입력을 path ""로 알린다.
  if (issues.some((issue) => issue.path === "")) {
    return ignoreFile("객체가 아닙니다");
  }
  return {
    rules,
    warnings: issues.map((issue) => `성장 규칙 항목을 무시해요 (${filePath}): ${issue.path} — ${issue.message}`),
  };
}

/** 기본값 ← 전역 ← 인격별 순으로 얹은 규칙. 틀린 파일·항목은 무시하고 경고로 알린다. */
export async function loadGrowthRules(
  name: string,
  paths: { globalPath: string; dir: string },
): Promise<{ rules: GrowthRules; warnings: string[] }> {
  const global = await applyRulesFile(DEFAULT_GROWTH_RULES, paths.globalPath);
  const personal = await applyRulesFile(global.rules, growthRulesPath(name, paths.dir));
  return { rules: personal.rules, warnings: [...global.warnings, ...personal.warnings] };
}
