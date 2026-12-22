import { query } from "@anthropic-ai/claude-agent-sdk";
import type { Options } from "@anthropic-ai/claude-agent-sdk";
import type { Runner } from "../../harness/runner.js";
import { createClaudeSdkRunner } from "./runner.js";
import type { QueryFn } from "./runner.js";

export interface SdkRunnerParams {
  /** 연결마다 불러 env로 넘긴다. 키를 바꾸면 다음 연결부터 새 키를 쓴다 */
  apiKey: () => Promise<string>;
  /** 테스트용. 기본은 SDK `query` */
  queryFn?: QueryFn;
  /** 묶어 배포한 앱처럼 SDK가 claude 실행 파일을 스스로 찾지 못할 때의 경로. 있을 때만 넘긴다 */
  claudeExecutablePath?: string;
}

interface BaseOptionsParams {
  claudeExecutablePath?: string;
}

/** claude 실행 파일 경로는 있을 때만 SDK 옵션 `pathToClaudeCodeExecutable`로 넘긴다. */
function executablePathOption(claudeExecutablePath: string | undefined): Pick<Options, "pathToClaudeCodeExecutable"> {
  return claudeExecutablePath === undefined ? {} : { pathToClaudeCodeExecutable: claudeExecutablePath };
}

/** API 키는 SDK 하위 프로세스의 env로만 넘긴다(process.env는 바꾸지 않는다). */
export function envWithKey(apiKey: string): Record<string, string | undefined> {
  return { ...process.env, ANTHROPIC_API_KEY: apiKey };
}

/**
 * 본 대화 SDK 실행기의 연결마다 같은 옵션. API 키(env)는 실행기가 연결마다 읽어 넣는다. Claude Code 설정(`~/.claude`·프로젝트 `.claude`)은 읽지 않는다.
 * 룰북·스킬·MCP·훅·권한 규칙은 하네스 구성(spec 2 3절)으로, 시스템 프롬프트·훅·하네스 도구 허용·모델·권한 모드·cwd와 함께
 * 실행기가 정한다. 실행기도 settingSources를 빈 목록으로 덮는다.
 */
export function buildBaseOptions({ claudeExecutablePath }: BaseOptionsParams): Options {
  return {
    settingSources: [],
    includePartialMessages: true,
    ...executablePathOption(claudeExecutablePath),
  };
}

/** 인격 조사 세션 옵션. 사용자 설정·인격 훅과 섞이지 않게 설정을 읽지 않고 SDK 세션도 남기지 않는다. */
export function buildResearchOptions({ claudeExecutablePath }: BaseOptionsParams): Options {
  return {
    settingSources: [],
    persistSession: false,
    ...executablePathOption(claudeExecutablePath),
  };
}

/** 연결마다 키를 다시 읽어 만드는 env */
function envReader(apiKey: () => Promise<string>): () => Promise<Record<string, string | undefined>> {
  return async () => envWithKey(await apiKey());
}

/** 본 대화 실행기 */
export function createChatSdkRunner({ apiKey, queryFn = query, claudeExecutablePath }: SdkRunnerParams): Runner {
  return createClaudeSdkRunner({ queryFn, baseOptions: buildBaseOptions({ claudeExecutablePath }), env: envReader(apiKey) });
}

/** `/persona-create` 조사 단계 실행기 */
export function createResearchSdkRunner({ apiKey, queryFn = query, claudeExecutablePath }: SdkRunnerParams): Runner {
  return createClaudeSdkRunner({ queryFn, baseOptions: buildResearchOptions({ claudeExecutablePath }), env: envReader(apiKey) });
}
