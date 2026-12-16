/** 가져오기 소스 등록 목록 (spec 2 4절). 새 소스는 파일 하나를 더하고 여기에 넣는다 */
import type { ImportSource } from "../types.js";
import { createClaudeCodeSource } from "./claudeCode.js";
import { createCodexSource } from "./codex.js";
import { createCommonSkillsSource } from "./commonSkills.js";
import { createCopilotSource } from "./copilot.js";
import { createCursorSource } from "./cursor.js";
import { createGeminiSource } from "./gemini.js";
import { createOpenCodeSource } from "./opencode.js";
import { createPiSource } from "./pi.js";

export interface AllSourcesOptions {
  homeDir: string;
  /** 설정 폴더를 환경 변수로 바꾸는 소스(Codex 등)가 읽는다 */
  env: Record<string, string | undefined>;
  /** 어댑터가 항목을 만들되 일부를 버린 경우의 경고 */
  onWarning?: (message: string) => void;
}

export function allSources(options: AllSourcesOptions): ImportSource[] {
  const { homeDir, env, onWarning } = options;
  return [
    createClaudeCodeSource({ homeDir, onWarning }),
    createCodexSource({ homeDir, env, onWarning }),
    createGeminiSource({ homeDir, env, onWarning }),
    createPiSource({ homeDir, env, onWarning }),
    createOpenCodeSource({ homeDir, env, onWarning }),
    createCursorSource({ homeDir, env, onWarning }),
    createCopilotSource({ homeDir, env, onWarning }),
    createCommonSkillsSource({ homeDir, env, onWarning }),
  ];
}
