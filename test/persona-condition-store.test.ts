import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  conditionSheetPath,
  conditionStatePath,
  deleteConditionState,
  loadConditionSheet,
  loadConditionState,
  saveConditionSheet,
  saveConditionState,
} from "../src/persona/condition/store.js";
import { initialConditionState } from "../src/persona/condition/state.js";
import type { ConditionSheet } from "../src/persona/condition/sheet.js";

const SHEET_WARNING_PREFIX = "컨디션 시트를 읽지 못해 컨디션 없이 시작해요: ";

function makeSheet(persona = "yuri"): ConditionSheet {
  return {
    version: 1,
    persona,
    createdAt: "2026-12-14T09:00:00.000Z",
    daily: [{ start: "07:00", end: "10:00", effect: { baseline: { stress: 5, dopamine: -5 } } }],
    weekdays: { "1": { stressGain: 1.2 } },
    seasons: [{ months: [12, 1, 2], effect: { dopamineGain: 0.9 } }],
    holidays: { eve: { stressGain: 0.8 } },
    cycles: [{ periodDays: 28, amplitude: { stress: 10, dopamine: 8 } }],
    rareEvents: [
      {
        id: "cold",
        label: "감기 기운",
        dailyChance: 0.05,
        overworkFactor: 2,
        durationDays: [1, 3],
        effect: { stressGain: 1.3 },
      },
    ],
  };
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath);
    return true;
  } catch {
    return false;
  }
}

describe("condition store", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "claud3-condition-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("파일 이름 규칙", () => {
    expect(conditionSheetPath("yuri", dir)).toBe(join(dir, "yuri.condition-sheet.json"));
    expect(conditionStatePath("yuri", dir)).toBe(join(dir, "yuri.condition-state.json"));
  });

  it("시트가 없으면 null이고 경고도 없다", async () => {
    expect(await loadConditionSheet("yuri", dir)).toEqual({ sheet: null });
  });

  it("저장한 시트를 그대로 읽고 경로를 돌려준다", async () => {
    const savedPath = await saveConditionSheet(makeSheet(), dir);
    expect(savedPath).toBe(conditionSheetPath("yuri", dir));
    expect(await loadConditionSheet("yuri", dir)).toEqual({ sheet: makeSheet() });
  });

  it("JSON이 깨진 시트는 경고하고 파일은 그대로 둔다", async () => {
    const filePath = conditionSheetPath("yuri", dir);
    await writeFile(filePath, "{ 깨진", "utf8");
    const result = await loadConditionSheet("yuri", dir);
    expect(result.sheet).toBeNull();
    expect(result.warning?.startsWith(SHEET_WARNING_PREFIX)).toBe(true);
    expect(await readFile(filePath, "utf8")).toBe("{ 깨진");
  });

  it("검증에 실패한 시트는 경고하고 파일은 그대로 둔다", async () => {
    const filePath = conditionSheetPath("yuri", dir);
    await writeFile(filePath, JSON.stringify({ version: 1, persona: "yuri" }), "utf8");
    const result = await loadConditionSheet("yuri", dir);
    expect(result.sheet).toBeNull();
    expect(result.warning?.startsWith(SHEET_WARNING_PREFIX)).toBe(true);
    expect(await exists(filePath)).toBe(true);
  });

  it("검증 실패 경고에는 첫 문제의 내용이 담긴다", async () => {
    const sheet = makeSheet();
    const broken = { ...sheet, daily: [{ ...sheet.daily[0], start: "7시" }] };
    await writeFile(conditionSheetPath("yuri", dir), JSON.stringify(broken), "utf8");
    const result = await loadConditionSheet("yuri", dir);
    expect(result.warning).toBe(`${SHEET_WARNING_PREFIX}daily[0].start: "HH:MM" 형식이어야 합니다`);
  });

  it("persona가 파일 이름과 다른 시트는 경고하고 파일은 그대로 둔다", async () => {
    const filePath = conditionSheetPath("yuri", dir);
    await writeFile(filePath, JSON.stringify(makeSheet("rapi")), "utf8");
    const result = await loadConditionSheet("yuri", dir);
    expect(result.sheet).toBeNull();
    expect(result.warning).toBe(`${SHEET_WARNING_PREFIX}persona가 파일 이름과 다릅니다: rapi`);
    expect(await exists(filePath)).toBe(true);
  });

  it("상태가 없으면 초기 상태", async () => {
    expect(await loadConditionState("yuri", dir)).toEqual({ state: initialConditionState() });
  });

  it("저장한 상태를 그대로 읽는다", async () => {
    const state = { ...initialConditionState(), rolledOn: "2026-12-14" };
    await saveConditionState("yuri", state, dir);
    expect(await loadConditionState("yuri", dir)).toEqual({ state });
  });

  it("깨진 상태는 .broken으로 옮기고 경고와 함께 초기 상태", async () => {
    const filePath = conditionStatePath("yuri", dir);
    await writeFile(filePath, "{ 깨진", "utf8");
    const result = await loadConditionState("yuri", dir);
    expect(result).toEqual({ state: initialConditionState(), warning: "컨디션 상태 파일이 깨져 새로 시작합니다" });
    expect(await exists(filePath)).toBe(false);
    expect(await readFile(`${filePath}.broken`, "utf8")).toBe("{ 깨진");
  });

  it("상태 삭제는 있으면 지우고 없어도 예외가 없다", async () => {
    await saveConditionState("yuri", initialConditionState(), dir);
    await deleteConditionState("yuri", dir);
    expect(await exists(conditionStatePath("yuri", dir))).toBe(false);
    await expect(deleteConditionState("yuri", dir)).resolves.toBeUndefined();
  });
});
