import { readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { isMissingFile, personasDir, writeJsonAtomically } from "../store.js";
import { validateConditionSheet } from "./sheet.js";
import type { ConditionSheet } from "./sheet.js";
import { initialConditionState, parseConditionState } from "./state.js";
import type { ConditionState } from "./state.js";

const SHEET_SUFFIX = ".condition-sheet.json";
const STATE_SUFFIX = ".condition-state.json";
const SHEET_WARNING_PREFIX = "컨디션 시트를 읽지 못해 컨디션 없이 시작해요: ";
const BROKEN_STATE_WARNING = "컨디션 상태 파일이 깨져 새로 시작합니다";

export function conditionSheetPath(name: string, dir: string = personasDir()): string {
  return join(dir, `${name}${SHEET_SUFFIX}`);
}

export function conditionStatePath(name: string, dir: string = personasDir()): string {
  return join(dir, `${name}${STATE_SUFFIX}`);
}

/** 시트가 없으면 null. 읽거나 검증하지 못하면 파일은 그대로 두고 경고와 함께 null. */
export async function loadConditionSheet(
  name: string,
  dir: string = personasDir(),
): Promise<{ sheet: ConditionSheet | null; warning?: string }> {
  let raw: string;
  try {
    raw = await readFile(conditionSheetPath(name, dir), "utf8");
  } catch (error) {
    if (isMissingFile(error)) {
      return { sheet: null };
    }
    throw error;
  }
  const failure = (reason: string) => ({ sheet: null, warning: `${SHEET_WARNING_PREFIX}${reason}` });

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    return failure(error instanceof Error ? error.message : String(error));
  }
  const result = validateConditionSheet(parsed);
  if (!result.ok) {
    return failure(result.issues[0] ?? "형식이 올바르지 않습니다");
  }
  if (result.value.persona !== name) {
    return failure(`persona가 파일 이름과 다릅니다: ${result.value.persona}`);
  }
  return { sheet: result.value };
}

export async function saveConditionSheet(sheet: ConditionSheet, dir: string = personasDir()): Promise<string> {
  const filePath = conditionSheetPath(sheet.persona, dir);
  await writeJsonAtomically(filePath, sheet);
  return filePath;
}

/** 상태 파일이 없으면 초기 상태, 깨졌으면 .broken으로 옮기고 경고와 함께 초기 상태. */
export async function loadConditionState(
  name: string,
  dir: string = personasDir(),
): Promise<{ state: ConditionState; warning?: string }> {
  const filePath = conditionStatePath(name, dir);
  let raw: string;
  try {
    raw = await readFile(filePath, "utf8");
  } catch (error) {
    if (isMissingFile(error)) {
      return { state: initialConditionState() };
    }
    throw error;
  }
  let state: ConditionState | undefined;
  try {
    state = parseConditionState(JSON.parse(raw));
  } catch {
    state = undefined;
  }
  if (state !== undefined) {
    return { state };
  }
  await rename(filePath, `${filePath}.broken`);
  return { state: initialConditionState(), warning: BROKEN_STATE_WARNING };
}

export async function saveConditionState(
  name: string,
  state: ConditionState,
  dir: string = personasDir(),
): Promise<void> {
  await writeJsonAtomically(conditionStatePath(name, dir), state);
}

/** 상태 파일을 지운다. 없으면 조용히 넘어간다. */
export async function deleteConditionState(name: string, dir: string = personasDir()): Promise<void> {
  await rm(conditionStatePath(name, dir), { force: true });
}
