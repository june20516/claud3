/** "항상 허용" allow 규칙 저장 (spec 2 5절 항상 허용: 저장 위치는 전역 또는 이 프로젝트) */
import type { HarnessStore } from "../store/store.js";
import type { RuleLists } from "../store/types.js";
import type { AllowScope } from "./alwaysAllow.js";

/** allow 목록 뒤에 아직 없는 규칙만 붙인다 */
function withAllow<T extends RuleLists>(lists: T, rules: readonly string[]): T {
  const added = rules.filter((rule, index) => !lists.allow.includes(rule) && rules.indexOf(rule) === index);
  return { ...lists, allow: [...lists.allow, ...added] };
}

/**
 * global이면 전역 `permissions.json`, project면 `projects/<프로젝트 키>.json`의 allow에 더한다.
 * 잠금 안에서 디스크를 다시 읽어 합치고, 파일이 깨져 있으면 덮어쓰지 않고 던진다.
 */
export async function saveAllowRules(
  store: HarnessStore,
  projectRoot: string,
  rules: readonly string[],
  scope: AllowScope,
): Promise<void> {
  if (scope === "global") {
    await store.updatePermissions((previous) => withAllow(previous, rules));
    return;
  }
  await store.updateProject(projectRoot, (previous) => ({ ...previous, permissions: withAllow(previous.permissions, rules) }));
}
