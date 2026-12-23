// 관리 창 전용 IPC 호출의 창 확인. Electron을 모른다.
import type { InvokeName } from "../shared/ipc.js";

/**
 * 관리 창만 부르는 호출(키·설정·룰북·스킬). 시작 창·대화 창도 쓰는 `openManage`·`setStartingCredit`은 넣지 않는다.
 * 관리 창 화면이 쓰는 호출을 새로 만들면 여기에 더한다
 */
export const MANAGE_ONLY_CALLS: ReadonlySet<InvokeName> = new Set<InvokeName>([
  "manageState", "setManageSection", "setManageDirty", "closeManage",
  "saveKey", "deleteKey", "checkKey",
  "setGeneral", "setPrice", "resetPrices", "syncCost", "listAppKeys", "setAppKeyId",
  "setShortcut", "forceShortcut", "resetShortcuts", "setRecordingShortcut",
  "readRulebook", "saveRulebook", "rulebookFiles", "openRulebookFile",
  "skillList", "skillFiles", "readSkillFile", "saveSkillFile", "setSkillEnabled", "createSkill", "deleteSkill",
  "revealSkill",
]);

/** 관리 창 전용 호출이 다른 창에서 왔으면 던진다 */
export function assertCallAllowed(windowKind: string, name: InvokeName): void {
  if (windowKind !== "manage" && MANAGE_ONLY_CALLS.has(name)) {
    throw new Error(`관리 창에서만 부를 수 있습니다: ${name}`);
  }
}
