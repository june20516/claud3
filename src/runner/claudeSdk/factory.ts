import { query } from "@anthropic-ai/claude-agent-sdk";
import type { Options } from "@anthropic-ai/claude-agent-sdk";
import type { Runner } from "../../harness/runner.js";
import { createClaudeSdkRunner } from "./runner.js";
import type { QueryFn } from "./runner.js";

export interface SdkRunnerParams {
  apiKey: string;
  /** 테스트용. 기본은 SDK `query` */
  queryFn?: QueryFn;
}

/** API 키는 SDK 하위 프로세스의 env로만 넘긴다(process.env는 바꾸지 않는다). */
function envWithKey(apiKey: string): Record<string, string | undefined> {
  return { ...process.env, ANTHROPIC_API_KEY: apiKey };
}

/**
 * 본 대화 SDK 실행기의 연결마다 같은 옵션. Claude Code와 같은 설정(`~/.claude`)을 읽는다.
 * 시스템 프롬프트·훅·하네스 도구 허용·모델·권한 모드·cwd는 실행기가 하네스 구성으로 정한다.
 * 플러그인은 settingSources의 enabledPlugins로 자동 로드되므로 따로 넘기지 않는다
 * (docs/suberpowers/notes/probe-results.md 3번).
 */
export function buildBaseOptions({ apiKey }: { apiKey: string }): Options {
  return {
    settingSources: ["user", "project", "local"],
    includePartialMessages: true,
    env: envWithKey(apiKey),
  };
}

/** 인격 조사 세션 옵션. 사용자 설정·인격 훅과 섞이지 않게 설정을 읽지 않고 SDK 세션도 남기지 않는다. */
export function buildResearchOptions({ apiKey }: { apiKey: string }): Options {
  return { env: envWithKey(apiKey), persistSession: false };
}

/** 본 대화 실행기 */
export function createChatSdkRunner({ apiKey, queryFn = query }: SdkRunnerParams): Runner {
  return createClaudeSdkRunner({ queryFn, baseOptions: buildBaseOptions({ apiKey }) });
}

/** `/persona-create` 조사 단계 실행기 */
export function createResearchSdkRunner({ apiKey, queryFn = query }: SdkRunnerParams): Runner {
  return createClaudeSdkRunner({ queryFn, baseOptions: buildResearchOptions({ apiKey }) });
}
