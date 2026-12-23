import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { MANAGE_ONLY_CALLS, assertCallAllowed } from "../src/gui/main/manageOnly.js";
import { INVOKE_CHANNELS } from "../src/gui/shared/ipc.js";

const RENDERER_DIR = resolve(import.meta.dirname, "..", "src", "gui", "renderer");

describe("관리 창 전용 호출", () => {
  it("관리 창이면 받고, 다른 창이면 호출 이름을 담아 던진다", () => {
    for (const name of MANAGE_ONLY_CALLS) {
      expect(() => assertCallAllowed("manage", name)).not.toThrow();
      expect(() => assertCallAllowed("chat", name)).toThrow(new RegExp(`관리 창.*${name}`));
      expect(() => assertCallAllowed("start", name)).toThrow(new RegExp(`관리 창.*${name}`));
    }
  });

  it("시작 창·대화 창이 쓰는 호출은 어느 창에서나 받는다", () => {
    for (const name of ["ready", "openManage", "setStartingCredit", "retryApiKey"] as const) {
      expect(() => assertCallAllowed("chat", name)).not.toThrow();
      expect(() => assertCallAllowed("start", name)).not.toThrow();
    }
  });

  it("키·설정·룰북·스킬 호출이 모두 들어 있다", () => {
    expect([...MANAGE_ONLY_CALLS].sort()).toEqual(
      [
        "manageState", "setManageSection", "saveKey", "deleteKey", "checkKey", "setGeneral", "setPrice", "resetPrices",
        "syncCost", "listAppKeys", "setAppKeyId", "setShortcut", "forceShortcut", "resetShortcuts", "setRecordingShortcut",
        "readRulebook", "saveRulebook", "rulebookFiles", "openRulebookFile", "setManageDirty", "closeManage",
        "skillList", "skillFiles", "readSkillFile", "saveSkillFile", "setSkillEnabled", "createSkill", "deleteSkill",
        "revealSkill",
      ].sort(),
    );
    expect(INVOKE_CHANNELS).toEqual(expect.arrayContaining([...MANAGE_ONLY_CALLS]));
  });

  it("관리 창 밖의 화면 코드는 이 호출을 쓰지 않는다", async () => {
    const paths = (await readdir(RENDERER_DIR, { recursive: true })).filter(
      (path) => /\.tsx?$/.test(path) && !path.startsWith("manage/"),
    );
    expect(paths.length).toBeGreaterThan(0);
    for (const path of paths) {
      const code = await readFile(join(RENDERER_DIR, path), "utf8");
      const used = [...MANAGE_ONLY_CALLS].filter((name) => new RegExp(`\\bapi\\.${name}\\b`).test(code));
      expect({ path, used }).toEqual({ path, used: [] });
    }
  });
});
