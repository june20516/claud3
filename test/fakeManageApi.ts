// 화면 테스트의 가짜 AppApi에 펼쳐 넣는 관리 창 메서드. 대화·시작 창 테스트는 부르지 않는다
import { vi } from "vitest";
import type { AppApi } from "../src/gui/shared/ipc.js";

type ManageApi = Pick<
  AppApi,
  | "openManage" | "manageState" | "setManageSection" | "saveKey" | "deleteKey" | "checkKey" | "setGeneral"
  | "setPrice" | "resetPrices" | "syncCost" | "listAppKeys" | "setAppKeyId" | "setShortcut" | "forceShortcut"
  | "resetShortcuts" | "setRecordingShortcut" | "readRulebook" | "saveRulebook" | "rulebookFiles" | "openRulebookFile"
  | "setManageDirty" | "closeManage" | "skillList" | "skillFiles" | "readSkillFile" | "saveSkillFile"
  | "setSkillEnabled" | "createSkill" | "deleteSkill" | "revealSkill"
>;

export function fakeManageApi(): ManageApi {
  const unused = () => vi.fn(async (): Promise<never> => {
    throw new Error("이 테스트는 관리 창 메서드를 쓰지 않습니다");
  });
  return {
    openManage: unused(), manageState: unused(), setManageSection: unused(), saveKey: unused(),
    deleteKey: unused(), checkKey: unused(), setGeneral: unused(), setPrice: unused(), resetPrices: unused(),
    syncCost: unused(), listAppKeys: unused(), setAppKeyId: unused(), setShortcut: unused(),
    forceShortcut: unused(), resetShortcuts: unused(), setRecordingShortcut: unused(),
    readRulebook: unused(), saveRulebook: unused(), rulebookFiles: unused(), openRulebookFile: unused(),
    setManageDirty: unused(), closeManage: unused(),
    skillList: unused(), skillFiles: unused(), readSkillFile: unused(), saveSkillFile: unused(),
    setSkillEnabled: unused(), createSkill: unused(), deleteSkill: unused(), revealSkill: unused(),
  };
}
