// 앱 시작 단계(키 → 설정 → 공용 기능)를 돌려 성공이나 시작 창에 보일 오류 문구로 정한다. Electron을 모른다.
import { MissingApiKeyError } from "../../auth.js";
import type { UserConfig, UserConfigResult } from "../../userConfig.js";
import type { ScreenErrorKind } from "../shared/ipc.js";

export interface StartupSteps<T> {
  readApiKey(): Promise<string>;
  readUserConfig(): Promise<UserConfigResult>;
  create(apiKey: string, config: UserConfig): T;
}

export type StartupResult<T> =
  | { ok: true; services: T; config: UserConfig; warnings: string[] }
  | { ok: false; message: string; kind?: ScreenErrorKind };

export const START_FAILED_PREFIX = "앱을 시작하지 못했습니다";

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 어느 단계가 던져도 오류 문구로 돌려준다(시작 창이 loading에 머물지 않게). 키는 문구에 넣지 않는다 */
export async function loadAppServicesSteps<T>(steps: StartupSteps<T>): Promise<StartupResult<T>> {
  let apiKey: string;
  try {
    apiKey = await steps.readApiKey();
  } catch (error) {
    // 키가 없을 때만 시작 창이 키체인 등록 안내를 보인다
    if (error instanceof MissingApiKeyError) return { ok: false, message: error.message, kind: "apiKey" };
    return { ok: false, message: `API 키를 읽지 못했습니다: ${errorText(error)}` };
  }
  try {
    const { config, warnings } = await steps.readUserConfig();
    return { ok: true, services: steps.create(apiKey, config), config, warnings };
  } catch (error) {
    return { ok: false, message: `${START_FAILED_PREFIX}: ${errorText(error)}` };
  }
}

/**
 * 다시 확인을 눌렀을 때 할 일. 공용 기능이 없으면 처음부터(load),
 * 만들었는데 그 뒤 준비 단계가 실패해 오류 화면이면 준비 단계만(prepare). 옮기기를 두 번 돌리지 않는다
 */
export function retryAction(params: { hasServices: boolean; phase: string }): "load" | "prepare" | "none" {
  if (!params.hasServices) return "load";
  return params.phase === "error" ? "prepare" : "none";
}
