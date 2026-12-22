// 모든 창에 보내는 화면 설정(`settings:changed`)을 앱 설정에서 만든다. index.ts와 대화 호스트가 같은 함수를 쓴다. Electron을 모른다.
import type { UserConfig } from "../../userConfig.js";
import type { MainToRenderer } from "../shared/ipc.js";
import { effectiveShortcuts } from "../shared/shortcuts.js";
import { resolveUiLanguage } from "./language.js";

export type UiSettings = Extract<MainToRenderer, { channel: "settings:changed" }>["settings"];

export function uiSettings(config: UserConfig, systemLanguages: readonly string[]): UiSettings {
  return {
    showThinking: config.showThinking ?? true,
    language: resolveUiLanguage(config.uiLanguage ?? "system", systemLanguages),
    shortcuts: effectiveShortcuts(config.shortcuts),
  };
}
