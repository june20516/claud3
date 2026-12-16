/** 가져오기 소스 등록 목록 (spec 2 4절). 새 소스는 파일 하나를 더하고 여기에 넣는다 */
import type { ImportSource } from "../types.js";
import { createClaudeCodeSource } from "./claudeCode.js";

export interface AllSourcesOptions {
  homeDir: string;
  /** 설정 폴더를 환경 변수로 바꾸는 소스(Codex 등)가 읽는다 */
  env: Record<string, string | undefined>;
}

export function allSources(options: AllSourcesOptions): ImportSource[] {
  return [createClaudeCodeSource({ homeDir: options.homeDir })];
}
