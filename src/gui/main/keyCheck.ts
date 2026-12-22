import type { KeyKind } from "../../auth.js";

/** 테스트가 가짜를 넣을 수 있게 필요한 만큼만 좁힌 fetch */
export type FetchLike = (
  url: string,
  init: { headers: Record<string, string> },
) => Promise<{ status: number; json(): Promise<unknown> }>;

export type KeyCheckResult = "ok" | "unauthorized" | "failed";

export const ANTHROPIC_API_BASE = "https://api.anthropic.com";
export const ANTHROPIC_VERSION = "2026-10-21";

/** 토큰을 쓰지 않는 가벼운 호출(spec D22) */
const CHECK_PATHS: Record<KeyKind, string> = {
  api: "/v1/models?limit=1",
  admin: "/v1/organizations/me",
};

export function isUnauthorized(status: number): boolean {
  return status === 401 || status === 403;
}

/** 키로 연결을 확인한다. 키 값은 헤더로만 보내고 결과에는 담지 않는다 */
export async function checkKey(kind: KeyKind, key: string, fetch: FetchLike): Promise<KeyCheckResult> {
  try {
    const { status } = await fetch(`${ANTHROPIC_API_BASE}${CHECK_PATHS[kind]}`, {
      headers: { "x-api-key": key, "anthropic-version": ANTHROPIC_VERSION },
    });
    if (status >= 200 && status < 300) return "ok";
    return isUnauthorized(status) ? "unauthorized" : "failed";
  } catch {
    return "failed";
  }
}
