// UI 언어 정하기(spec D13). Electron을 모른다: 운영체제 언어 목록은 index.ts가 넘긴다.
import type { UiLanguage } from "../../userConfig.js";

/** 고른 언어. `system`이면 운영체제 첫 언어가 `ko`로 시작할 때 한국어, 아니면 English. 모르면 한국어 */
export function resolveUiLanguage(setting: UiLanguage, systemLanguages: readonly string[]): "ko" | "en" {
  if (setting !== "system") return setting;
  const [first] = systemLanguages;
  if (first === undefined) return "ko";
  return first.toLowerCase().startsWith("ko") ? "ko" : "en";
}
