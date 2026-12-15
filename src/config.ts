import type { Options } from "@anthropic-ai/claude-agent-sdk";

export interface BaseOptionsParams {
  apiKey: string;
}

/**
 * 본 대화 SDK 실행기의 연결마다 같은 옵션. Claude Code와 같은 설정(`~/.claude`)을 읽는다.
 * 시스템 프롬프트·훅·하네스 도구 허용·모델·권한 모드·cwd는 실행기가 하네스 구성으로 정한다.
 * 플러그인은 settingSources의 enabledPlugins로 자동 로드되므로 따로 넘기지 않는다
 * (docs/suberpowers/notes/probe-results.md 3번).
 */
export function buildBaseOptions({ apiKey }: BaseOptionsParams): Options {
  return {
    settingSources: ["user", "project", "local"],
    includePartialMessages: true,
    env: { ...process.env, ANTHROPIC_API_KEY: apiKey },
  };
}
